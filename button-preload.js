'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vt', {
  onState: (cb) => ipcRenderer.on('vt:state', (_e, state, msg) => cb(state, msg)),
  onMicStart: (cb) => ipcRenderer.on('vt:mic-start', (_e, languages) => cb(languages)),
  onMicStop: (cb) => ipcRenderer.on('vt:mic-stop', () => cb()),
  loadEngineAssets: () => ipcRenderer.invoke('vt:engine-assets'),
  engineReady: (modelId) => ipcRenderer.send('vt:engine-ready', modelId),
  recordingStarted: () => ipcRenderer.send('vt:recording-started'),
  transcript: (text, hasFinal) => ipcRenderer.send('vt:transcript', { text, hasFinal }),
  recordingStopped: (text) => ipcRenderer.send('vt:recording-stopped', text),
  engineError: (message) => ipcRenderer.send('vt:engine-error', message),
  toggle: () => ipcRenderer.send('vt:toggle'),
  dragStart: () => ipcRenderer.send('vt:drag-start'),
  dragMove: (dx, dy) => ipcRenderer.send('vt:drag-move', dx, dy),
  dragEnd: () => ipcRenderer.send('vt:drag-end'),
  contextMenu: () => ipcRenderer.send('vt:context-menu'),
});
