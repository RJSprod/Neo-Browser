'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('neo', {
  getState: () => ipcRenderer.invoke('ui:state'),
  onState: (fn) => ipcRenderer.on('ui:state', (_e, state) => fn(state)),
  onFocusAddress: (fn) => ipcRenderer.on('ui:focus-address', () => fn()),
  send: (action, payload) => ipcRenderer.invoke('ui:action', action, payload),
});
