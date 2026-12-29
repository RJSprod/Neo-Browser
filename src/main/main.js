'use strict';

const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, screen } = require('electron');
const { Config, cleanTheme } = require('./config');
const { ForgeSession, lockDownUiSession, stopDictionaryDownloads } = require('./forge-session');
const { keepAccelerationOn, readGpu } = require('./gpu');
const { guardPage, handlePrompts } = require('./page-features');
const { resolverRules } = require('./policy');
const { NeoWindow } = require('./window');

app.setName('Neo Browser');
app.setAppUserModelId('local.neobrowser.app');
const config = new Config(app.getPath('userData'));

const cardAtStart = config.get('graphicsCard');
keepAccelerationOn(cardAtStart);
stopDictionaryDownloads();
const blockedAtStart = [...config.get('blockedHosts')];
app.commandLine.appendSwitch('host-resolver-rules', resolverRules(blockedAtStart));
// Look like the browser engine this is, without naming the app to websites.
app.userAgentFallback = app.userAgentFallback.replace(/ (?:neo-?browser|electron)\/\S+/gi, '');

let main = null;
let forge = null;
let gpu = null;

const parentOf = (contents) => {
  const own = BrowserWindow.fromWebContents(contents);
  return own && !own.isDestroyed() ? own : main.win;
};
const isForgePage = (contents) => contents.session === forge?.ses;

// ---- state shown in the app's own bar and panel --------------------------

function state() {
  const zoom = config.get('zoom');
  const blocked = config.get('blockedHosts');
  const listed = new Map(blocked.map((host) => [host, { host, allowed: 0, blocked: 0 }]));
  for (const [host, entry] of forge.hosts) listed.set(host, entry);
  return {
    version: app.getVersion(),
    engine: process.versions.chrome,
    address: config.get('address'),
    connection: main.connection,
    panel: main.panel,
    zoom: Math.round(1.2 ** zoom * 100),
    webMode: config.get('webMode'),
    theme: config.get('theme'),
    sites: [...listed.values()].map((s) => ({
      ...s,
      isBlocked: blocked.includes(s.host),
      needsRestart: blockedAtStart.includes(s.host) && !blocked.includes(s.host),
    })),
    gpu,
    graphicsCard: config.get('graphicsCard'),
    cardNeedsRestart: config.get('graphicsCard') !== cardAtStart,
  };
}

let stateTimer = null;
function pushState() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => {
    stateTimer = null;
    if (!main || main.win.isDestroyed()) return;
    const next = state();
    main.win.webContents.send('ui:state', next);
    main.panelView.webContents.send('ui:state', next);
  }, 50);
}

async function updateGpu() {
  if (main.win.isDestroyed()) return;
  gpu = await readGpu(main.win.webContents);
  // Windows can pick a virtual adapter in a remote session. Restarting then
  // goes straight to the real card.
  if (!gpu.on && cardAtStart === 'windows') config.set('graphicsCard', 'fastest');
  pushState();
}

function restart() {
  main.restartOnClose = true;
  main.win.close();
}

const actions = {
  open: (address) => main.open(address),
  retry: () => main.connect(),
  reload: () => main.reload(),
  panel: (name) => main.showPanel(['web', 'graphics', 'menu'].includes(name) ? name : null),
  trust: () => {
    const { state: screen, certificate } = main.connection;
    if (screen !== 'certificate') return;
    forge.trustCertificate(certificate);
    main.connect();
  },
  webMode: async (mode) => {
    config.set('webMode', mode === 'local' ? 'local' : 'web');
    await forge.applyWebMode();
    pushState();
  },
  blockSite: ({ host, block }) => {
    const others = config.get('blockedHosts').filter((h) => h !== host);
    config.set('blockedHosts', block ? [...others, String(host)].sort() : others);
    pushState();
  },
  graphicsCard: (card) => {
    config.set('graphicsCard', card === 'fastest' ? 'fastest' : 'windows');
    pushState();
  },
  zoom: (step) => main.setZoom(step === 0 ? 0 : config.get('zoom') + step),
  fullScreen: () => main.toggleFullScreen(),
  devTools: () => main.page.openDevTools({ mode: 'detach' }),
  copyGpu: () => clipboard.writeText(JSON.stringify(gpu, null, 2)),
  restart,
  forget: async () => {
    const { response } = await dialog.showMessageBox(main.win, {
      type: 'warning',
      message: 'Clear everything Forge Neo has saved in this browser?',
      detail: 'This removes sign-ins and page preferences kept by the browser. Your images, models and Forge’s own settings are not touched.',
      buttons: ['Clear', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return;
    await forge.ses.clearStorageData();
    await forge.ses.clearCache();
    main.showPanel(null);
    main.reload({ ignoreCache: true });
  },
};

function wireUi() {
  ipcMain.on('forge:theme', (event, reported) => {
    const theme = event.sender === main.page && cleanTheme(reported);
    if (!theme) return;
    config.set('theme', theme);
    main.applyTheme();
  });
  const isUi = (contents) => contents === main.win.webContents || contents === main.panelView.webContents;
  ipcMain.handle('ui:state', (event) => (isUi(event.sender) ? state() : null));
  ipcMain.handle('ui:action', (event, name, payload) => {
    if (!isUi(event.sender) || !Object.hasOwn(actions, name)) return null;
    return actions[name](payload);
  });
}

// ---- keyboard ------------------------------------------------------------

function shortcut(input) {
  if (input.type !== 'keyDown' || input.alt || input.meta) return null;
  const key = input.key.toLowerCase();
  if (!input.control) {
    return {
      f5: () => main.reload(),
      f11: () => !input.isAutoRepeat && main.toggleFullScreen(),
      f12: () => main.page.toggleDevTools(),
    }[key];
  }
  if (input.shift && key !== '+') {
    return { r: () => main.reload({ ignoreCache: true }), i: () => main.page.toggleDevTools() }[key];
  }
  return {
    r: () => main.reload(),
    l: () => main.focusAddress(),
    '+': () => actions.zoom(0.5),
    '=': () => actions.zoom(0.5),
    '-': () => actions.zoom(-0.5),
    0: () => actions.zoom(0),
  }[key];
}

app.on('web-contents-created', (_e, contents) => {
  // devtools:// windows are created with these events too; leave them alone.
  if (contents.getType() === 'remote') return;
  if (isForgePage(contents)) guardPage(contents, parentOf);
  contents.on('before-input-event', (event, input) => {
    if (!main) return;
    const isMain = [main.page, main.win.webContents, main.panelView.webContents].includes(contents);
    const run = isMain && shortcut(input);
    if (!run) return;
    event.preventDefault();
    run();
  });
  // Ctrl+wheel, unless the page used it itself (the inpainting canvas does).
  contents.on('zoom-changed', (_event, direction) => {
    if (contents === main?.page) actions.zoom(direction === 'in' ? 0.5 : -0.5);
  });
});

// ---- startup -------------------------------------------------------------

function start() {
  Menu.setApplicationMenu(null);
  lockDownUiSession();
  forge = new ForgeSession(config, { onActivity: pushState });
  handlePrompts(isForgePage, parentOf);

  main = new NeoWindow({ config, forge, onState: pushState });
  wireUi();
  forge.ses.on('will-download', (_e, item) => {
    item.on('updated', () => {
      const total = item.getTotalBytes();
      if (!main.win.isDestroyed()) main.win.setProgressBar(total ? item.getReceivedBytes() / total : 2);
    });
    item.once('done', () => {
      if (!main.win.isDestroyed()) main.win.setProgressBar(-1);
    });
  });

  forge.applyWebMode().then(() => main.connect());

  // Reconnecting over Remote Desktop or Moonlight can change the screen and
  // reset the graphics card, so lay out, redraw and check again.
  let settle;
  const displayChanged = () => {
    clearTimeout(settle);
    settle = setTimeout(() => {
      main.refreshDisplay();
      updateGpu();
    }, 500);
  };
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, displayChanged);
  powerMonitor.on('resume', displayChanged);
  powerMonitor.on('unlock-screen', displayChanged);
  app.on('gpu-info-update', updateGpu);
  app.on('child-process-gone', (_e, { type }) => {
    if (type === 'GPU') displayChanged();
  });
  nativeTheme.on('updated', pushState);
  main.win.webContents.once('did-finish-load', updateGpu);

  main.win.on('closed', () => {
    // The portable app runs from a temporary copy, so reopen the original file.
    const original = process.env.PORTABLE_EXECUTABLE_FILE;
    if (main.restartOnClose) app.relaunch(original ? { execPath: original, args: [] } : undefined);
    app.quit();
  });
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => main?.focus());
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(start);
} else {
  app.quit();
}
