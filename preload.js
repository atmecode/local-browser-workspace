const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workspace', {
  getWorkspace: () => ipcRenderer.invoke('workspace:get'),
  listDirectories: (dir) => ipcRenderer.invoke('workspace:list', dir),
  setWorkspace: (dir) => ipcRenderer.invoke('workspace:set', dir),

  terminalStart: (size) => ipcRenderer.invoke('terminal:start', size),
  terminalWrite: (data) => ipcRenderer.send('terminal:write', data),
  terminalResize: (size) => ipcRenderer.send('terminal:resize', size),
  onTerminalData: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('terminal:data', listener);
    return () => ipcRenderer.removeListener('terminal:data', listener);
  },
  onTerminalExit: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('terminal:exit', listener);
    return () => ipcRenderer.removeListener('terminal:exit', listener);
  },

  openBrowser: () => ipcRenderer.invoke('browser:open'),
  browserStatus: () => ipcRenderer.invoke('browser:status'),
  getConsoleSnapshot: () => ipcRenderer.invoke('console:snapshot'),
  clearConsoleLogs: () => ipcRenderer.invoke('console:clear'),
  onConsoleEntry: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('console:entry', listener);
    return () => ipcRenderer.removeListener('console:entry', listener);
  },
  onConsoleStatus: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('console:status', listener);
    return () => ipcRenderer.removeListener('console:status', listener);
  },
  getNetworkSnapshot: () => ipcRenderer.invoke('network:snapshot'),
  clearNetworkRequests: () => ipcRenderer.invoke('network:clear'),
  onNetworkEntry: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('network:entry', listener);
    return () => ipcRenderer.removeListener('network:entry', listener);
  },
  getInterceptState: () => ipcRenderer.invoke('intercept:state'),
  setIntercept: (enabled) => ipcRenderer.invoke('intercept:set', enabled),
  continueInterceptPaused: () => ipcRenderer.invoke('intercept:continue'),
  reloadActiveBrowserPage: () => ipcRenderer.invoke('browser:reloadActive'),
  mcpInfo: () => ipcRenderer.invoke('mcp:info'),
  setMcpMode: (mode) => ipcRenderer.invoke('mcp:setMode', mode),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggleFullscreen'),

  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
});
