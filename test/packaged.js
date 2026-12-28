'use strict';

// Checks a finished build: node test/packaged.js "path/to/Neo Browser.exe"
// Starts it like a user would, opens a stand-in Forge over https, then closes it.
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { serve, sleep, tempDir, until } = require('./helpers');

const exe = process.argv[2];
const PORT = 9777;

(async () => {
  const forge = await serve();
  const dataDir = tempDir('packaged');
  fs.writeFileSync(path.join(dataDir, 'neo-settings.json'), JSON.stringify({ address: `https://localhost:${forge.port}` }));
  const started = Date.now();
  const child = spawn(exe, [`--user-data-dir=${dataDir}`, `--remote-debugging-port=${PORT}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], { stdio: 'ignore' });

  const targets = () => fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  await until(async () => (await targets()).some((t) => t.url === `https://localhost:${forge.port}/` && t.title === 'Fake Forge'), 'Forge page', 60000);
  console.log(`Forge page open after ${((Date.now() - started) / 1000).toFixed(1)} s`);

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const pages = browser.contexts().flatMap((c) => c.pages());
  const shell = pages.find((p) => p.url().includes('shell.html'));
  const state = await until(async () => {
    const s = await shell.evaluate(() => neo.getState());
    return s.connection.state === 'connected' && s.gpu && s;
  }, 'connected state');
  console.log(`Version ${state.version}, Chromium ${state.engine}, renderer: ${state.gpu.renderer || 'none'}, accelerated: ${state.gpu.on}`);
  if (process.env.SCREENSHOT && process.platform === 'win32') {
    await sleep(1000);
    execFileSync('powershell', ['-NoProfile', '-Command', `
      Add-Type -AssemblyName System.Windows.Forms, System.Drawing
      $b = [Windows.Forms.SystemInformation]::VirtualScreen
      $i = New-Object Drawing.Bitmap $b.Width, $b.Height
      [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
      $i.Save($env:SCREENSHOT)`]);
  }

  const exited = new Promise((r) => child.once('exit', r));
  await shell.evaluate(() => { setTimeout(() => window.close(), 50); });
  await Promise.race([exited, new Promise((_r, reject) => { setTimeout(() => reject(new Error('Did not close')), 15000); })]);
  console.log('Closed cleanly');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
