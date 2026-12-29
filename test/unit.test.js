'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// gpu.js needs Electron only when the app runs.
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? {} : load(name, ...rest));

const { hostKind, parseAddress } = require('../src/main/address');
const { DEFAULT_BLOCKED_HOSTS, decide, canOpenPage, resolverRules } = require('../src/main/policy');
const { Config, cleanTheme } = require('../src/main/config');
const { cleanRendererName, isAccelerated } = require('../src/main/gpu');

test('addresses are read the way people type them', () => {
  const cases = {
    'https://localhost:7868': 'https://localhost:7868/',
    'localhost:7868': 'https://localhost:7868/',
    7868: 'https://localhost:7868/',
    ' http://127.0.0.1:7860/ ': 'http://127.0.0.1:7860/',
    'https://0.0.0.0:7868': 'https://localhost:7868/',
    'https://192.168.1.20:7868/forge/': 'https://192.168.1.20:7868/forge/',
    'https://[::1]:7868': 'https://[::1]:7868/',
    'https://user:pass@localhost:7868': 'https://localhost:7868/',
  };
  for (const [input, url] of Object.entries(cases)) assert.equal(parseAddress(input).url, url, input);
});

test('internet addresses, other schemes and nonsense are refused', () => {
  for (const input of ['', 'https://civitai.com', '8.8.8.8:7868', 'file:///C:/x', 'javascript://localhost/%0aalert(1)', 'https://', 'https://localhost:99999']) {
    const result = parseAddress(input);
    assert.equal(result.ok, false, input);
    assert.ok(result.error);
  }
});

test('lookalike hosts are not mistaken for local ones', () => {
  const kinds = {
    localhost: 'loopback', 'LOCALHOST.': 'loopback', '127.5.5.5': 'loopback', '[::1]': 'loopback', '[::ffff:7f00:1]': 'loopback',
    '10.0.0.1': 'lan', '172.31.0.1': 'lan', 'my-pc': 'lan', 'pc.local': 'lan', '[fd00::1]': 'lan', '[fe80::1]': 'lan',
    '172.32.0.1': 'public', '192.169.0.1': 'public', 'localhost.evil.com': 'public', '127.0.0.1.evil.com': 'public',
    'evil-localhost.com': 'public', '10.evil.com': 'public', '[2001:db8::1]': 'public', '[::ffff:808:808]': 'public', '': 'public',
  };
  for (const [host, kind] of Object.entries(kinds)) assert.equal(hostKind(host), kind, host);
});

test('the page may load web data, but internet pages never open', () => {
  const web = { webMode: 'web', blockedHosts: DEFAULT_BLOCKED_HOSTS };
  const local = { ...web, webMode: 'local' };
  const ask = (url, settings, resourceType = 'xhr') => decide({ url, resourceType }, settings).allow;

  assert.equal(ask('https://civitai.com/api/v1/models', web), true);
  assert.equal(ask('https://image.civitai.com/a.jpg', web, 'image'), true);
  assert.equal(ask('https://civitai.com/', web, 'mainFrame'), false);
  assert.equal(ask('https://fonts.gstatic.com/x.woff2', web), false);
  assert.equal(ask('file:///C:/Users/me/secret.txt', web), false);

  assert.equal(ask('https://civitai.com/api/v1/models', local), false);
  assert.equal(ask('wss://civitai.com/', local), false);
  assert.equal(ask('https://localhost:7868/queue/join', local), true);
  assert.equal(ask('blob:https://localhost:7868/1', local), true);
});

test('only local pages can be opened', () => {
  for (const url of ['https://localhost:7868/file=a.png', 'blob:https://localhost:7868/1']) assert.equal(canOpenPage(url), true, url);
  for (const url of ['https://civitai.com', 'blob:https://civitai.com/1', 'file:///etc/passwd', 'javascript:1', 'x']) assert.equal(canOpenPage(url), false, url);
});

test('a site name cannot add its own resolver rules', () => {
  assert.equal(resolverRules(['a.com', 'b.com, MAP * 1.2.3.4']), 'MAP wpad ~NOTFOUND, MAP a.com ~NOTFOUND');
});

test('settings survive a restart, and damage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-'));
  new Config(dir).set('address', 'https://localhost:7868/');
  assert.equal(new Config(dir).get('address'), 'https://localhost:7868/');

  const file = path.join(dir, 'neo-settings.json');
  fs.writeFileSync(file, '{"address":"https://evil.com","webMode":7,"blockedHosts":"x","zoom":"big"}');
  const repaired = new Config(dir);
  assert.equal(repaired.get('address'), null);
  assert.equal(repaired.get('webMode'), 'web');
  assert.deepEqual(repaired.get('blockedHosts'), DEFAULT_BLOCKED_HOSTS);
  assert.equal(repaired.get('zoom'), 0);
  const theme = { background: '#000000', field: '#19141a', line: '#2a2c29', text: '#eeeeee', accent: '#ffffff' };
  assert.deepEqual(cleanTheme({ ...theme, extra: 1 }), theme);
  assert.equal(cleanTheme({ ...theme, text: 'red;}' }), null);
  assert.equal(cleanTheme('#000000'), null);

  fs.writeFileSync(file, '{oops');
  assert.equal(new Config(dir).get('address'), null);
  fs.rmSync(dir, { recursive: true });
});

test('software rendering is never reported as acceleration', () => {
  const enabled = { gpu_compositing: 'enabled' };
  const rtx = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 (0x00002684) Direct3D11 vs_5_0 ps_5_0, D3D11)';
  assert.equal(cleanRendererName(rtx), 'NVIDIA GeForce RTX 4090');
  assert.equal(isAccelerated(enabled, rtx), true);
  assert.equal(isAccelerated({ gpu_compositing: 'disabled_software' }, rtx), false);
  assert.equal(isAccelerated(enabled, ''), false);
  for (const name of [
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
  ]) assert.equal(isAccelerated(enabled, name), false, name);
});
