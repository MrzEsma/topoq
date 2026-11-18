'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('settingsApi', {
  getConfig: () => ipcRenderer.invoke('cfg:get'),
  save: (patch) => ipcRenderer.invoke('cfg:save', patch),
  testKey: (key) => ipcRenderer.invoke('cfg:test-key', key),
  onNotice: (cb) => ipcRenderer.on('settings:notice', (_e, msg) => cb(msg)),
});
