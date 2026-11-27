const { contextBridge, ipcRenderer } = require('electron');

const invoke = ch => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('api', {
  meta: invoke('meta'),
  icon: invoke('icon'),
  clear: invoke('clear'),
  paths: invoke('paths'),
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
  onUpdate: fn => ipcRenderer.on('update', (_, u) => fn(u)),
  onCmd: fn => ipcRenderer.on('cmd', (_, c) => fn(c)),
  platform: process.platform,
  theme: mode => ipcRenderer.send('theme', mode),
});
