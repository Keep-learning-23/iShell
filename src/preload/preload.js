'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ishell', {
  createSession: (options) => ipcRenderer.invoke('pty:create', options),
  write: (id, data) => ipcRenderer.send('pty:input', { id, data }),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', { id, cols, rows }),
  kill: (id) => ipcRenderer.send('pty:kill', { id }),
  onData: (callback) => {
    ipcRenderer.on('pty:data', (_event, payload) => callback(payload));
  },
  onExit: (callback) => {
    ipcRenderer.on('pty:exit', (_event, payload) => callback(payload));
  }
});
