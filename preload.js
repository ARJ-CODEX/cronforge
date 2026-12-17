'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cronForge', {
  reportExitState: state => { ipcRenderer.invoke('back-law:state', state).catch(() => {}); },
  snapshot: () => ipcRenderer.invoke('cf:snapshot'),
  plan: action => ipcRenderer.invoke('cf:plan', action),
  execute: token => ipcRenderer.invoke('cf:execute', { token }),
  logs: unitBase => ipcRenderer.invoke('cf:logs', { unitBase }),
  exportData: () => ipcRenderer.invoke('cf:export'),
  exportFile: () => ipcRenderer.invoke('cf:export-file'),
  importFile: () => ipcRenderer.invoke('cf:import-file'),
  explain: (type, schedule) => ipcRenderer.invoke('cf:explain', { type, schedule }),
  openGithub: () => ipcRenderer.invoke('cf:open-github'),
});
