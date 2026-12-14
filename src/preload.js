'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bb', {
  // settings window
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  testReminder: (kind) => ipcRenderer.invoke('reminder:test', kind),
  openLink: (url) => ipcRenderer.invoke('link:open', url),
  onSettingsChanged: (fn) => ipcRenderer.on('settings:changed', (_e, data) => fn(data)),

  // popup window
  onShow: (fn) => ipcRenderer.on('popup:show', (_e, data) => fn(data)),
  done: () => ipcRenderer.send('popup:done'),
  snooze: (minutes) => ipcRenderer.send('popup:snooze', minutes),
  keepGoing: () => ipcRenderer.send('popup:keep'),
  resize: (height) => ipcRenderer.send('popup:resize', height),
});
