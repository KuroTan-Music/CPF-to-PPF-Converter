const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('converter', {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  language: id => ipcRenderer.invoke('app:language', id),
  theme: mode => ipcRenderer.invoke('app:theme', mode),
  add: () => ipcRenderer.invoke('queue:choose-input'),
  drop: async files => {
    const entries = [];
    let failed = false;
    for (const file of files) {
      try {
        const path = webUtils.getPathForFile(file);
        entries.push(path ? { path } : { name: file.name, bytes: await file.arrayBuffer() });
      } catch {
        failed = true;
      }
    }
    return (await ipcRenderer.invoke('queue:drop', entries)) && !failed;
  },
  folders: path => ipcRenderer.invoke('folder:list', path),
  createFolder: (path, name) => ipcRenderer.invoke('folder:create', path, name),
  selectFolder: path => ipcRenderer.invoke('folder:select', path),
  dropRegion: (x, y, width, height) => ipcRenderer.invoke('queue:drop-region', x, y, width, height),
  remove: paths => ipcRenderer.invoke('queue:remove', paths),
  clear: () => ipcRenderer.invoke('queue:clear'),
  move: (paths, target, after) => ipcRenderer.invoke('queue:move', paths, target, after),
  start: () => ipcRenderer.invoke('queue:start'),
  retry: () => ipcRenderer.invoke('queue:retry'),
  skip: () => ipcRenderer.invoke('queue:skip'),
  cancel: () => ipcRenderer.invoke('queue:cancel'),
  onChange: callback => ipcRenderer.on('queue:changed', (_event, state) => callback(state)),
  onDropResult: callback => ipcRenderer.on('queue:drop-result', (_event, success) => callback(success)),
});
