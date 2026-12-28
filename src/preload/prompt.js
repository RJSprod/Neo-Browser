'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('question', {
  get: () => ipcRenderer.invoke('prompt:question'),
  answer: (text) => ipcRenderer.send('prompt:answer', text),
});
