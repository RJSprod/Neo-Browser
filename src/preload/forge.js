'use strict';

// Electron has no window.prompt(), but Forge Neo uses it (for example to name a
// new style). This gives the page a working one; nothing else is exposed to it.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.executeInMainWorld({
  func: (ask) => {
    window.prompt = (message = '', value = '') => ask(String(message), String(value));
  },
  args: [(message, value) => ipcRenderer.sendSync('forge:prompt', message, value)],
});
