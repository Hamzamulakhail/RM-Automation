const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('RMDesktop', {
  isDesktop: true,
  platform: process.platform,
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  getVersion: () => ipcRenderer.invoke('desktop:get-version'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  installUpdate: () => ipcRenderer.invoke('desktop:install-update'),
  clearCacheAndReload: () => ipcRenderer.invoke('desktop:clear-cache-reload'),
  onUpdateEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('desktop:update-event', listener);
    return () => ipcRenderer.removeListener('desktop:update-event', listener);
  },
});
