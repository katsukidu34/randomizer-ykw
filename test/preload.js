const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pickFolder: (title) => ipcRenderer.invoke('pick-folder', title),
  detectFolders: (game) => ipcRenderer.invoke('detect-folders', game),
  detectGame: () => ipcRenderer.invoke('detect-game'),
  prepareGame: () => ipcRenderer.invoke('prepare-game'),
  onPrepareProgress: (cb) => ipcRenderer.on('prepare-progress', (e, stage) => cb(stage)),
  engineInfo: () => ipcRenderer.invoke('engine-info'),
  engineVersion: () => ipcRenderer.invoke('engine-version'),
  updateFiles: () => ipcRenderer.invoke('update-files'),
  checkUpdate: () => ipcRenderer.invoke('check-update-now'),
  onUpdateStatus: (cb) => ipcRenderer.on('update-status', (e, s) => cb(s)),
  randomize: (cfg) => ipcRenderer.invoke('randomize', cfg),
  wikiData: (cfg) => ipcRenderer.invoke('wiki-data', cfg),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  onProgress: (cb) => ipcRenderer.on('progress', (e, step) => cb(step))
});
