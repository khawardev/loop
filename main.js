const { app, BrowserWindow, ipcMain, net, session, nativeTheme, safeStorage, Menu, shell, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const isMac = process.platform === 'darwin';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

// The app is called Loop, but it keeps its original internal name: that name picks the data folder
// (~/Library/Application Support/Accounts: logins, sessions) and the Keychain key ("Accounts Safe Storage")
// that saved passwords are encrypted with. Renaming it would lose every login and make passwords unreadable.
app.setName('Accounts');
app.setAboutPanelOptions({ applicationName: 'Loop' });

// Present as Google Chrome of the same engine version, like a normal browser: no Electron/app tokens in the
// user agent, and "Google Chrome" in the brand hints (Electron only reports "Chromium"). Sites such as Google
// sign-in reject browsers whose identity is inconsistent.
const CHROME_FULL = process.versions.chrome, CHROME_MAJOR = CHROME_FULL.split('.')[0];
app.userAgentFallback = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
const BRANDS = `"Google Chrome";v="${CHROME_MAJOR}", "Chromium";v="${CHROME_MAJOR}", "Not=A?Brand";v="24"`;
const FULL_BRANDS = `"Google Chrome";v="${CHROME_FULL}", "Chromium";v="${CHROME_FULL}", "Not=A?Brand";v="24.0.0.0"`;
const branded = new WeakSet();
function chromeIdentity(ses) {
  if (branded.has(ses) || ses === session.defaultSession) return;
  branded.add(ses);
  ses.setUserAgent(app.userAgentFallback);
  // Request-side brand hints; the page-side navigator.userAgentData is matched in webview-preload.js.
  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    const h = d.requestHeaders;
    for (const k in h) {
      if (/^sec-ch-ua$/i.test(k)) h[k] = BRANDS;
      else if (/^sec-ch-ua-full-version-list$/i.test(k)) h[k] = FULL_BRANDS;
    }
    cb({ requestHeaders: h });
  });
}

/* ---------- shared Google sign-in ---------- */

// Every login has its own cookie jar, but Google accounts should be shared: sign into Google in one login and
// the next login you open lists it in Google's account picker. Only google.com cookies; site cookies stay isolated.
// One-way on purpose: each login feeds its Google cookie changes into a hidden 'persist:google-shared' jar, and a
// login copies that jar in when it opens. Live two-way mirroring between open logins looped forever (Google
// rotates its cookies, each copy triggered another rotation) and pegged the CPU.
const sharedJar = () => session.fromPartition('persist:google-shared');
const seeded = new WeakSet();
function cookieDetails(c) {
  const host = c.domain.replace(/^\./, '');
  const d = { url: `https://${host}${c.path || '/'}`, name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite };
  if (!c.hostOnly) d.domain = c.domain; // host-only (incl. __Host-) cookies must not carry a domain
  if (!c.session && c.expirationDate) d.expirationDate = c.expirationDate;
  return d;
}
async function syncGoogleCookies(ses) {
  if (seeded.has(ses) || ses === session.defaultSession) return;
  seeded.add(ses);
  const shared = sharedJar();
  for (const c of await shared.cookies.get({ domain: 'google.com' })) await ses.cookies.set(cookieDetails(c)).catch(() => {});
  ses.cookies.on('changed', (_, c, cause, removed) => {
    if (!/(^|\.)google\.com$/.test(c.domain || '') || (removed && cause === 'overwrite')) return; // overwrite → new value follows
    (removed ? shared.cookies.remove(`https://${c.domain.replace(/^\./, '')}${c.path || '/'}`, c.name) : shared.cookies.set(cookieDetails(c))).catch(() => {});
  });
}

// Popups (OAuth, "open in new window") must share the account's isolated session.
app.on('web-contents-created', (_, wc) => {
  if (wc.getType() === 'webview') {
    chromeIdentity(wc.session);
    syncGoogleCookies(wc.session);
    wc.on('before-input-event', onShortcutKey);
    wc.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: { session: wc.session } },
    }));
  }
});

/* ---------- site name + favicon ---------- */

const attr = (tag, name) => tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1];
const decode = s => s.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
// shortcut: naive "last two labels" root domain, wrong for e.g. .co.uk; use a public-suffix list if that matters.
const rootOf = host => host.split('.').slice(-2).join('.');

// Download an icon and inline it, so it shows offline and never breaks later.
async function iconData(url) {
  try {
    const r = await net.fetch(url, { signal: AbortSignal.timeout(6000) });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !/image|icon|octet-stream/.test(type)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 50 || buf.length > 600000) return null;
    return `data:${type.startsWith('image') ? type : 'image/x-icon'};base64,${buf.toString('base64')}`;
  } catch { return null; }
}

ipcMain.handle('meta', async (_, url) => {
  const u = new URL(url);
  const root = rootOf(u.hostname);
  const base = root.split('.')[0];
  const out = { name: base[0].toUpperCase() + base.slice(1), icon: null };
  const candidates = [];
  try {
    const res = await net.fetch(url, { signal: AbortSignal.timeout(8000) });
    const html = (await res.text()).slice(0, 400000);
    const metas = html.match(/<meta[^>]+>/gi) || [];
    const meta = key => metas.map(m => (attr(m, 'property') === key || attr(m, 'name') === key) ? attr(m, 'content') : null).find(Boolean);
    const title = decode(html.match(/<title[^>]*>([^<]*)/i)?.[1] || '');
    // "Etsy - Shop for gifts" → prefer the title segment that contains the domain name.
    const parts = title.split(/\s+[-|–—·:]\s+/).filter(Boolean);
    const name = meta('og:site_name') || meta('application-name') || parts.find(p => p.toLowerCase().includes(base.toLowerCase())) || parts[0];
    // Bot-block pages often title themselves "etsy.com"; the capitalised domain reads better.
    if (name && !/^[\w-]+(\.[\w-]+)+$/.test(decode(name))) out.name = decode(name).slice(0, 40);
    const links = (html.match(/<link[^>]+>/gi) || []).filter(l => /icon/i.test(attr(l, 'rel') || '') && attr(l, 'href'));
    const rank = l => /apple-touch-icon/i.test(attr(l, 'rel')) ? 0 : /\.svg/i.test(attr(l, 'href')) ? 1 : /\.png/i.test(attr(l, 'href')) ? 2 : 3;
    links.sort((a, b) => rank(a) - rank(b));
    for (const l of links) candidates.push(new URL(decode(attr(l, 'href')), res.url).href);
    candidates.push(new URL('/favicon.ico', res.url).href);
  } catch {}
  candidates.push(
    `${u.origin}/favicon.ico`,
    `https://${root}/favicon.ico`,
    `https://www.${root}/favicon.ico`,
    `https://www.${root}/apple-touch-icon.png`,
    `https://icons.duckduckgo.com/ip3/${root}.ico`,
  );
  for (const c of [...new Set(candidates)]) if ((out.icon = await iconData(c))) break;
  return out;
});

ipcMain.handle('icon', (_, url) => iconData(url));

/* ---------- saved passwords (encrypted with the macOS Keychain via safeStorage) ---------- */

const credFile = () => path.join(app.getPath('userData'), 'credentials.json');
const readCreds = () => { try { return JSON.parse(fs.readFileSync(credFile(), 'utf8')); } catch { return []; } };
const writeCreds = list => fs.writeFileSync(credFile(), JSON.stringify(list), { mode: 0o600 });
const enc = s => safeStorage.encryptString(s).toString('base64');
const dec = s => safeStorage.decryptString(Buffer.from(s, 'base64'));

ipcMain.handle('creds:list', () => readCreds().map(({ id, group, username, updated }) => ({ id, group, username, updated })));
ipcMain.handle('creds:reveal', (_, id) => {
  const c = readCreds().find(c => c.id === id);
  return c && { username: c.username, password: dec(c.password) };
});
// 'same' = already saved, 'update' = same username with a new password, 'new' = not saved yet.
ipcMain.handle('creds:check', (_, { group, username, password }) => {
  const c = readCreds().find(c => c.group === group && c.username === username);
  return !c ? { status: 'new' } : dec(c.password) === password ? { status: 'same', id: c.id } : { status: 'update', id: c.id };
});
ipcMain.handle('creds:save', (_, { group, username, password }) => {
  const list = readCreds();
  let c = list.find(c => c.group === group && c.username === username);
  if (!c) list.push(c = { id: crypto.randomUUID(), group, username });
  c.password = enc(password);
  c.updated = Date.now();
  writeCreds(list);
  return c.id;
});
// Edit a saved login in place; 'dup' if another saved login on the site already has that username.
ipcMain.handle('creds:update', (_, { id, username, password }) => {
  const list = readCreds(), c = list.find(c => c.id === id);
  if (!c || !password) return false;
  if (list.some(o => o.id !== id && o.group === c.group && o.username === username)) return 'dup';
  Object.assign(c, { username, password: enc(password), updated: Date.now() });
  writeCreds(list);
  return true;
});
ipcMain.handle('creds:delete', (_, id) => writeCreds(readCreds().filter(c => c.id !== id)));

// Google accounts signed into the shared Google jar (the same list Google's account picker shows).
ipcMain.handle('google:accounts', () => new Promise(resolve => {
  const req = net.request({ method: 'POST', url: 'https://accounts.google.com/ListAccounts?gpsia=1&source=ChromiumBrowser&json=standard', session: sharedJar(), useSessionCookies: true });
  let body = '';
  req.on('response', res => {
    res.on('data', c => { body += c; });
    res.on('end', () => {
      try { resolve((JSON.parse(body)[1] || []).map(a => ({ name: a[2], email: a[3], photo: a[4] })).filter(a => a.email)); }
      catch { resolve([]); }
    });
  });
  req.on('error', () => resolve([]));
  setTimeout(() => { req.abort(); resolve([]); }, 8000);
  req.end();
}));

/* ---------- misc ---------- */

// "Open in browser": only web addresses, never file:// or app links handed over by a page.
ipcMain.handle('open-external', (_, url) => { if (/^https?:\/\//i.test(url)) return shell.openExternal(url); });

ipcMain.handle('clear', (_, id) => session.fromPartition('persist:' + id).clearStorageData());
ipcMain.handle('paths', () => ({ webviewPreload: pathToFileURL(path.join(__dirname, 'webview-preload.js')).href }));
ipcMain.on('theme', (_, mode) => { nativeTheme.themeSource = mode; });

// Native right-click menu; resolves with the chosen item's id (or null).
ipcMain.handle('menu', (e, items) => new Promise(resolve => {
  const menu = Menu.buildFromTemplate(items.map(it => it === '-' ? { type: 'separator' } : { label: it.label, click: () => resolve(it.id) }));
  menu.popup({ window: BrowserWindow.fromWebContents(e.sender), callback: () => setTimeout(() => resolve(null), 50) });
}));

/* ---------- browser shortcuts ---------- */

// The menu shows the shortcuts; before-input-event catches the keys first in the app window and every website,
// so a site can't swallow ⌘W/⌘T/⌘L (and preventDefault there stops the menu from firing them twice).
let mainWin;
const shortcuts = []; // [accelerator, command]
const CODES = { '[': 'BracketLeft', ']': 'BracketRight', '=': 'Equal', Plus: 'Equal', '-': 'Minus', Tab: 'Tab' };
function shortcutFor(i) {
  if (i.type !== 'keyDown') return null;
  for (const [acc, name] of shortcuts) {
    const mods = acc.split('+'), key = mods.pop();
    const code = CODES[key] || (/^\d$/.test(key) ? 'Digit' + key : 'Key' + key);
    const wantMeta = isMac && mods.includes('CmdOrCtrl'); // CmdOrCtrl = ⌘ on Mac, Ctrl elsewhere
    const wantCtrl = mods.includes('Ctrl') || (!isMac && mods.includes('CmdOrCtrl'));
    if (i.code === code && i.meta === wantMeta && i.control === wantCtrl
      && i.shift === (mods.includes('Shift') || key === 'Plus') && i.alt === mods.includes('Alt')) return name;
  }
  return null;
}
function onShortcutKey(e, input) {
  const name = shortcutFor(input);
  if (!name || !mainWin || mainWin.isDestroyed()) return;
  e.preventDefault();
  mainWin.webContents.send('cmd', name);
}

function buildMenu(win) {
  mainWin = win;
  win.webContents.on('before-input-event', onShortcutKey);
  // Hidden duplicates are alternate keys (macOS still honours their accelerators).
  // Popups (OAuth windows) just close on ⌘W; every other command goes to the main window.
  const cmd = (label, accelerator, name, visible = true) => (shortcuts.push([accelerator, name]), { label, accelerator, visible, click: (_, w) =>
    w && w !== win ? (name === 'close' && w.close()) : win.webContents.send('cmd', name) });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ label: 'Loop', submenu: [
      { role: 'about', label: 'About Loop' },
      { label: 'Check for Updates…', click: () => checkForUpdates(true) }, { type: 'separator' },
      { role: 'hide', label: 'Hide Loop' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' },
      { role: 'quit', label: 'Quit Loop' },
    ] }] : []),
    { label: 'File', submenu: [
      cmd('New Tab', 'CmdOrCtrl+T', 'newtab'),
      cmd('New Tab', 'CmdOrCtrl+N', 'newtab', false),
      cmd('Open Location…', 'CmdOrCtrl+L', 'location'),
      cmd('Search Sites…', 'CmdOrCtrl+K', 'search'),
      { type: 'separator' },
      cmd('Close Tab', 'CmdOrCtrl+W', 'close'),
      ...(isMac ? [] : [{ type: 'separator' }, { label: 'Check for Updates…', click: () => checkForUpdates(true) }, { role: 'quit', label: 'Exit' }]),
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      cmd('Find…', 'CmdOrCtrl+F', 'find'),
      { type: 'separator' },
      cmd('Reload', 'CmdOrCtrl+R', 'reload'),
      cmd('Hard Reload', 'Shift+CmdOrCtrl+R', 'hardreload'),
      { type: 'separator' },
      cmd('Zoom In', 'CmdOrCtrl+=', 'zoomin'),
      cmd('Zoom In', 'CmdOrCtrl+Plus', 'zoomin', false),
      cmd('Zoom Out', 'CmdOrCtrl+-', 'zoomout'),
      cmd('Actual Size', 'CmdOrCtrl+0', 'zoomreset'),
      { type: 'separator' },
      cmd('Developer Tools', 'Alt+CmdOrCtrl+I', 'devtools'),
      { role: 'togglefullscreen' },
    ] },
    { label: 'History', submenu: [
      cmd('Back', 'CmdOrCtrl+[', 'back'),
      cmd('Forward', 'CmdOrCtrl+]', 'fwd'),
      cmd('Home', 'Shift+CmdOrCtrl+H', 'home'),
    ] },
    { label: 'Window', submenu: [
      { role: 'minimize' },
      { type: 'separator' },
      cmd('Next Tab', 'Ctrl+Tab', 'next'),
      cmd('Previous Tab', 'Ctrl+Shift+Tab', 'prev'),
      cmd('Next Tab', 'Shift+CmdOrCtrl+]', 'next', false),
      cmd('Previous Tab', 'Shift+CmdOrCtrl+[', 'prev', false),
      { type: 'separator' },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => cmd(n === 9 ? 'Last Tab' : `Tab ${n}`, `CmdOrCtrl+${n}`, 'tab' + n)),
    ] },
  ]));
}

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 760,
    minHeight: 480,
    // Mac: traffic lights inset into the sidebar. Windows: normal frame, menu bar hidden (Alt shows it).
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } } : { autoHideMenuBar: true }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1c' : '#f2f2f0',
    icon: path.join(__dirname, 'build/icon.png'),
    webPreferences: { webviewTag: true, preload: path.join(__dirname, 'preload.js') },
  });
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, 'build/icon.png'));
  buildMenu(win);
  win.loadFile('index.html');
  setupUpdates(win);
});

/* ---------- auto-update (GitHub Releases) ---------- */

// Checks at launch and every 4 hours, downloads in the background, installs on quit or when you choose Restart.
// Mac needs a Developer-ID-signed build for this (Squirrel.Mac refuses unsigned apps); Windows works unsigned.
let updateWin;
function setupUpdates(win) {
  updateWin = win;
  if (!app.isPackaged) return;
  autoUpdater.on('update-downloaded', async info => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
      message: `Loop ${info.version} is ready`, detail: 'Restart to finish updating. Your tabs and passwords stay as they are.',
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on('error', err => console.warn('update check failed:', err?.message)); // offline, unsigned Mac, no release yet
  checkForUpdates(false);
  setInterval(() => checkForUpdates(false), 4 * 60 * 60 * 1000);
}
async function checkForUpdates(manual) {
  if (!app.isPackaged) return manual && dialog.showMessageBox(updateWin, { message: 'Updates only work in the installed app.' });
  try {
    const r = await autoUpdater.checkForUpdates();
    if (manual && !r?.isUpdateAvailable) dialog.showMessageBox(updateWin, { message: 'Loop is up to date', detail: `Version ${app.getVersion()}` });
  } catch (err) {
    if (manual) dialog.showMessageBox(updateWin, { type: 'warning', message: 'Couldn’t check for updates', detail: err?.message || String(err) });
  }
}

app.on('window-all-closed', () => app.quit());
