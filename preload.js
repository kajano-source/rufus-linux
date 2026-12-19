'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rufus', {
  // Window controls
  minimize: () => ipcRenderer.send('window-minimize'),
  maximize: () => ipcRenderer.send('window-maximize'),
  close: () => ipcRenderer.send('window-close'),
  getVersion: () => ipcRenderer.invoke('get-app-version'),

  // USB devices
  listDevices: () => ipcRenderer.invoke('list-devices'),
  onDrivesUpdated: (callback) => {
    ipcRenderer.on('usb-drives-updated', (event, drives) => callback(drives));
  },

  // ISO operations
  selectIso: () => ipcRenderer.invoke('select-iso'),
  getIsoInfo: (filePath) => ipcRenderer.invoke('get-iso-info', filePath),

  // Environment / capabilities
  checkTools: () => ipcRenderer.invoke('check-tools'),
  inspectWindowsToGo: (payload) => ipcRenderer.invoke('inspect-windows-to-go', payload),

  // Flash operations
  startFlash: (options) => ipcRenderer.invoke('start-flash', options),
  cancelFlash: () => ipcRenderer.invoke('cancel-flash'),
  onFlashProgress: (callback) => {
    ipcRenderer.on('flash-progress', (event, progress) => callback(progress));
  },

  // Hash calculation
  calculateHashes: (filePath) => ipcRenderer.invoke('calculate-hashes', filePath),
  onHashProgress: (callback) => {
    ipcRenderer.on('hash-progress', (event, progress) => callback(progress));
  },

  // Extras
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  checkUpdates: () => ipcRenderer.invoke('check-updates'),
  saveLog: (content) => ipcRenderer.invoke('save-log', content)
});
