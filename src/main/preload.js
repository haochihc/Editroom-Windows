'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  importMediaDialog: () => ipcRenderer.invoke('dialog:importMedia'),
  probeMedia: (paths) => ipcRenderer.invoke('media:probe', paths),
  extractFrame: (filePath, time, width) => ipcRenderer.invoke('media:extractFrame', { path: filePath, time, width }),
  saveProject: (json, currentPath, saveAs) => ipcRenderer.invoke('project:save', { json, currentPath, saveAs }),
  openProject: () => ipcRenderer.invoke('project:open'),
  defaultExportPath: (name) => ipcRenderer.invoke('export:defaultPath', name),
  chooseExportPath: (defaultPath) => ipcRenderer.invoke('export:choosePath', defaultPath),
  startExport: (payload) => ipcRenderer.invoke('export:start', payload),
  cancelExport: () => ipcRenderer.invoke('export:cancel'),
  onExportProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('export:progress', handler);
    return () => ipcRenderer.removeListener('export:progress', handler);
  },
  // 自动字幕（本地语音识别）
  transcribe: (payload) => ipcRenderer.invoke('asr:transcribe', payload),
  cancelTranscribe: () => ipcRenderer.invoke('asr:cancel'),
  onAsrProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('asr:progress', handler);
    return () => ipcRenderer.removeListener('asr:progress', handler);
  },
  // AI 剪辑
  detectSilences: (payload) => ipcRenderer.invoke('audio:silences', payload),
  detectBeats: (payload) => ipcRenderer.invoke('audio:beats', payload),
  magicPlan: (payload) => ipcRenderer.invoke('magic:plan', payload),
  showItemInFolder: (p) => ipcRenderer.invoke('shell:showItem', p),
  openPath: (p) => ipcRenderer.invoke('shell:open', p),
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  statMedia: (p) => ipcRenderer.invoke('media:stat', p),
  saveMediaCopy: (p, defaultName) => ipcRenderer.invoke('media:saveCopy', { path: p, defaultName }),
  reverseMedia: (p, duration) => ipcRenderer.invoke('media:reverseMedia', { path: p, duration }),
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (_) { return (file && file.path) || ''; }
  },
  setTitle: (title) => ipcRenderer.send('window:setTitle', title),
});