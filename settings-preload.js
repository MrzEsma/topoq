'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('settingsApi', {
  getConfig: () => ipcRenderer.invoke('cfg:get'),
  save: (patch) => ipcRenderer.invoke('cfg:save', patch),
  onNotice: (cb) => ipcRenderer.on('settings:notice', (_e, msg) => cb(msg)),
  onModelChanged: (cb) => ipcRenderer.on('settings:model-changed', (_e, modelId) => cb(modelId)),
});
