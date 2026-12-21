const { app, BrowserWindow, ipcMain, net, session, nativeTheme, safeStorage, Menu, shell, dialog } = require('electron');
const isMac = process.platform === 'darwin';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

// Only the app's own page may call the main process (not websites, popups or a navigated-away frame).
const trusted = e => e.sender === mainWin?.webContents && e.senderFrame && !e.senderFrame.parent && e.senderFrame.url.startsWith('file:');
const guard = fn => (e, ...a) => { if (!trusted(e)) throw new Error('blocked IPC from ' + e.senderFrame?.url); return fn(e, ...a); };
const handle = (ch, fn) => ipcMain.handle(ch, guard(fn));

// The app is called Loop, but it keeps its original internal name: that name picks the data folder
// (~/Library/Application Support/Accounts: logins, sessions) and the Keychain key ("Accounts Safe Storage")
// that saved passwords are encrypted with. Renaming it would lose every login and make passwords unreadable.
app.setName('Accounts');
// Dev build (npm start) gets its own data folder so it can run next to the installed app (two apps can't share
// one profile: the second sees it locked and starts empty). First dev run starts from a copy of your real data.
if (!app.isPackaged) {
  const real = app.getPath('userData'), dev = real + '-dev';
  const skip = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GPUPersistentCache', 'CacheStorage', 'ScriptCache', 'DevToolsActivePort', 'SingletonLock']);
  if (!fs.existsSync(dev) && fs.existsSync(real)) {
    try { fs.cpSync(real, dev, { recursive: true, filter: src => !skip.has(path.basename(src)) }); }
    catch (err) { console.warn('dev data copy incomplete:', err.message); }
  }
  app.setPath('userData', dev);
}
app.setAboutPanelOptions({ applicationName: 'Loop' });

// Present as Google Chrome of the same engine version, like a normal browser: no Electron/app tokens in the
// user agent, and "Google Chrome" in the brand hints (Electron only reports "Chromium"). Sites such as Google
// sign-in reject browsers whose identity is inconsistent.
const CHROME_FULL = process.versions.chrome, CHROME_MAJOR = CHROME_FULL.split('.')[0];
app.userAgentFallback = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
const BRANDS = `"Google Chrome";v="${CHROME_MAJOR}", "Chromium";v="${CHROME_MAJOR}", "Not=A?Brand";v="24"`;
const FULL_BRANDS = `"Google Chrome";v="${CHROME_FULL}", "Chromium";v="${CHROME_FULL}", "Not=A?Brand";v="24.0.0.0"`;
// Google sign-in refuses embedded Chromium ("This browser or app may not be secure") but accepts Firefox, so on
// accounts.google.com only we present as Firefox: no Chrome client hints, Firefox user agent (page side: webview-preload.js).
// Keep 140 (Firefox ESR): tested 2026-11-27, Google accepted ESR 140 3/3 but rejected current Firefox 157 3/3.
const FF = 140;
const FIREFOX_UA = process.platform === 'win32'
  ? `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${FF}.0) Gecko/20100101 Firefox/${FF}.0`
  : `Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:${FF}.0) Gecko/20100101 Firefox/${FF}.0`;
const isGoogleSignin = url => { try { return new URL(url).hostname === 'accounts.google.com'; } catch { return false; } };
const branded = new WeakSet();
function chromeIdentity(ses) {
  if (branded.has(ses) || ses === session.defaultSession) return;
  branded.add(ses);
  ses.setUserAgent(app.userAgentFallback);
  // Request-side brand hints; the page-side navigator.userAgentData is matched in webview-preload.js.
  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    const h = d.requestHeaders;
    if (isGoogleSignin(d.url)) {
      for (const k in h) if (/^sec-ch-ua/i.test(k)) delete h[k];
      h['User-Agent'] = FIREFOX_UA;
      return cb({ requestHeaders: h });
    }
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

// Open requested windows as tabs in the same isolated login session.
function popupsShareSession(wc) {
  wc.setWindowOpenHandler(({ url, disposition, referrer, postBody }) => {
    if (/^(https?:|about:blank$)/i.test(url)) mainWin?.webContents.send('new-tab', {
      sourceId: wc.id, url, background: disposition === 'background-tab',
      referrer, postData: postBody?.data,
    });
    return { action: 'deny' };
  });
}
app.on('web-contents-created', (_, wc) => {
  if (wc.getType() === 'webview') {
    chromeIdentity(wc.session);
    syncGoogleCookies(wc.session);
    askPermissions(wc.session);
    wc.on('before-input-event', onShortcutKey);
    popupsShareSession(wc);
  }
});

/* ---------- download history and live transfers ---------- */
const downloadFile = () => path.join(app.getPath('userData'), 'downloads.json');
let downloads;
const transfers = new Map(), downloadSessions = new WeakSet();
function downloadList() {
  if (!downloads) {
    try { downloads = JSON.parse(fs.readFileSync(downloadFile(), 'utf8')); } catch { downloads = []; }
    if (!Array.isArray(downloads)) downloads = [];
    for (const d of downloads) if (['progressing', 'paused'].includes(d.state)) d.state = 'interrupted';
  }
  return downloads;
}
function sendDownloads(persist = false) {
  if (persist) {
    try {
      fs.writeFileSync(downloadFile() + '.tmp', JSON.stringify(downloadList()));
      fs.renameSync(downloadFile() + '.tmp', downloadFile());
    } catch (err) { console.warn('Could not save download history:', err.message); }
  }
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('downloads', downloadList());
}
function trackDownloads(ses) {
  if (downloadSessions.has(ses)) return;
  downloadSessions.add(ses);
  ses.on('will-download', (_, item) => {
    const d = { id: crypto.randomUUID(), name: item.getFilename(), url: item.getURL(),
      path: '', received: 0, total: item.getTotalBytes(), state: 'progressing', started: Date.now() };
    downloadList().unshift(d);
    transfers.set(d.id, item);
    sendDownloads(true);
    let lastSent = 0;
    const sync = () => Object.assign(d, { path: item.getSavePath(), received: item.getReceivedBytes(), total: item.getTotalBytes() });
    item.on('updated', (_, state) => {
      sync(); d.state = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      if (Date.now() - lastSent > 150 || d.state !== 'progressing') { lastSent = Date.now(); sendDownloads(); }
    });
    item.once('done', (_, state) => {
      sync(); d.state = state; d.finished = Date.now(); transfers.delete(d.id); sendDownloads(true);
    });
  });
}
app.on('session-created', trackDownloads);
handle('downloads:list', () => downloadList());
handle('downloads:action', async (_, id, action) => {
  const d = downloadList().find(d => d.id === id), item = transfers.get(id);
  if (action === 'clear') { downloads = downloadList().filter(d => transfers.has(d.id)); sendDownloads(true); return; }
  if (!d) return;
  if (action === 'pause' && item && d.state === 'progressing') { item.pause(); d.state = 'paused'; }
  if (action === 'resume' && item && item.canResume()) { item.resume(); d.state = 'progressing'; }
  if (action === 'cancel' && item) item.cancel();
  if (action === 'open' && d.state === 'completed') {
    if (!fs.existsSync(d.path)) return 'This file was moved or deleted.';
    return shell.openPath(d.path);
  }
  if (action === 'folder' && d.path) shell.showItemInFolder(d.path);
  if (action === 'remove' && !item) downloads = downloadList().filter(x => x.id !== id);
  sendDownloads(true);
});

/* ---------- site permissions (camera, mic, location…) ---------- */

// Electron grants every permission silently by default; ask once per site per run instead, like a browser.
const SILENT = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'notifications']);
const asked = new WeakSet();
function askPermissions(ses) {
  if (asked.has(ses)) return;
  asked.add(ses);
  const answers = new Map(); // origin + permission → allowed, for this run only
  ses.setPermissionRequestHandler(async (wc, permission, cb, details) => {
    if (SILENT.has(permission)) return cb(true);
    let origin; try { origin = new URL(details.requestingUrl || wc.getURL()).origin; } catch { return cb(false); }
    const what = permission === 'media' ? (details.mediaTypes || []).map(t => t === 'video' ? 'camera' : 'microphone').join(' and ') || 'camera or microphone'
      : permission === 'geolocation' ? 'your location' : permission === 'openExternal' ? `open ${details.externalURL?.split(':')[0] || 'another'} app` : permission;
    const key = `${origin} ${permission} ${what}`;
    if (!answers.has(key)) {
      const { response } = await dialog.showMessageBox(mainWin, { type: 'question', buttons: ['Allow', 'Block'], defaultId: 0, cancelId: 1, message: `${origin} wants to use ${what}.` });
      answers.set(key, response === 0);
    }
    cb(answers.get(key));
  });
}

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

handle('meta', async (_, url) => {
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

handle('icon', (_, url) => iconData(url));

/* ---------- saved passwords (encrypted with the macOS Keychain via safeStorage) ---------- */

const credFile = () => path.join(app.getPath('userData'), 'credentials.json');
const readCreds = () => { try { return JSON.parse(fs.readFileSync(credFile(), 'utf8')); } catch { return []; } };
const writeCreds = list => fs.writeFileSync(credFile(), JSON.stringify(list), { mode: 0o600 });
const enc = s => safeStorage.encryptString(s).toString('base64');
const dec = s => safeStorage.decryptString(Buffer.from(s, 'base64'));

handle('creds:list', () => readCreds().map(({ id, group, username, updated }) => ({ id, group, username, updated })));
handle('creds:reveal', (_, id) => {
  const c = readCreds().find(c => c.id === id);
  return c && { username: c.username, password: dec(c.password) };
});
// 'same' = already saved, 'update' = same username with a new password, 'new' = not saved yet.
handle('creds:check', (_, { group, username, password }) => {
  const c = readCreds().find(c => c.group === group && c.username === username);
  return !c ? { status: 'new' } : dec(c.password) === password ? { status: 'same', id: c.id } : { status: 'update', id: c.id };
});
handle('creds:save', (_, { group, username, password }) => {
  const list = readCreds();
  let c = list.find(c => c.group === group && c.username === username);
  if (!c) list.push(c = { id: crypto.randomUUID(), group, username });
  c.password = enc(password);
  c.updated = Date.now();
  writeCreds(list);
  return c.id;
});
// Edit a saved login in place; 'dup' if another saved login on the site already has that username.
handle('creds:update', (_, { id, username, password }) => {
  const list = readCreds(), c = list.find(c => c.id === id);
  if (!c || !password) return false;
  if (list.some(o => o.id !== id && o.group === c.group && o.username === username)) return 'dup';
  Object.assign(c, { username, password: enc(password), updated: Date.now() });
  writeCreds(list);
  return true;
});
handle('creds:delete', (_, id) => writeCreds(readCreds().filter(c => c.id !== id)));

// Google accounts signed into the shared Google jar (the same list Google's account picker shows).
handle('google:accounts', () => new Promise(resolve => {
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
// Google search suggestions for the address bar (the API sends no CORS headers, so the page can't call it).
handle('suggest', async (_, q) => {
  try {
    const r = await net.fetch(`https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(3000) });
    return (await r.json())[1].slice(0, 6);
  } catch { return []; }
});
handle('focus-host', e => e.sender.focus());
handle('open-external', (_, url) => { if (/^https?:\/\//i.test(url)) return shell.openExternal(url); });

handle('clear', (_, id) => session.fromPartition('persist:' + id).clearStorageData());
handle('paths', () => ({ webviewPreload: pathToFileURL(path.join(__dirname, 'webview-preload.js')).href, userData: app.getPath('userData') }));
handle('data:open', () => shell.openPath(app.getPath('userData')));
ipcMain.on('theme', guard((_, mode) => { nativeTheme.themeSource = mode; }));

// Native right-click menu; resolves with the chosen item's id (or null).
handle('menu', (e, items) => new Promise(resolve => {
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
      cmd('Toggle Sidebar', 'CmdOrCtrl+S', 'sidebar'),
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
  trackDownloads(session.defaultSession);
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 760,
    minHeight: 480,
    // Mac: traffic lights inset into the sidebar. Windows: normal frame, menu bar hidden (Alt shows it).
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } } : { autoHideMenuBar: true }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1c' : '#f2f2f0',
    icon: path.join(__dirname, 'build/icon.png'),
    webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true, preload: path.join(__dirname, 'preload.js') },
  });
  // The app page never navigates or opens windows itself; a dropped link or stray window.open must not replace it.
  win.webContents.on('will-navigate', e => e.preventDefault());
  popupsShareSession(win.webContents);
  // Every website tab gets only our preload, Node off and the sandbox on, whatever the page's DOM asked for.
  const WV_PRELOAD = path.join(__dirname, 'webview-preload.js');
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    if (prefs.preload && path.resolve(prefs.preload.replace(/^file:\/\//, '')) !== WV_PRELOAD) delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false });
    if (!/^(https?:|about:blank)/i.test(params.src || '')) e.preventDefault();
  });
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, 'build/icon.png'));
  buildMenu(win);
  win.loadFile('index.html');
  setupUpdates();
});

/* ---------- updates (GitHub Releases) ---------- */

// The Updates page reads every release from GitHub (version, date, notes) and installs the newest one on click.
// Windows: electron-updater (NSIS). Mac: the app is unsigned, so Squirrel.Mac refuses it; instead we download the
// release zip and swap Loop.app in place. Either way only the app is replaced: logins, passwords and tabs live in
// the user-data folder, which updates never touch.
// The repo is private: the GitHub API is called with the read-only token pasted on the Updates page.
const REPO = 'khawardev/loop';
const API = `https://api.github.com/repos/${REPO}`;
const tokenFile = () => path.join(app.getPath('userData'), 'update-token.json');
const ghToken = () => { try { return JSON.parse(fs.readFileSync(tokenFile(), 'utf8')).token || ''; } catch { return ''; } };
const ghHeaders = (accept = 'application/vnd.github+json') => ({ Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', ...(ghToken() ? { Authorization: `Bearer ${ghToken()}` } : {}) });
const verCmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
const upd = { state: 'idle', current: app.getVersion(), latest: null, releases: [], progress: 0, error: '', justUpdated: null, packaged: app.isPackaged };
const sendUpd = () => mainWin && !mainWin.isDestroyed() && mainWin.webContents.send('update', upd);
const setUpd = patch => { Object.assign(upd, patch); sendUpd(); };

// "Updated to x" shows once after the version goes up.
function noteVersion() {
  const f = path.join(app.getPath('userData'), 'last-version.json');
  let last = null; try { last = JSON.parse(fs.readFileSync(f, 'utf8')).version; } catch {}
  if (last && verCmp(upd.current, last) > 0) upd.justUpdated = upd.current;
  if (last !== upd.current) fs.writeFileSync(f, JSON.stringify({ version: upd.current }));
}

async function checkUpdates() {
  if (['checking', 'downloading', 'installing'].includes(upd.state)) return;
  setUpd({ state: 'checking', error: '' });
  try {
    const r = await net.fetch(`${API}/releases?per_page=30`, { cache: 'no-store', headers: ghHeaders() });
    if ([401, 403, 404].includes(r.status)) return setUpd({ state: 'token', error: ghToken() ? 'That token doesn’t work (expired or wrong). Paste a new one.' : '' });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const releases = (await r.json()).filter(x => !x.draft).map(x => ({
      version: x.tag_name.replace(/^v/, ''), date: x.published_at,
      notes: (x.body || '').split('\n').map(l => l.trim()).filter(l => l && !/^co-authored-by:/i.test(l)).join('\n'),
      assets: x.assets.map(a => ({ id: a.id, name: a.name })),
    })).filter(x => /^\d+\.\d+\.\d+$/.test(x.version)).sort((a, b) => verCmp(b.version, a.version));
    const latest = releases[0] || null;
    setUpd({ releases, latest, state: app.isPackaged && latest && verCmp(latest.version, upd.current) > 0 ? 'available' : 'uptodate' });
  } catch (err) {
    setUpd({ state: 'error', error: 'Couldn’t reach GitHub. Check your internet and try again.' });
    console.warn('update check failed:', err?.message);
  }
}

async function installUpdate() {
  if (upd.state !== 'available') return;
  setUpd({ state: 'downloading', progress: 0, error: '' });
  try { isMac ? await installMac(upd.latest) : await installWin(); }
  catch (err) { setUpd({ state: 'available', error: 'The update didn’t finish: ' + (err?.message || err) + '. Nothing was changed.' }); }
}

async function installWin() {
  const { autoUpdater } = require('electron-updater'); // Windows only; loaded on demand to keep startup lean
  autoUpdater.removeAllListeners('error');
  autoUpdater.on('error', err => console.warn('updater:', err?.message));
  autoUpdater.autoDownload = false;
  if (ghToken()) autoUpdater.setFeedURL({ provider: 'github', owner: 'khawardev', repo: 'loop', private: true, token: ghToken() });
  autoUpdater.removeAllListeners('download-progress');
  autoUpdater.on('download-progress', p => setUpd({ progress: Math.round(p.percent) }));
  await autoUpdater.checkForUpdates();
  await autoUpdater.downloadUpdate();
  setUpd({ state: 'installing' });
  autoUpdater.quitAndInstall(true, true); // silent install, then reopen Loop
}

// Release asset → short-lived signed download URL. Redirect handled by hand so the token never goes to the storage host.
async function assetUrl(version, name) {
  const asset = upd.releases.find(r => r.version === version)?.assets.find(a => a.name === name);
  if (!asset) throw new Error(`${name} is missing from the release`);
  const r = await fetch(`${API}/releases/assets/${asset.id}`, { headers: ghHeaders('application/octet-stream'), redirect: 'manual' });
  const loc = r.headers.get('location');
  if (!loc) throw new Error(`GitHub answered ${r.status}`);
  return loc;
}

// Wi-Fi blips / sleep drop the ~200 MB download (net::ERR_NETWORK_CHANGED etc.): resume from where it stopped.
async function downloadTo(getUrl, file) {
  const out = fs.createWriteStream(file);
  let got = 0, total = 0;
  for (let tries = 1; ; tries++) {
    try {
      const r = await net.fetch(await getUrl(), got ? { headers: { Range: `bytes=${got}-` } } : {});
      if (!r.ok) throw new Error(`download failed (${r.status})`);
      if (got && r.status !== 206) throw new Error('download couldn’t resume');
      if (!got) total = +r.headers.get('content-length') || 0;
      for await (const chunk of r.body) {
        got += chunk.length;
        if (!out.write(chunk)) await new Promise(res => out.once('drain', res));
        if (total) upd.progress !== Math.round(got / total * 100) && setUpd({ progress: Math.round(got / total * 100) });
      }
      break;
    } catch (err) {
      if (tries >= 5) { out.destroy(); throw err; }
      await new Promise(res => setTimeout(res, 2000 * tries));
    }
  }
  await new Promise((res, rej) => out.end(err => err ? rej(err) : res()));
}

async function installMac(rel) {
  const appPath = path.resolve(process.execPath, '../../..'); // …/Loop.app
  const dir = path.dirname(appPath);
  let writable = !appPath.startsWith('/Volumes/') && !appPath.includes('AppTranslocation');
  try { fs.accessSync(dir, fs.constants.W_OK); } catch { writable = false; }
  if (!writable) {
    // Running from the DMG or a read-only folder: hand over the new DMG to drag into Applications.
    const dmg = path.join(app.getPath('downloads'), `Loop-${rel.version}-universal.dmg`);
    await downloadTo(() => assetUrl(rel.version, `Loop-${rel.version}-universal.dmg`), dmg);
    shell.openPath(dmg);
    return setUpd({ state: 'available', error: 'Loop isn’t in your Applications folder, so it can’t replace itself. The new version is in Downloads — drag Loop to Applications.' });
  }
  const tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'loop-update-'));
  const zip = path.join(tmp, 'Loop.zip');
  await downloadTo(() => assetUrl(rel.version, `Loop-${rel.version}-universal-mac.zip`), zip);
  const { execFileSync, spawn } = require('child_process');
  execFileSync('/usr/bin/ditto', ['-x', '-k', zip, tmp]);
  const fresh = path.join(tmp, 'Loop.app');
  if (!fs.existsSync(fresh)) throw new Error('the download had no Loop.app');
  setUpd({ state: 'installing' });
  // After Loop quits: keep the old app as a backup until the new one is in place, then reopen.
  const q = s => `'${s.replace(/'/g, `'\\''`)}'`;
  const script = `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done
if mv ${q(appPath)} ${q(appPath + '.old')}; then
  if mv ${q(fresh)} ${q(appPath)}; then rm -rf ${q(appPath + '.old')}; else mv ${q(appPath + '.old')} ${q(appPath)}; fi
fi
xattr -dr com.apple.quarantine ${q(appPath)} 2>/dev/null
open ${q(appPath)}; rm -rf ${q(tmp)}`;
  spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
  app.quit();
}

handle('update:get', () => upd);
handle('update:check', () => checkUpdates());
handle('update:install', () => installUpdate());
handle('update:token', (_, t) => {
  if (typeof t !== 'string' || !t.trim() || t.length > 300) return;
  fs.writeFileSync(tokenFile(), JSON.stringify({ token: t.trim() }), { mode: 0o600 });
  upd.state = 'idle';
  return checkUpdates();
});

function setupUpdates() {
  noteVersion();
  checkUpdates();
  setInterval(checkUpdates, 4 * 60 * 60 * 1000);
}
// Menu item: open the Updates page and check now.
function checkForUpdates() { mainWin?.webContents.send('cmd', 'updates'); checkUpdates(); }

app.on('window-all-closed', () => app.quit());
