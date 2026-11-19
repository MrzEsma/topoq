'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vt', {
  onState: (cb) => ipcRenderer.on('vt:state', (_e, state, msg) => cb(state, msg)),
  onMicStart: (cb) => ipcRenderer.on('vt:mic-start', () => cb()),
  onMicStop: (cb) => ipcRenderer.on('vt:mic-stop', () => cb()),
  toggle: () => ipcRenderer.send('vt:toggle'),
  sendAudio: (u8) => ipcRenderer.send('vt:audio', u8),
  dragStart: () => ipcRenderer.send('vt:drag-start'),
  dragMove: (dx, dy) => ipcRenderer.send('vt:drag-move', dx, dy),
  dragEnd: () => ipcRenderer.send('vt:drag-end'),
  contextMenu: () => ipcRenderer.send('vt:context-menu'),
});
