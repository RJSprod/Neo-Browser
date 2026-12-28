'use strict';

// What people expect from any browser page, which Electron leaves out:
// right-click menus, prompt(), new windows, and links to other sites.
const path = require('node:path');
const { BrowserWindow, Menu, clipboard, dialog, ipcMain, shell } = require('electron');
const { canOpenPage, isWebLink } = require('./policy');
const { UI, PRELOAD, forgeWebPreferences } = require('./window');

let linkDialogOpen = false;

/** Internet pages never open inside Neo Browser. */
async function offerWebLink(parent, url) {
  if (linkDialogOpen) return;
  linkDialogOpen = true;
  try {
    const { response } = await dialog.showMessageBox(parent, {
      type: 'info',
      message: 'This link goes to the internet',
      detail: `${url.length > 300 ? `${url.slice(0, 300)}…` : url}\n\nNeo Browser only opens pages on your own machine.`,
      buttons: ['Copy link', 'Open in default browser', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (response === 0) clipboard.writeText(url);
    if (response === 1) await shell.openExternal(url);
  } finally {
    linkDialogOpen = false;
  }
}

function showContextMenu(contents, parent, p) {
  const items = [];
  const group = (...entries) => {
    if (items.length && entries.length) items.push({ type: 'separator' });
    items.push(...entries);
  };

  if (p.linkURL && /^https?:/i.test(p.linkURL)) {
    const local = canOpenPage(p.linkURL);
    group(
      {
        label: local ? 'Open link in new window' : 'Open link in default browser',
        click: () => (local ? openWindow(p.linkURL) : shell.openExternal(p.linkURL)),
      },
      { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) },
    );
  }
  if (p.mediaType === 'image' && p.hasImageContents) {
    group(
      { label: 'Copy image', click: () => contents.copyImageAt(p.x, p.y) },
      { label: 'Save image as…', click: () => contents.downloadURL(p.srcURL) },
      ...(canOpenPage(p.srcURL) && /^https?:/.test(p.srcURL)
        ? [{ label: 'Open image in new window', click: () => openWindow(p.srcURL) }] : []),
    );
  }
  if (p.mediaType === 'video' && p.srcURL) {
    group({ label: 'Save video as…', click: () => contents.downloadURL(p.srcURL) });
  }
  if (p.isEditable) {
    group(
      { label: 'Undo', enabled: p.editFlags.canUndo, click: () => contents.undo() },
      { label: 'Redo', enabled: p.editFlags.canRedo, click: () => contents.redo() },
      { type: 'separator' },
      { label: 'Cut', enabled: p.editFlags.canCut, click: () => contents.cut() },
      { label: 'Copy', enabled: p.editFlags.canCopy, click: () => contents.copy() },
      { label: 'Paste', enabled: p.editFlags.canPaste, click: () => contents.paste() },
      { label: 'Select all', click: () => contents.selectAll() },
    );
  } else if (p.selectionText.trim()) {
    group({ label: 'Copy', click: () => contents.copy() });
  }
  group({ label: 'Inspect', click: () => contents.inspectElement(p.x, p.y) });
  Menu.buildFromTemplate(items).popup({ window: parent });
}

const popupOptions = () => ({
  width: 1100,
  height: 850,
  autoHideMenuBar: true,
  title: 'Neo Browser',
  backgroundColor: '#1b1b1f',
  webPreferences: { ...forgeWebPreferences },
});

function openWindow(url) {
  new BrowserWindow(popupOptions()).loadURL(url).catch(() => {});
}

/** Applies to the Forge page and to any window it opens. */
function guardPage(contents, findParent) {
  const parent = () => findParent(contents);

  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.on('will-attach-webview', (event) => event.preventDefault());

  const guardNavigation = (event) => {
    if (!event.isMainFrame || canOpenPage(event.url)) return;
    event.preventDefault();
    if (isWebLink(event.url)) offerWebLink(parent(), event.url);
  };
  contents.on('will-navigate', guardNavigation);
  contents.on('will-redirect', guardNavigation);

  contents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank' || url.startsWith('blob:') || canOpenPage(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: popupOptions() };
    }
    if (isWebLink(url)) offerWebLink(parent(), url);
    return { action: 'deny' };
  });

  contents.on('context-menu', (_e, params) => showContextMenu(contents, parent(), params));
}

/** Answers window.prompt(). The page is paused until returnValue is set. */
function handlePrompts(isForgePage, findParent) {
  ipcMain.on('forge:prompt', (event, message, value) => {
    if (!isForgePage(event.sender)) {
      event.returnValue = null;
      return;
    }
    const box = new BrowserWindow({
      parent: findParent(event.sender),
      modal: true,
      show: false,
      width: 440,
      height: 176,
      useContentSize: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      autoHideMenuBar: true,
      title: 'Forge Neo',
      webPreferences: { preload: path.join(PRELOAD, 'prompt.js'), spellcheck: false },
    });
    let answer = null;
    const { webContents } = box;
    webContents.ipc.handle('prompt:question', () => ({ message, value }));
    webContents.ipc.on('prompt:answer', (_e, text) => {
      answer = typeof text === 'string' ? text : null;
      box.close();
    });
    box.once('ready-to-show', () => box.show());
    box.once('closed', () => {
      event.returnValue = answer;
    });
    box.loadFile(path.join(UI, 'prompt.html'));
  });
}

module.exports = { guardPage, handlePrompts };
