const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('perch', {
  getState: () => ipcRenderer.invoke('get-state'),
  action: (name, payload) => ipcRenderer.invoke('action', name, payload),
  onUpdate: (callback) => { ipcRenderer.on('update', (_event, state) => callback(state)); },
});
