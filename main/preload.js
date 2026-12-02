'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('gamersp', {
  getInfo: () => ipcRenderer.invoke('app:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  scanGames: (force) => ipcRenderer.invoke('games:scan', force),
  addCustomGame: (payload) => ipcRenderer.invoke('games:addCustom', payload),
  removeCustomGame: (id) => ipcRenderer.invoke('games:removeCustom', id),
  pickFolder: (options) => ipcRenderer.invoke('dialog:pickFolder', options),
  getDiscovered: () => ipcRenderer.invoke('discovery:list'),
  onDiscovery: (callback) => subscribe('discovery:update', callback),
  getLauncherIcons: () => ipcRenderer.invoke('launcher:icons'),
  onLauncherIcons: (callback) => subscribe('launcher:icons', callback),
  pingPeer: (ip, port) => ipcRenderer.invoke('peer:ping', { ip, port }),
  sendGame: (payload) => ipcRenderer.invoke('transfer:send', payload),
  resumeTransfer: (id) => ipcRenderer.invoke('transfer:resume', { id }),
  cancelTransfer: (id) => ipcRenderer.invoke('transfer:cancel', { id }),
  listTransfers: () => ipcRenderer.invoke('transfer:list'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  openPath: (target) => ipcRenderer.invoke('shell:openPath', target),
  openLauncher: (name) => ipcRenderer.invoke('launcher:open', name),
  onTransfer: (callback) => subscribe('transfer:update', callback),
  onTransferFinished: (callback) => subscribe('transfer:finished', callback),
  onMaximized: (callback) => subscribe('window:maximized', callback),
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMax: () => ipcRenderer.send('window:toggleMax'),
    close: () => ipcRenderer.send('window:close'),
  },
});
