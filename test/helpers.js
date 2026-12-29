'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const ROOT = process.env.NEO_ROOT || path.join(__dirname, '..');
const tempDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `neo-${name}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, what, timeout = 12000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await Promise.resolve().then(check).catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(60);
  }
}

let tls;
function selfSigned() {
  if (tls) return tls;
  const dir = tempDir('tls');
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=forge-test'], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  tls = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  return tls;
}

// The parts of a Forge Neo page that a browser can get wrong.
const PAGE = `<!doctype html><title>Fake Forge</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<script src="https://cdnjs.cloudflare.com/ajax/libs/iframe-resizer/4.3.1/iframeResizer.contentWindow.min.js" async></script>
<button id="go">Generate</button>
<a id="web" href="https://civitai.com/models/1" target="_blank">CivitAI</a>
<a id="local" href="/image" target="_blank">Image</a>
<a id="save" href="/image" download="picture.svg">Save</a>
<script>addEventListener('beforeunload', (e) => { if (window.confirmLeave) e.preventDefault(); });</script>`;

function serve({ secure = true, port = 0, host = '127.0.0.1' } = {}) {
  const handler = (req, res) => {
    if (req.url === '/image') {
      res.setHeader('content-type', 'image/svg+xml');
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#e60"/></svg>');
    }
    res.setHeader('content-type', 'text/html');
    res.end(PAGE);
  };
  const server = secure ? https.createServer(selfSigned(), handler) : http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve({
      port: server.address().port,
      stop: () => new Promise((r) => {
        server.close(r);
        server.closeAllConnections();
      }),
    }));
  });
}

const running = new Set();
function killLeftovers() {
  for (const child of running) if (child.exitCode === null) child.kill('SIGKILL');
}

async function launch({ address, settings = {}, dataDir = tempDir('data'), netLog, env = {} } = {}) {
  const file = path.join(dataDir, 'neo-settings.json');
  if (address) fs.writeFileSync(file, JSON.stringify({ address, ...settings }));
  const clean = { ...process.env };
  for (const name of Object.keys(clean)) if (/^(https?|all|no)_proxy$|^NODE_OPTIONS$/i.test(name)) delete clean[name];

  const app = await _electron.launch({
    executablePath: require('electron'),
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${dataDir}`, ...(netLog ? [`--log-net-log=${netLog}`] : []), ROOT],
    env: { ...clean, ...env },
  });
  running.add(app.process());
  const findPage = (part) => until(() => app.windows().find((p) => p.url().includes(part)), `page ${part}`);
  const shell = await findPage('shell.html');
  const state = () => shell.evaluate(() => neo.getState());
  return {
    app,
    dataDir,
    findPage,
    shell,
    state,
    reach: async (name) => {
      let last;
      await until(async () => (last = (await state()).connection).state === name, `"${name}" screen`)
        .catch((e) => { throw new Error(`${e.message}; still at ${JSON.stringify(last)}`); });
    },
    settings: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    /** Replaces the native message box, returning a list of what was asked. */
    async answerDialogs(response) {
      await app.evaluate(({ dialog }, r) => {
        global.asked ||= [];
        global.answer = r;
        dialog.showMessageBox = async (...args) => (global.asked.push(args.at(-1)), { response: global.answer });
        dialog.showMessageBoxSync = (...args) => (global.asked.push(args.at(-1)), global.answer);
      }, response);
    },
    asked: () => app.evaluate(() => global.asked.map((a) => `${a.message}|${a.detail || ''}`)),
    async key(keyCode, modifiers = []) {
      await app.evaluate(({ webContents }, k) => {
        const page = webContents.getAllWebContents().find((c) => /^https?:/.test(c.getURL()));
        page.sendInputEvent({ type: 'keyDown', ...k });
        page.sendInputEvent({ type: 'keyUp', ...k });
      }, { keyCode, modifiers });
    },
    quit: async () => {
      const exited = new Promise((r) => app.process().once('exit', r));
      await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
      await exited;
    },
  };
}

module.exports = { killLeftovers, launch, serve, sleep, tempDir, until };
