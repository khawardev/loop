const { contextBridge, ipcRenderer } = require('electron');

const invoke = ch => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('api', {
  downloadsList: invoke('downloads:list'),
  downloadAction: invoke('downloads:action'),
  onDownloads: fn => ipcRenderer.on('downloads', (_, list) => fn(list)),
  onNewTab: fn => ipcRenderer.on('new-tab', (_, tab) => fn(tab)),
  meta: invoke('meta'),
  icon: invoke('icon'),
  clear: invoke('clear'),
  paths: invoke('paths'),
  dataOpen: invoke('data:open'),
  menu: invoke('menu'),
  credsList: invoke('creds:list'),
  credsReveal: invoke('creds:reveal'),
  credsCheck: invoke('creds:check'),
  credsSave: invoke('creds:save'),
  credsDelete: invoke('creds:delete'),
  credsUpdate: invoke('creds:update'),
  googleAccounts: invoke('google:accounts'),
  openExternal: invoke('open-external'),
  suggest: invoke('suggest'),
  focusHost: invoke('focus-host'),
  updateGet: invoke('update:get'),
  updateCheck: invoke('update:check'),
  updateInstall: invoke('update:install'),
  updateToken: invoke('update:token'),
  onUpdate: fn => ipcRenderer.on('update', (_, u) => fn(u)),
  onCmd: fn => ipcRenderer.on('cmd', (_, c) => fn(c)),
  platform: process.platform,
  theme: mode => ipcRenderer.send('theme', mode),
});
