'use strict';

const { after, test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { killLeftovers, launch, serve, sleep, tempDir, until } = require('./helpers');

// One at a time: open windows take keyboard focus from each other.
describe('Neo Browser', { concurrency: 1, timeout: 180000 }, () => {
  after(killLeftovers);
  test('first run: refuses internet addresses, then waits for Forge and connects', async () => {
    const probe = await serve();
    await probe.stop();
    const neo = await launch();
    await neo.reach('welcome');
    await neo.shell.fill('.screen input', 'https://civitai.com');
    await neo.shell.click('.screen .primary');
    await neo.shell.waitForFunction(() => document.querySelector('.problem').textContent.includes('is on the internet'));

    await neo.shell.fill('.screen input', `localhost:${probe.port}`);
    await neo.shell.click('.screen .primary');
    await neo.reach('waiting');
    const forge = await serve({ port: probe.port });
    await neo.reach('connected');
    assert.equal(neo.settings().address, `https://localhost:${probe.port}/`);

    // Forge restarts: reloading goes back to waiting, then reconnects.
    await forge.stop();
    await neo.shell.evaluate(() => neo.send('reload'));
    await neo.reach('waiting');
    const again = await serve({ port: probe.port });
    await neo.reach('connected');
    await neo.quit();
    await again.stop();
  });

  test('contacts nothing but Forge', async () => {
    const forge = await serve();
    const netLog = path.join(tempDir('log'), 'net.json');
    // auto_proxy makes Linux search for a proxy the way Windows does by default.
    const neo = await launch({ address: `https://localhost:${forge.port}`, netLog, env: { auto_proxy: '' } });
    await neo.reach('connected');
    await sleep(3000);
    await neo.quit();
    const log = fs.readFileSync(netLog, 'utf8');
    const hosts = new Set([...log.matchAll(/"(?:host|url|destination)":"([^"]+)"/g)]
      .map((m) => m[1]).filter((u) => !/^(file|data|blob|devtools|about):/.test(u))
      .map((u) => u.replace(/^\w+:\/\//, '').replace(/[:/].*$/, '')));
    // What a blocked name becomes. Chromium fails it without looking it up.
    hosts.delete('~NOTFOUND');
    assert.deepEqual([...hosts], ['localhost']);
    await forge.stop();
  });

  test('page features: prompt, storage, links, windows, saving, shortcuts', async () => {
    const forge = await serve();
    const neo = await launch({ address: `https://localhost:${forge.port}` });
    await neo.reach('connected');
    const page = await neo.findPage(`localhost:${forge.port}`);
    assert.deepEqual(await page.evaluate(() => [isSecureContext, typeof require, typeof process, typeof neo]), [true, 'undefined', 'undefined', 'undefined']);
    assert.doesNotMatch(await page.evaluate(() => navigator.userAgent), /electron|neo/i);

    // window.prompt()
    for (const [button, expected] of [['.primary', 'My style'], ['#cancel', null]]) {
      const answer = page.evaluate(() => window.prompt('Style name:', 'x'));
      const box = await neo.findPage('prompt.html');
      await box.waitForFunction(() => document.getElementById('message').textContent === 'Style name:');
      await box.fill('#value', 'My style');
      await box.click(button).catch(() => {}); // The box can close mid-click.
      assert.equal(await answer, expected);
    }

    // Internet links are offered, not opened. Local ones open in a window.
    await neo.answerDialogs(2);
    await page.click('#web');
    await until(async () => (await neo.asked()).length === 1, 'link question');
    assert.match((await neo.asked())[0], /civitai\.com\/models\/1/);
    await page.evaluate(() => { location.href = 'https://example.com/'; });
    await until(async () => (await neo.asked()).length === 2, 'second link question');
    assert.match(page.url(), /localhost/);
    await page.evaluate(() => document.getElementById('local').click());
    const image = await neo.findPage('/image');
    await image.close();

    // Saving a file
    const saved = path.join(tempDir('save'), 'picture.svg');
    await neo.app.evaluate(({ session }, file) => {
      session.fromPartition('persist:forge').once('will-download', (_e, item) => item.setSavePath(file));
    }, saved);
    await page.evaluate(() => document.getElementById('save').click());
    await until(() => fs.existsSync(saved) && fs.statSync(saved).size > 0, 'saved file');

    // Shortcuts and zoom
    await neo.key('=', ['control']);
    await until(async () => (await neo.state()).zoom > 100, 'zoom in');
    await neo.key('0', ['control']);
    await until(async () => (await neo.state()).zoom === 100, 'zoom reset');

    // Forge's saved page data is still there next time.
    await page.evaluate(() => localStorage.setItem('ui', 'kept'));
    await neo.app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 50); });
    await new Promise((r) => neo.app.process().once('exit', r));
    const second = await launch({ dataDir: neo.dataDir });
    await second.reach('connected');
    assert.equal(await (await second.findPage(`localhost:${forge.port}`)).evaluate(() => localStorage.getItem('ui')), 'kept');
    await second.quit();
    await forge.stop();
  });

  test('follows Forge’s theme, and scrolls without scrollbars or touching the page', async () => {
    const forge = await serve();
    const neo = await launch({ address: `https://localhost:${forge.port}` });
    await neo.reach('connected');
    const page = await neo.findPage(`localhost:${forge.port}`);
    await page.evaluate(() => {
      // Gradio can leave the body white and paint a layer above it.
      document.body.innerHTML = '<gradio-app><div class="gradio-container"></div></gradio-app>';
      document.querySelector('.gradio-container').insertAdjacentHTML('beforeend', `
        <style>
          body { margin: 0; background: white; }
          gradio-app { display: block; background: black; }
          .gradio-container { --border-color-primary: #2a2c29; --color-accent: white; height: 4000px; color: #eee; }
          textarea { background: rgb(25 20 26); }
          #list { position: absolute; top: 300px; left: 300px; height: 200px; width: 200px; overflow: auto; } #list div { height: 2000px; }
        </style>
        <div id="txt2img_prompt"><textarea></textarea></div><div id="list"><div></div></div>`);
    });
    const theme = { background: '#000000', field: '#19141a', line: '#2a2c29', text: '#eeeeee', accent: '#ffffff' };
    await until(async () => JSON.stringify((await neo.state()).theme) === JSON.stringify(theme), 'theme');
    assert.deepEqual(neo.settings().theme, theme);
    const bar = () => neo.shell.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await until(async () => (await bar()) === 'rgb(0, 0, 0)', 'the bar to match');

    // No scrollbar takes up room, and scrolling still works.
    assert.deepEqual(await page.evaluate(() => {
      const list = document.getElementById('list');
      return [innerWidth - document.documentElement.clientWidth, list.offsetWidth - list.clientWidth];
    }), [0, 0]);
    // Forge extensions watch the page, so scrolling must not change it.
    await page.evaluate(() => {
      window.changes = [];
      new MutationObserver((all) => window.changes.push(...all.map((m) => m.attributeName || m.type)))
        .observe(document, { attributes: true, childList: true, characterData: true, subtree: true });
    });
    await page.mouse.move(600, 600);
    await page.mouse.wheel(0, 300);
    await until(() => page.evaluate(() => scrollY > 0), 'the page to scroll');
    await page.evaluate(() => scrollTo(0, 0));
    await page.mouse.move(350, 350);
    await page.mouse.wheel(0, 100);
    await until(() => page.evaluate(() => document.getElementById('list').scrollTop > 0), 'the list to scroll');
    await sleep(700);
    assert.deepEqual(await page.evaluate(() => window.changes), []);
    await neo.quit();
    await forge.stop();
  });

  test('window: full screen, resizing, panels and leaving', async () => {
    const forge = await serve();
    const neo = await launch({ address: `https://localhost:${forge.port}` });
    await neo.reach('connected');
    const page = await neo.findPage(`localhost:${forge.port}`);
    const size = () => page.evaluate(() => [innerWidth, innerHeight]);
    const content = () => neo.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
    const fits = (bar) => until(async () => {
      const [[w, h], [cw, ch]] = [await size(), await content()];
      return w === cw && h === ch - bar;
    }, `page to fill the window (bar ${bar})`);

    await fits(44);
    await neo.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
    await until(async () => (await content())[0] === 900, 'resize');
    await fits(44);

    const isFull = () => neo.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
    await neo.key('F11');
    await until(isFull, 'full screen');
    await fits(0);
    await neo.key('F11');
    await until(async () => !(await isFull()), 'leaving full screen');
    await fits(44);

    // Full screen requested by the page itself
    await page.click('#go');
    await page.evaluate(() => {
      window.sizes = [];
      addEventListener('resize', () => window.sizes.push(`${innerWidth}x${innerHeight}`));
      return document.documentElement.requestFullscreen();
    });
    await until(isFull, 'page full screen');
    await fits(0);
    await sleep(1000);
    await fits(0);
    // Every extra size means laying out and drawing the whole page again.
    if (process.platform === 'win32') assert.equal((await page.evaluate(() => window.sizes)).length, 1);
    await page.evaluate(() => document.exitFullscreen());
    await until(async () => !(await isFull()), 'leaving page full screen');
    await fits(44);
    await sleep(1000);
    await fits(44);
    if (process.platform === 'win32') assert.equal((await page.evaluate(() => window.sizes)).length, 2);

    for (const name of ['web', 'graphics', 'menu']) {
      await neo.shell.click(`#${name}`);
      await (await neo.findPage('panel.html')).waitForFunction((n) => !document.querySelector(`[data-section="${n}"]`).hidden, name);
    }
    await neo.shell.click('#menu');
    await until(async () => (await neo.state()).panel === null, 'panel to close');

    // Forge asks before leaving; "Stay" must keep the window, "Leave" must close it.
    page.on('dialog', () => {}); // Stops the test tool answering it first.
    await page.click('#go');
    await page.evaluate(() => { window.confirmLeave = true; });
    const close = () => neo.app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 50); });
    await neo.answerDialogs(1);
    await neo.shell.evaluate(() => { neo.send('restart'); });
    await until(async () => (await neo.asked()).length === 1, 'leave question');
    await sleep(500);
    await neo.app.evaluate(({ app }) => { app.relaunch = () => { throw new Error('Reopened after choosing to stay'); }; });
    assert.equal(await page.evaluate(() => document.title), 'Fake Forge');
    await neo.answerDialogs(0);
    const exited = new Promise((r) => neo.app.process().once('exit', r));
    await close();
    await exited;
    await forge.stop();
  });

  test('explains http/https mix-ups and recovers from a crashed page', async () => {
    const forge = await serve({ secure: false });
    const neo = await launch({ address: `https://localhost:${forge.port}` });
    await neo.reach('protocol');
    await neo.shell.click('.screen .primary');
    await neo.reach('connected');
    assert.equal(neo.settings().address, `http://localhost:${forge.port}/`);
    await neo.app.evaluate(({ webContents }) => {
      webContents.getAllWebContents().find((c) => /^http:/.test(c.getURL())).forcefullyCrashRenderer();
    });
    await neo.reach('crashed');
    await neo.shell.click('.screen .primary');
    await neo.reach('connected');
    await neo.quit();
    await forge.stop();
  });

  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(i.address));
  test('another computer’s certificate must be trusted once, and only that one', { skip: !lan }, async () => {
    const forge = await serve({ host: '0.0.0.0' });
    const address = `https://${lan.address}:${forge.port}`;
    const neo = await launch({ address });
    await neo.reach('certificate');
    await neo.shell.click('.screen .primary');
    await neo.reach('connected');
    await neo.quit();

    const again = await launch({ dataDir: neo.dataDir });
    await again.reach('connected');
    await again.quit();

    const changed = await launch({ address, settings: { trustedCerts: { [lan.address]: 'sha256/old' } } });
    await changed.reach('certificate');
    assert.equal((await changed.state()).connection.certificate.changed, true);
    await changed.quit();
    await forge.stop();
  });

  // Stands in for the internet: a proxy that answers for any host.
  test('web data: allowed without cookies or page address, blocked per site or entirely', { skip: process.platform !== 'linux' }, async () => {
    const seen = [];
    const internet = http.createServer((req, res) => {
      seen.push({ url: req.url, cookie: req.headers.cookie, referer: req.headers.referer });
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('set-cookie', 'track=1');
      res.end('lora info');
    });
    await new Promise((r) => internet.listen(0, '127.0.0.1', r));
    const forge = await serve({ secure: false });
    const neo = await launch({
      address: `http://localhost:${forge.port}`,
      env: { http_proxy: `http://127.0.0.1:${internet.address().port}` },
    });
    await neo.reach('connected');
    const page = await neo.findPage(`localhost:${forge.port}`);
    const load = () => page.evaluate(() => fetch('http://civitai.com/api', { cache: 'no-store' }).then((r) => r.text(), () => 'failed'));

    assert.equal(await load(), 'lora info');
    assert.equal(await load(), 'lora info');
    assert.deepEqual(seen.map((r) => [r.cookie, r.referer]), [[undefined, undefined], [undefined, undefined]]);
    assert.equal((await neo.state()).sites.find((s) => s.host === 'civitai.com').allowed, 2);

    await neo.shell.evaluate(() => neo.send('blockSite', { host: 'civitai.com', block: true }));
    assert.equal(await load(), 'failed');
    await neo.shell.evaluate(() => neo.send('blockSite', { host: 'civitai.com', block: false }));
    assert.equal(await load(), 'lora info');

    await neo.shell.evaluate(() => neo.send('webMode', 'local'));
    const before = seen.length;
    assert.equal(await load(), 'failed');
    assert.equal(seen.length, before);
    assert.equal(await page.evaluate(() => fetch('/image').then((r) => r.status)), 200);
    await neo.quit();
    await forge.stop();
    internet.close();
  });
});
