'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bb', {
  // settings and welcome windows
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  paceOf: (s) => ipcRenderer.invoke('pace:of', s),
  applyPace: (s, pace) => ipcRenderer.invoke('pace:apply', s, pace),
  testReminder: (kind) => ipcRenderer.invoke('reminder:test', kind),
  openSettings: () => ipcRenderer.invoke('settings:open'),
  openLink: (url) => ipcRenderer.invoke('link:open', url),
  onSettingsChanged: (fn) => ipcRenderer.on('settings:changed', (_e, data) => fn(data)),
  checkUpdates: () => ipcRenderer.invoke('updates:check'),
  openUpdate: () => ipcRenderer.invoke('updates:open'),
  onShowTab: (fn) => ipcRenderer.on('settings:tab', (_e, tab) => fn(tab)),
  onUpdateState: (fn) => ipcRenderer.on('updates:state', (_e, data) => fn(data)),
  historyInfo: () => ipcRenderer.invoke('history:info'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  historyReport: (kind, offset) => ipcRenderer.invoke('history:report', kind, offset),
  shortcutInfo: () => ipcRenderer.invoke('shortcuts:info'),
  holdShortcuts: (held) => ipcRenderer.send('shortcuts:hold', held === true),
  callInfo: () => ipcRenderer.invoke('calls:info'),
  onCallsChanged: (fn) => ipcRenderer.on('calls:changed', () => fn()),

  // full-screen break (done / snooze / keepGoing are shared with the pop-up)
  onBreakShow: (fn) => ipcRenderer.on('break:show', (_e, data) => fn(data)),
  breakSkip: () => ipcRenderer.send('break:skip'),

  // popup window
  onShow: (fn) => ipcRenderer.on('popup:show', (_e, data) => fn(data)),
  // how: 'auto' when the pop-up closed without an answer: its time was up, or Esc on a water reminder
  done: (how) => ipcRenderer.send('popup:done', how === 'auto' ? 'auto' : 'click'),
  snooze: (minutes) => ipcRenderer.send('popup:snooze', minutes),
  keepGoing: () => ipcRenderer.send('popup:keep'),
  back: (p) => ipcRenderer.send('popup:back', p === 'stand' ? 'stand' : 'sit'), // a break at a sit-stand desk is over
  posture: (p) => ipcRenderer.send('popup:posture', p === 'stand' ? 'stand' : 'sit'), // the tiny pop-up in a call
  place: (setup) => ipcRenderer.send('popup:place', String(setup)), // "Where are you working today?"
  startBreak: () => ipcRenderer.send('popup:start'), // the heads-up before a full-screen break
  onPress: (fn) => ipcRenderer.on('button:press', (_e, name) => fn(name)), // a keyboard shortcut: 'done' or 'snooze'
  resize: (height) => ipcRenderer.send('popup:resize', height),
});
