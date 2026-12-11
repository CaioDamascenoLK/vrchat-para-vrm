'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('api', {
  pick: () => ipcRenderer.invoke('pick'),
  pickImages: () => ipcRenderer.invoke('pick-images'),
  import: p => ipcRenderer.invoke('import', p),
  describe: i => ipcRenderer.invoke('describe', i),
  save: (data, name) => ipcRenderer.invoke('save', data, name),
  reveal: p => ipcRenderer.invoke('reveal', p),
  cacheSize: () => ipcRenderer.invoke('cache-size'),
  clearCache: () => ipcRenderer.invoke('clear-cache'),
  pathOf: file => webUtils.getPathForFile(file),
  onProgress: cb => ipcRenderer.on('progress', (_e, v) => cb(v))
});
