const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
// Local dev servers (localhost:3000, 127.0.0.1:5173, myapp.local) run plain http, and the port tells them apart.
const isLocal = h => /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\]|10(\.\d+){3}|192\.168(\.\d+){2}|.+\.(local|localhost|test))$/i.test(h);
const hostOf = url => { const u = new URL(url); return (isLocal(u.hostname) ? u.host : u.hostname).replace(/^www\./, ''); };
const normUrl = raw => { raw = raw.trim(); if (/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) return raw; return (isLocal(raw.split(/[:/]/)[0]) ? 'http://' : 'https://') + raw; };
const isAddr = raw => /^[a-z]+:\/\//i.test(raw) || /^localhost(:\d+)?(\/|$)/i.test(raw) || /^[^\s/]+:\d+(\/|$)/.test(raw) || (/^[^\s]+\.[^\s]{2,}/.test(raw) && !/\s/.test(raw));
// Hugeicons (free set), inlined by scripts/build-icons.mjs.
const icon = (name, cls = '') => (ICONS[name] || '').replace('<svg', `<svg class="hi ${cls}"`);
const isDefaultLabel = l => /^Account \d+$/.test(l);
// Redraw only when the markup changed: replacing rows under the cursor drops :hover for a frame (flicker).
// "hello@crously.com" → hello + muted "@crously.com"; "localhost:3000" → localhost + muted ":3000".
const labelHtml = t => { const m = String(t ?? '').match(/^([^@:]+)([@:].+)$/); return m ? `${esc(m[1])}<span class="lbl2">${esc(m[2])}</span>` : esc(t); };
const setHTML = (el, h) => { if (el._h !== h) { el._h = h; el.innerHTML = h; } };
// Reusable components (styles: "reusable components" in <style>).
const btn = (label, act, variant = 'outline', ic = '') => `<button class="btn ${variant}" data-act="${act}">${ic ? icon(ic) : ''}${label}</button>`;
const chip = (text, variant = '') => `<span class="chip ${variant}">${esc(text)}</span>`;
const themeSeg = () => `<div class="seg">${[['system', 'monitor', 'Match system'], ['light', 'sun', 'Light'], ['dark', 'moon', 'Dark']]
  .map(([t, ic, title]) => `<button data-theme="${t}" class="${theme === t ? 'on' : ''}" title="${title}">${icon(ic)}</button>`).join('')}</div>`;
const GOOGLE_G = '<svg class="hi" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.6 12.2c0-.8-.1-1.5-.2-2.2H12v4.2h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2.1-1.9 3.3-4.7 3.3-8z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.8 14.2a6.6 6.6 0 0 1 0-4.4V7H2.1a11 11 0 0 0 0 10l3.7-2.8z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3 .6 4.2 1.6l3.1-3.1A11 11 0 0 0 2.1 7l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4z"/></svg>';

// Electron keeps this window's localStorage on disk, so it survives restarts.
let accs = load('accounts', []);   // [{id, url, group, label, credId}]
let groups = load('groups', {});   // {host: {name, icon, url, collapsed}}
let icons = load('icons', {});     // {host: dataUrl} – per-website favicons, so each login shows its own site
let gAccounts = [];                // Google accounts signed in (shared across logins), from main.js
let creds = [];                    // [{id, group, username}] – passwords stay in the main process
let theme = load('theme', 'system');
const views = {}, forms = {}, filled = {}, dismissed = {}, blocked = {}, newTabNavigation = {};
const nav = {}; // per open login: {url, loading, back, fwd}
let cur = null, page = 'home', query = '', prompt = null, wvPreload = '', dataDir = '';
let downloads = [];
let upd = { state: 'idle', releases: [] }, justUpdated = null; // from main.js; see "updates" there

// Older versions stored {id, name, url}.
for (const a of accs) if (!a.group) { a.group = hostOf(a.url); a.label = a.name; delete a.name; }
for (const a of accs) groups[a.group] ??= { name: a.group, url: a.url };
const save = () => { localStorage.setItem('accounts', JSON.stringify(accs)); localStorage.setItem('groups', JSON.stringify(groups)); localStorage.setItem('icons', JSON.stringify(icons)); };

const inGroup = k => accs.filter(a => a.group === k);
const credsFor = k => creds.filter(c => c.group === k);
const credOf = a => creds.find(c => c.id === a.credId);
const matches = (...xs) => !query || xs.some(x => String(x ?? '').toLowerCase().includes(query.toLowerCase()));
const visibleGroups = () => Object.keys(groups).filter(k => inGroup(k).length && (matches(groups[k].name, k) || inGroup(k).some(a => matches(a.label, credOf(a)?.username))));
const visibleAccs = k => matches(groups[k].name, k) ? inGroup(k) : inGroup(k).filter(a => matches(a.label, credOf(a)?.username));

function avatar(a, cls = '') {
  // Site favicon + a small coloured badge (number or initial) to tell logins apart.
  const text = credOf(a)?.username || a.label;
  let h = 0; for (const ch of a.id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const badge = isDefaultLabel(text) ? text.slice(8) : text[0].toUpperCase();
  return `<span class="acc-ico ${cls}">${accFav(a, cls ? 28 : 18)}<span class="badge" style="background:hsl(${h} 55% 48%)">${esc(badge)}</span></span>`;
}

function fav(k, size) {
  const g = groups[k];
  const st = `width:${size}px;height:${size}px;font-size:${Math.round(size * .55)}px`;
  const src = g?.icon || icons[k];
  if (!src) {
    // Not a sidebar site (e.g. a password saved by hand): fetch its favicon once.
    if (!g && k.includes('.') && !pendingIcons.has(k)) { pendingIcons.add(k); api.meta('https://' + k).then(m => { if (m.icon) { icons[k] = m.icon; save(); render(); } }); }
    return `<span class="fav letter" style="${st}">${esc((g?.name || k)[0].toUpperCase())}</span>`;
  }
  return `<img class="fav" style="${st}" src="${esc(src)}" alt="">`;
}

// A login's icon comes from the website it is actually on (it may have moved to another site),
// falling back to the group's icon while that site's favicon is fetched.
const safeHost = url => { try { return /^https?:/.test(url) ? hostOf(url) : ''; } catch { return ''; } };
const pendingIcons = new Set();
function accFav(a, size) {
  const host = safeHost(a.lastUrl || a.url);
  if (a.favicon && a.favicon.host === host) return `<img class="fav" style="width:${size}px;height:${size}px" src="${esc(a.favicon.d)}" alt="">`;
  if (!host || host === a.group) return fav(a.group, size);
  if (icons[host]) return `<img class="fav" style="width:${size}px;height:${size}px" src="${esc(icons[host])}" alt="">`;
  if (!pendingIcons.has(host)) {
    pendingIcons.add(host);
    api.meta('https://' + host).then(m => { if (m.icon) { icons[host] = m.icon; save(); render(); } });
  }
  return fav(a.group, size);
}

// Favicons are kept per login in localStorage, so shrink big touch-icons to 64px first.
function shrinkIcon(d) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      if (img.width <= 64 && img.height <= 64) return resolve(d);
      const c = document.createElement('canvas'); c.width = c.height = 64;
      c.getContext('2d').drawImage(img, 0, 0, 64, 64);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => resolve(d);
    img.src = d;
  });
}

async function fetchMeta(k) {
  const m = await api.meta(groups[k].url);
  if (!groups[k]) return;
  groups[k].name = isDomainName(groups[k].name, k) ? m.name : groups[k].name; // keep user renames
  if (m.icon) groups[k].icon = m.icon;
  groups[k].v = 3;
  save(); render();
}
const isDomainName = (name, k) => !name || name === k || name.includes('.');

function toast(msg) {
  const t = $('#toast');
  t.innerHTML = icon('check') + esc(msg);
  t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------- rendering ---------- */

// Bottom of the sidebar: Loop updates (dot when a new version is out) | theme switcher.
function renderFoot() {
  const dot = upd.state === 'available' || upd.state === 'downloading';
  setHTML($('#foot'), `<button class="pill ${!cur && page === 'updates' ? 'on' : ''}" data-act="updates" title="${dot ? `Loop ${esc(upd.latest?.version)} is available` : 'Updates & what’s new'}"><span class="logo"><img src="build/logo.svg" alt=""></span>Loop updates${dot ? '<span class="dot"></span>' : ''}</button><button class="navbtn foot-download ${!cur && page === 'downloads' ? 'on' : ''}" data-act="downloads" title="Downloads" aria-label="Downloads">${icon('download')}</button>${themeSeg()}`);
}

const activeDownload = d => ['progressing', 'paused'].includes(d.state);
const bytes = n => { if (!n) return '0 B'; const i = Math.min(3, Math.floor(Math.log(n) / Math.log(1024))); return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][i]}`; };
const downloadPercent = d => d.total > 0 ? Math.min(100, Math.round(d.received / d.total * 100)) : 0;
function renderDownloadIndicator() {
  const active = downloads.filter(activeDownload), running = active.filter(d => d.state === 'progressing');
  const el = $('#downloadIndicator');
  el.hidden = !active.length;
  if (!active.length) return;
  const total = active.reduce((n, d) => n + d.total, 0), received = active.reduce((n, d) => n + d.received, 0);
  const unknown = active.some(d => !d.total), percent = total ? Math.min(100, Math.round(received / total * 100)) : 0;
  el.title = `${active.length} download${active.length === 1 ? '' : 's'} · ${running.length ? unknown ? 'Downloading' : percent + '%' : 'Paused'} — View downloads`;
  el.setAttribute('aria-label', el.title);
  setHTML(el, `<svg class="download-ring ${unknown && running.length ? 'indeterminate' : ''}" viewBox="0 0 40 40" aria-hidden="true"><circle class="track" cx="20" cy="20" r="17"/><circle class="value" cx="20" cy="20" r="17" pathLength="100" stroke-dasharray="${unknown ? 25 : percent} 100"/></svg>${icon(running.length ? 'download' : 'pause')}`);
}
function renderDownloads() {
  const rows = downloads.map(d => {
    const active = activeDownload(d), percent = downloadPercent(d);
    const status = d.state === 'completed' ? 'Completed' : d.state === 'cancelled' ? 'Cancelled' : d.state === 'interrupted' ? 'Interrupted' : d.state === 'paused' ? 'Paused' : 'Downloading';
    const action = (a, title, ic) => `<button class="ibtn" data-act="dl-${a}" data-id="${esc(d.id)}" title="${title}" aria-label="${title}">${icon(ic)}</button>`;
    return `<div class="download-row">${icon('download')}<div class="download-detail"><div class="t">${esc(d.name)}</div><div class="s">${status} · ${bytes(d.received)}${d.total ? ' / ' + bytes(d.total) : ''}${active && d.total ? ' · ' + percent + '%' : ''}</div><div class="s download-source" title="${esc(d.url)}">${esc(safeHost(d.url))} · ${esc(new Date(d.started).toLocaleString())}</div>${active ? `<progress max="100" ${d.total ? `value="${percent}"` : ''} aria-label="Download progress for ${esc(d.name)}"></progress>` : ''}</div><div class="download-actions">${active ? action(d.state === 'paused' ? 'resume' : 'pause', d.state === 'paused' ? 'Resume download' : 'Pause download', d.state === 'paused' ? 'play' : 'pause') + action('cancel', 'Cancel download', 'x') : (d.state === 'completed' ? action('open', 'Open file', 'external') : '') + (d.path ? action('folder', 'Show in folder', 'folder') : '') + action('remove', 'Remove from history', 'x')}</div></div>`;
  }).join('');
  return `<div class="phead split"><div><h1>Downloads</h1><p class="desc">Files downloaded across all your tabs.</p></div>${downloads.some(d => !activeDownload(d)) ? btn('Clear finished', 'dl-clear') : ''}</div><div class="frame"><div class="fhead"><span class="ftitle">Your downloads</span>${chip(plural(downloads.length, 'file'))}</div><div class="fpanel flush">${rows || emptyBox('No downloads yet', 'Files you download from your sites will appear here.')}</div></div>`;
}
function onDownloads(list) {
  downloads = list; renderDownloadIndicator();
  if (!cur && page === 'downloads') $('#page').innerHTML = renderDownloads();
}

function renderNav() {
  let h = `
    <div class="item ${!cur && page === 'home' ? 'on' : ''}" data-act="home">${icon('home')}<span class="lbl">Home</span></div>
    <div class="item ${!cur && page === 'passwords' ? 'on' : ''}" data-act="passwords">${icon('asterisk')}<span class="lbl">Passwords</span><span class="count">${creds.length || ''}</span></div>
    ${Object.keys(groups).length ? '<div class="section">Sites</div>' : ''}`;
  for (const k of visibleGroups()) {
    const g = groups[k], open = !g.collapsed || query;
    h += `<div class="grp" draggable="true" data-act="toggle" data-k="${esc(k)}" data-menu="group">
      ${fav(k, 18)}
      <span class="lbl">${labelHtml(g.name)}</span><span class="count">${inGroup(k).length}</span>
      <button class="ibtn" data-act="addto" data-k="${esc(k)}" title="Add another login">${icon('plus')}</button></div>`;
    // Logins sit in a .kids wrapper that is always drawn, so expanding/collapsing can animate (see 'toggle').
    h += `<div class="kids ${open ? 'open' : ''}" data-kids="${esc(k)}"><div>`;
    for (const a of visibleAccs(k)) {
      h += `<div class="item acc ${a.id === cur ? 'on' : ''}" draggable="true" data-act="open" data-id="${a.id}" data-menu="acc" title="${esc(credOf(a)?.username || a.url)}">
        ${avatar(a)}<span class="lbl" data-label="${a.id}">${labelHtml(a.label)}</span>
        ${views[a.id] ? '<span class="live" title="Loaded"></span>' : ''}<button class="ibtn" data-act="close" data-id="${a.id}" title="Close tab (⌘W) · password stays saved">${icon('x')}</button>
      </div>`;
    }
    h += `</div></div>`;
  }
  if (query && !visibleGroups().length) h += `<div class="item muted cursor-default">No matches</div>`;
  if (!cur && page === 'new') h += `<div class="item on">${icon('globe')}<span class="lbl">New Tab</span></div>`;
  h += `<div class="item faint" data-act="add">${icon('plus')}<span class="lbl">New tab</span></div>`;
  setHTML($('#nav'), h);
}

// Back/forward/reload + address bar live in the sidebar, like Arc.
function renderBar() {
  const a = accs.find(a => a.id === cur), st = (a && nav[a.id]) || {}, url = a ? st.url || a.url : '';
  $('#backBtn').disabled = !st.back;
  $('#fwdBtn').disabled = !st.fwd;
  const r = $('#reloadBtn');
  r.disabled = !a && page === 'new'; // Loop's own pages refresh too
  r.dataset.act = st.loading ? 'stop' : 'reload';
  r.title = st.loading ? 'Stop loading' : 'Reload (⌘R)';
  r.innerHTML = icon(st.loading ? 'x' : 'reload');
  $('#ustate').innerHTML = !a ? icon('search') : st.loading ? '<span class="spinner"></span>' : (/^https:/.test(url) ? '<img src="build/logo.svg" width="18" height="18" alt="Loop">' : icon('warn'));
  $('#url').placeholder = a ? '' : 'Search or enter address';
  if (document.activeElement !== $('#url')) $('#url').value = a ? url : query; // never clobber typing
  $('#progress').classList.toggle('on', !!st.loading);
}

function renderCredBar() {
  const a = accs.find(a => a.id === cur);
  let h = '';
  if (a && blocked[a.id]) {
    const b = blocked[a.id], site = safeHost(b.site) || a.group;
    h = `<div class="fhead">${icon('warn')}<span class="ftitle">Google blocks sign-in here</span>
        <button class="navbtn" data-act="unblock" title="Close">${icon('x')}</button></div>
      <div class="fpanel"><div class="muted">Google doesn’t allow its sign-in inside apps like this. Open ${esc(siteName(site))} in your browser, or use email sign-in here.</div>
        <div class="acts">${btn('Save Google login', 'savegoogle')}
        ${btn('Open in browser', 'openblocked', 'primary', 'external')}</div></div>`;
  } else if (a && prompt?.accId === a.id) {
    const upd = prompt.status === 'update';
    h = `<div class="fhead">${icon('asterisk')}<span class="ftitle">${upd ? 'Update saved password?' : 'Save password?'}</span>
        <button class="navbtn" data-act="prompt-no" title="Not now">${icon('x')}</button></div>
      <div class="fpanel"><div class="lt"><div class="t">${esc(prompt.username || 'this login')}</div><div class="s">${esc(siteName(prompt.group))}</div></div>
        <div class="acts">${btn('Not now', 'prompt-no')}
        ${btn(upd ? 'Update' : 'Save', 'prompt-yes', 'primary')}</div></div>`;
  } else if (a && forms[a.id] && credsFor(credGroupFor(a)).length && !dismissed[a.id]) {
    const g = credGroupFor(a);
    h = `<div class="fhead">${icon('asterisk')}<span class="ftitle">Sign in to ${esc(siteName(g))}</span>
        <button class="navbtn" data-act="dismiss" title="Close">${icon('x')}</button></div>
      <div class="fpanel flush picks">${credsFor(g).map(c => `<button class="pick" data-act="fill" data-cred="${c.id}">
        <span class="disc">${esc((c.username || '?')[0].toUpperCase())}</span><span class="lbl">${esc(c.username || '(no username)')}</span><span class="muted">Fill</span></button>`).join('')}</div>`;
  }
  $('#credbar').innerHTML = h;
}

const emptyBox = (title, line, btn = '') => `<div class="empty"><b>${title}</b><p>${line}</p>${btn}</div>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function renderHome() {
  const keys = visibleGroups();
  const addBtn = btn('Add website', 'add', 'outline', 'plus');
  if (!Object.keys(groups).length) {
    return `<div><div class="phead"><h1>Your sites</h1></div><div class="wrap"><div class="frame"><div class="fhead"><span class="ftitle">Your sites</span></div><div class="fpanel">
      ${emptyBox('Add your first website', 'Every login gets its own private session — add the same site as many times as you like.', addBtn)}</div></div></div></div>`;
  }
  // Each site is a Frame: name + actions on the tray, logins in a flush panel, counts in the footer.
  const cards = keys.map(k => {
    const g = groups[k], n = inGroup(k).length, saved = inGroup(k).filter(credOf).length;
    const rows = visibleAccs(k).map(a => {
      const c = credOf(a);
      return `<button class="lrow" data-act="open" data-id="${a.id}" data-menu="acc">${avatar(a, 'lg')}
        <div class="lt"><div class="t">${esc(a.label)}</div>
        <div class="s">${c ? icon('asterisk') + esc(c.username) : 'No saved password'}</div></div>
        ${views[a.id] ? chip('Open', 'success') : ''}${icon('chevron', 'chevr')}</button>`;
    }).join('');
    return `<div class="frame">
      <div class="fhead" data-menu="group" data-k="${esc(k)}">${fav(k, 30)}
        <div class="lt"><div class="ftitle" data-rename-grp="${esc(k)}" title="Triple-click to rename">${esc(g.name)}</div><div class="host">${esc(k)}</div></div>
        <button class="ibtn" data-act="addto" data-k="${esc(k)}" title="Add another login">${icon('plus')}</button>
        <button class="ibtn" data-act="gmenu" data-k="${esc(k)}" title="More">${icon('more')}</button></div>
      <div class="fpanel flush">${rows}</div>
      <div class="ffoot"><span>${plural(n, 'login')}</span><span>${saved} saved</span></div></div>`;
  }).join('');
  return `<div class="phead split"><div><h1>Your sites</h1><p class="desc">${plural(Object.keys(groups).length, 'site')} · ${plural(accs.length, 'login')} · ${plural(creds.length, 'saved password')}</p></div></div>
    <div class="grid">${cards}${query ? '' : `<div class="frame"><div class="fhead"><span class="ftitle">New site</span></div><div class="fpanel">
      ${emptyBox('Add another website', 'Paste any address. Add the same site again for every extra login.', addBtn)}</div></div>`}</div>
    ${query && !keys.length ? '<p class="muted">No sites match your search.</p>' : ''}`;
}

function renderPasswords() {
  const list = creds.filter(c => matches(c.username, groups[c.group]?.name, c.group));
  const rows = list.map(c => `<div class="trow">
      <div class="site">${fav(c.group, 20)}<span>${esc(groups[c.group]?.name || c.group)}</span></div>
      <div class="uname">${esc(c.username || '—')}</div>
      <div class="pw" data-pw="${c.id}">••••••••••</div>
      <div class="acts">
        <button class="ibtn" data-act="reveal" data-cred="${c.id}" title="Show password">${icon('eye')}</button>
        <button class="ibtn" data-act="editcred" data-cred="${c.id}" title="Edit">${icon('edit')}</button>
        <button class="ibtn" data-act="copy" data-cred="${c.id}" title="Copy password">${icon('copy')}</button>
        <button class="ibtn" data-act="delcred" data-cred="${c.id}" title="Delete">${icon('trash')}</button>
      </div></div>`).join('');
  return `<div class="phead"><h1>Passwords</h1><p class="desc">Saved automatically when you sign in. Encrypted on this computer.</p></div>
    <div class="pwgrid"><div class="frame"><div class="fhead"><span class="ftitle">Saved passwords</span>${btn('Add password', 'addcred', 'outline', 'plus')}</div>
    ${creds.length ? `<div class="fpanel flush"><div class="trow head"><div>Site</div><div>Username</div><div>Password</div><div class="w-30"></div></div>${rows}</div>`
      : `<div class="fpanel">${emptyBox('No saved passwords yet', 'Sign in to any site and choose “Save password”.')}</div>`}
    <div class="ffoot"><span>Encrypted on this computer</span><span>${list.length} total</span></div></div>
    <div class="frame"><div class="fhead"><span class="ftitle">Google accounts</span></div>
    ${gAccounts.length ? `<div class="fpanel flush">${gAccounts.map(g => `<div class="lrow">
        ${g.photo ? `<img class="fav size-7 rounded-full p-0" src="${esc(g.photo)}" alt="">` : `<span class="fav letter" style="width:28px;height:28px;border-radius:50%;font-size:14px">${esc((g.name || g.email)[0].toUpperCase())}</span>`}
        <div class="lt"><div class="t">${esc(g.name || g.email)}</div><div class="s">${esc(g.email)}</div></div></div>`).join('')}</div>`
      : `<div class="fpanel">${emptyBox('No Google accounts signed in', 'Sign into Google in any login and it shows up here — and in every login’s Google account picker.')}</div>`}
    <div class="ffoot"><span>Shared by all logins</span><span>${gAccounts.length} total</span></div></div></div>
    <div class="frame" style="margin-top:12px"><div class="fhead"><span class="ftitle">Where your data is stored</span>${btn(api.platform === 'darwin' ? 'Show in Finder' : 'Show folder', 'data-open', 'outline', 'external')}</div>
    <div class="fpanel flush">${[
      ['Folder on this computer', esc(dataDir.replace(/^\/Users\/[^/]+/, '~'))],
      ['Passwords & usernames', `Saved in <b>credentials.json</b> in that folder, encrypted with a key kept in ${api.platform === 'darwin' ? 'your Mac’s Keychain (“Loop Safe Storage”)' : 'your Windows account'}. Never uploaded anywhere.`],
      ['Logins, accounts & tabs', 'Cookies, sessions and open tabs live in the same folder.'],
      ['Updates & reinstalling', 'Never touch this folder. Deleting Loop.app keeps everything — only deleting this folder removes it.'],
    ].map(([t, s]) => `<div class="lrow wrap"><div class="lt"><div class="t">${t}</div><div class="s">${s}</div></div></div>`).join('')}</div></div>`;
}

/* ---------- updates ---------- */

// Release notes are short Markdown written by scripts/release-notes.mjs: "### New" headings + "- item" bullets.
function notesHtml(md) {
  const inline = t => esc(t.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/__|`/g, '')).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\*\*/g, '');
  let h = '', list = false;
  for (const raw of md.split(/\r?\n/)) {
    const l = raw.trim(), li = l.match(/^[-*]\s+(.*)/);
    if (list && !li) { h += '</ul>'; list = false; }
    if (li) { if (!list) { h += '<ul>'; list = true; } h += `<li>${inline(li[1])}</li>`; }
    else if (/^#+\s/.test(l)) h += `<h3>${inline(l.replace(/^#+\s*/, ''))}</h3>`;
    else if (l) h += `<p>${inline(l)}</p>`;
  }
  return (list ? h + '</ul>' : h) || '<p>Small fixes and improvements.</p>';
}

function renderUpdates() {
  const { state, latest, current, packaged } = upd;
  const safe = `Your logins, passwords and tabs stay exactly as they are — they’re stored in ${esc(dataDir.replace(/^\/Users\/[^/]+/, '~'))}, which updates never touch.`;
  let t, sub, action = '', extra = '';
  if (!packaged) { t = 'Development build'; sub = 'Updates install in the downloaded app (DMG / EXE).'; }
  else if (state === 'available') { t = `Loop ${esc(latest.version)} is ready to install`; sub = `One click — Loop restarts by itself. ${safe}`; action = btn('Update now', 'upd-install', 'primary'); }
  else if (state === 'downloading') { t = `Downloading Loop ${esc(latest.version)}… ${upd.progress || 0}%`; sub = safe; extra = `<div class="bar"><div style="width:${upd.progress || 0}%"></div></div>`; }
  else if (state === 'installing') { t = 'Installing…'; sub = 'Loop will close and reopen in a moment.'; }
  else if (state === 'checking') { t = 'Checking for updates…'; sub = `You have version ${esc(current)}.`; }
  else if (state === 'token') { t = 'Add your updates token'; sub = 'Loop’s releases are private: paste the read-only GitHub token to get updates.'; action = btn('Save', 'upd-token', 'primary'); extra = '<label class="field"><div><input id="updToken" type="password" placeholder="github_pat_…" autocomplete="off" spellcheck="false"></div></label>'; }
  else if (state === 'error') { t = 'Couldn’t check for updates'; sub = 'Check your internet connection.'; action = btn('Try again', 'upd-check'); }
  else { t = justUpdated ? `Updated to Loop ${esc(current)}` : 'Loop is up to date'; sub = justUpdated ? 'All done — see what’s new below.' : `You have the latest version, ${esc(current)}.`; action = btn('Check again', 'upd-check', 'outline', 'reload'); }
  if (upd.error) extra += `<div class="err">${esc(upd.error)}</div>`;
  const month = d => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  const rels = upd.releases.map(r => `<div class="rel"><div class="rh"><b>Loop ${esc(r.version)}</b>
      ${r.version === current ? chip('Installed', 'success') : ''}${packaged && r === latest && verGt(r.version, current) ? chip('New', 'info') : ''}
      <span class="host">${month(r.date)}</span></div>${notesHtml(r.notes)}</div>`).join('');
  return `<div><div class="phead"><h1>Loop updates</h1><p class="desc">New features and fixes for Loop · version ${esc(current)}</p></div>
    <div class="updgrid"><div class="frame"><div class="fhead"><span class="ftitle">Status</span>${action}</div><div class="fpanel"><div class="upd">
      <div class="lt"><div class="t">${t}</div><div class="s">${sub}</div>${extra}</div></div></div></div>
    <div class="frame"><div class="fhead"><span class="ftitle">Changelog</span></div>
      <div class="fpanel flush">${rels || `<div class="rel">${state === 'checking' ? 'Loading…' : 'No releases yet.'}</div>`}</div>
      <div class="ffoot"><span>From GitHub releases</span><span>${upd.releases.length} ${upd.releases.length === 1 ? 'release' : 'releases'}</span></div></div></div></div>`;
}
const verGt = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

function onUpdate(u) {
  upd = u;
  if (!cur && page === 'updates') $('#page').innerHTML = renderUpdates();
  if (!drag && !editing) renderNav();
  renderFoot();
}

const renderNewTab = () => `<div class="newtab"><div class="obox"><input class="bigbar" id="newUrl" placeholder="Search Google or enter a web address" spellcheck="false" autocomplete="off"><div class="sugg" id="newSug"></div></div><div class="hint" id="hint"></div></div>`;

/* ---------- address-bar suggestions ---------- */

// Pages visited in any login, for suggestions: [{u, t, n, ts}], most recent first (kept on this computer only).
let hist = load('history', []);
let histTimer;
function remember(url, title) {
  if (!/^https?:/.test(url) || /^https:\/\/www\.google\.[^/]+\/search/.test(url)) return; // Google results: the suggestions cover those
  const u = url.replace(/#.*$/, ''), i = hist.findIndex(h => h.u === u), h = i >= 0 ? hist.splice(i, 1)[0] : { u, n: 0 };
  if (title) h.t = title; else h.n++;
  h.ts = Date.now();
  hist.unshift(h); hist.length = Math.min(hist.length, 400);
  clearTimeout(histTimer); histTimer = setTimeout(() => localStorage.setItem('history', JSON.stringify(hist)), 1000);
}

const bare = u => u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
function hostIcon(url) {
  const h = safeHost(url), d = icons[h] || groups[h]?.icon;
  return d ? `<img class="fav size-4" src="${esc(d)}" alt="">` : icon('globe');
}
function localSuggestions(q) {
  const l = q.toLowerCase(), has = (...xs) => xs.some(x => String(x ?? '').toLowerCase().includes(l));
  const typed = isAddr(q) ? { kind: 'go', raw: q, ico: hostIcon(normUrl(q)), main: bare(normUrl(q)), sub: 'Open' } : { kind: 'go', raw: q, ico: GOOGLE_G, main: q, sub: 'Google Search' };
  const logins = accs.filter(a => has(a.label, credOf(a)?.username, groups[a.group]?.name, a.group)).slice(0, 3)
    .map(a => ({ kind: 'login', id: a.id, ico: avatar(a), main: `${groups[a.group]?.name || a.group} · ${a.label}`, sub: credOf(a)?.username || 'Open login' }));
  const pages = hist.filter(h => has(bare(h.u), h.t) && bare(h.u) !== typed.main).sort((a, b) => b.n - a.n || b.ts - a.ts).slice(0, 4)
    .map(h => ({ kind: 'url', url: h.u, ico: hostIcon(h.u), main: bare(h.u), sub: h.t || '' }));
  return [typed, ...logins, ...pages];
}

// One dropdown at a time: the ⌘L bar or the new-tab bar.
const sug = { items: [], sel: 0, seq: 0, timer: 0 };
const sugBox = input => input.parentElement.querySelector('.sugg');
function drawSug(input) {
  const box = sugBox(input);
  box.innerHTML = sug.items.map((it, i) => `<div class="sg ${i === sug.sel ? 'on' : ''}" data-sg="${i}">${it.ico}<span class="sm">${esc(it.main)}</span>${it.sub ? `<span class="ss">${esc(it.sub)}</span>` : ''}</div>`).join('');
  box.classList.toggle('show', sug.items.length > 0);
}
function updateSug(input) {
  const q = input.value.trim(), my = ++sug.seq;
  sug.items = q ? localSuggestions(q) : []; sug.sel = 0; drawSug(input);
  clearTimeout(sug.timer);
  if (!q || isAddr(q)) return;
  sug.timer = setTimeout(async () => {
    const g = await api.suggest(q);
    if (my !== sug.seq) return; // typed on since
    const seen = new Set(sug.items.filter(i => i.kind === 'go').map(i => i.raw.toLowerCase()));
    sug.items = [...sug.items, ...g.filter(s => !seen.has(s.toLowerCase())).map(s => ({ kind: 'go', raw: s, ico: GOOGLE_G, main: s, sub: '' }))].slice(0, 11);
    drawSug(input);
  }, 120);
}
function hideSug(input) { sug.items = []; sug.seq++; clearTimeout(sug.timer); const b = input && sugBox(input); if (b) b.classList.remove('show'); }

// A visited page opens in the login already on that site (or the open one); anything typed goes through go().
function openUrl(url) {
  const v = views[cur];
  if (v) { v.loadURL(url).catch(() => {}); return v.focus(); }
  const a = inGroup(hostOf(url))[0];
  if (!a) return addSite(url);
  if (views[a.id]) views[a.id].loadURL(url).catch(() => {}); else a.lastUrl = url;
  openView(a.id);
}
function pickSug(input, it) {
  const raw = input.value;
  hideSug(input);
  if (input.id === 'omniIn') closeOmni();
  if (!it) return go(raw);
  if (it.kind === 'login') openView(it.id);
  else if (it.kind === 'url') openUrl(it.url);
  else go(it.raw);
}
const sugInput = t => t && (t.id === 'omniIn' || t.id === 'newUrl') ? t : null;
document.addEventListener('input', e => { const i = sugInput(e.target); if (i) updateSug(i); });
document.addEventListener('keydown', e => {
  const i = sugInput(e.target); if (!i) return;
  const n = sug.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!n) return; e.preventDefault(); sug.sel = (sug.sel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; drawSug(i); }
  else if (e.key === 'Enter') { e.preventDefault(); if (i.value.trim()) pickSug(i, sug.items[sug.sel]); }
  else if (e.key === 'Escape') { if (n) { hideSug(i); if (i.id === 'newUrl') return; } if (i.id === 'omniIn') closeOmni(); }
}, true);
// mousedown would blur the input (closing the ⌘L bar) before the click lands.
document.addEventListener('mousedown', e => { if (e.target.closest('.sugg')) e.preventDefault(); });
document.addEventListener('click', e => {
  const row = e.target.closest('[data-sg]'); if (!row) return;
  const input = row.closest('.obox').querySelector('input');
  pickSug(input, sug.items[+row.dataset.sg]);
});
document.addEventListener('focusout', e => { const i = sugInput(e.target); if (i && i.id === 'newUrl') hideSug(i); });

function render() {
  if (editing) return;
  if (!drag) renderNav(); // redrawing mid-drag would destroy the row being dragged
  renderFoot();
  renderDownloadIndicator();
  renderBar();
  renderCredBar();
  for (const id in views) views[id].classList.toggle('hide', id !== cur);
  $('#page').classList.toggle('hide', !!cur);
  if (!cur) $('#find').classList.add('hide');
  $('#dragstrip').hidden = !!cur;
  // The new-tab page is left alone once drawn, so background re-renders don't wipe what's typed.
  if (!cur && !(page === 'new' && $('#newUrl'))) $('#page').innerHTML = page === 'home' ? renderHome() : page === 'new' ? renderNewTab() : page === 'updates' ? renderUpdates() : page === 'downloads' ? renderDownloads() : renderPasswords();
}

/* ---------- accounts & views ---------- */

function openView(id) {
  if (!views[id]) {
    const a = accs.find(a => a.id === id);
    const w = document.createElement('webview');
    w.setAttribute('partition', 'persist:' + (a.sessionId || id)); // separate cookies/login per account
    w.setAttribute('allowpopups', '');
    w.setAttribute('preload', wvPreload);
    if (newTabNavigation[id]) {
      w.addEventListener('dom-ready', () => { const options = newTabNavigation[id]; delete newTabNavigation[id]; w.loadURL(a.lastUrl || a.url, options).catch(() => {}); }, { once: true });
    }
    w.src = newTabNavigation[id] ? 'about:blank' : a.lastUrl || a.url; // reopen where this login last was
    w.addEventListener('page-favicon-updated', async e => {
      const g = groups[a.group], host = safeHost(w.getURL()), src = e.favicons[0];
      if (!src || !host) return;
      // The page's own favicon is the most accurate icon for the site it is on.
      const raw = await api.icon(src);
      if (!raw) return;
      const d = await shrinkIcon(raw);
      if (host === a.group && g && !g.icon) g.icon = d;
      icons[host] ??= d;
      // Each login shows the icon of the exact page it is on (Docs vs Sheets share a host but not an icon).
      if (a.favicon?.d !== d || a.favicon?.host !== host) { a.favicon = { host, d }; save(); render(); }
    });
    w.addEventListener('page-title-updated', e => {
      remember(w.getURL(), e.title);
      if (a.sessionId && e.title) { a.label = e.title; save(); render(); }
    });
    w.addEventListener('did-navigate', e => {
      remember(e.url);
      filled[id] = false;
      // Google refuses sign-in inside embedded browsers; offer the browser and saving the Google login instead.
      if (/^https:\/\/accounts\.google\.com\/v3\/signin\/rejected/.test(e.url)) {
        const q = new URL(e.url).searchParams;
        blocked[id] = { site: q.get('app_domain') || a.url, email: q.get('idnf') || '' };
      } else delete blocked[id];
      if (id === cur) renderCredBar();
      if (!/^https?:/.test(e.url)) return;
      const moved = safeHost(e.url) !== safeHost(a.lastUrl || a.url);
      a.lastUrl = e.url; save();
      if (moved) render(); // new site → new icon in the sidebar and cards
    });
    nav[id] = { url: a.url, loading: true };
    const sync = patch => {
      try { nav[id] = { ...nav[id], url: w.getURL() || nav[id].url, back: w.canGoBack(), fwd: w.canGoForward(), ...patch }; }
      catch { nav[id] = { ...nav[id], ...patch }; } // not attached yet
      if (id === cur) renderBar();
    };
    w.addEventListener('did-start-loading', () => sync({ loading: true }));
    w.addEventListener('did-stop-loading', () => sync({ loading: false }));
    w.addEventListener('did-navigate', () => sync());
    w.addEventListener('did-navigate-in-page', () => sync());
    w.addEventListener('found-in-page', e => { if (id === cur && e.result.matches != null) $('#findN').textContent = e.result.matches ? `${e.result.activeMatchOrdinal}/${e.result.matches}` : '0/0'; });
    w.addEventListener('ipc-message', e => {
      if (e.channel === 'login-form') {
        forms[id] = e.args[0];
        if (forms[id] && a.credId && credOf(a) && !filled[id] && credGroupFor(a) === a.group) { filled[id] = true; fill(id, a.credId); }
        if (id === cur) renderCredBar();
      }
      if (e.channel === 'cred-captured') onCaptured(a, e.args[0]);
    });
    $('#stage').append(w);
    views[id] = w;
  }
  if (cur !== id) closeFind();
  cur = id;
  query = '';
  render();
}

function closeView(id) {
  views[id]?.remove();
  delete views[id]; delete forms[id]; delete nav[id];
  if (cur === id) cur = null;
  render();
}

function addAccount(k, startUrl) {
  const a = { id: crypto.randomUUID(), url: groups[k].url, group: k, label: `Account ${inGroup(k).length + 1}`, lastUrl: startUrl };
  accs.push(a);
  save();
  openView(a.id);
}

// Keywords search Google in the Google login (created on first search), like a browser's default engine.
function googleSearch(q) {
  const url = 'https://www.google.com/search?q=' + encodeURIComponent(q), k = 'google.com';
  const a = inGroup(k)[0];
  if (!a) {
    if (!groups[k]) { groups[k] = { name: k, url: 'https://www.google.com' }; fetchMeta(k); }
    return addAccount(k, url);
  }
  if (views[a.id]) views[a.id].loadURL(url).catch(() => {}); else a.lastUrl = url;
  openView(a.id);
}

function addSite(raw) {
  const url = normUrl(raw);
  let k;
  try { k = hostOf(url); if (!k.includes('.') && !isLocal(new URL(url).hostname)) throw 0; } catch { if ($('#hint')) $('#hint').textContent = 'That doesn’t look like a website address.'; return false; }
  if (!groups[k]) { groups[k] = { name: k, url }; fetchMeta(k); }
  addAccount(k);
  return true;
}

// Closing a tab removes that login (signed out, like a closed browser tab); its saved password stays in Passwords.
function closeTab(id) {
  const a = accs.find(a => a.id === id);
  if (!a) return;
  closeView(id);
  accs = accs.filter(x => x.id !== id);
  if (!accs.some(x => (x.sessionId || x.id) === (a.sessionId || id))) api.clear(a.sessionId || id);
  if (!inGroup(a.group).length) delete groups[a.group];
  save(); render();
  toast(credOf(a) ? 'Tab closed · password kept in Passwords' : 'Tab closed');
}

async function removeAccount(id) {
  const a = accs.find(a => a.id === id);
  if (!await ask(`Remove “${a.label}”?`, `This signs it out of ${groups[a.group].name}. Saved passwords are kept.`)) return;
  closeView(id);
  accs = accs.filter(x => x.id !== id);
  if (!accs.some(x => (x.sessionId || x.id) === (a.sessionId || id))) api.clear(a.sessionId || id);
  if (!inGroup(a.group).length) delete groups[a.group];
  save(); render();
}

async function removeGroup(k) {
  if (!await ask(`Remove ${groups[k].name}?`, `All ${inGroup(k).length} of its logins will be signed out and removed. Saved passwords are kept.`)) return;
  for (const a of inGroup(k)) { closeView(a.id); if (!accs.some(x => x.group !== k && (x.sessionId || x.id) === (a.sessionId || a.id))) api.clear(a.sessionId || a.id); }
  accs = accs.filter(a => a.group !== k);
  delete groups[k];
  save(); render();
}

/* ---------- passwords ---------- */

async function refreshCreds() { creds = await api.credsList(); }

// Which site a login's page belongs to: its own site, or another one it moved to (e.g. accounts.google.com
// during "Continue with Google" → google.com), so Google logins are saved and offered as Google's.
const rootOf = host => host.split('.').slice(-2).join('.'); // shortcut: wrong for .co.uk-style domains
function credGroupFor(a) {
  const host = safeHost(nav[a.id]?.url || a.lastUrl || a.url);
  if (!host || host === a.group || host.endsWith('.' + a.group)) return a.group;
  return groups[host] ? host : rootOf(host);
}
const siteName = k => groups[k]?.name || k;

async function onCaptured(a, { username, password }) {
  if (!password) return;
  const group = credGroupFor(a);
  const r = await api.credsCheck({ group, username, password });
  if (r.status === 'same') { if (group === a.group) linkCred(a, r.id, username); return; }
  if (prompt && prompt.accId === a.id && prompt.username === username && prompt.password === password) return;
  prompt = { accId: a.id, group, username, password, status: r.status };
  if (a.id === cur) renderCredBar();
}

function linkCred(a, credId, username) {
  a.credId = credId;
  if (isDefaultLabel(a.label) && username) a.label = username;  // "Account 2" → "me@shop.com"
  save();
}

async function savePrompt() {
  const p = prompt; prompt = null;
  const id = await api.credsSave({ group: p.group, username: p.username, password: p.password });
  const a = accs.find(a => a.id === p.accId);
  if (a && p.group === a.group) linkCred(a, id, p.username);
  await refreshCreds();
  render();
  toast('Password saved');
}

async function fill(id, credId) {
  const c = await api.credsReveal(credId);
  if (c) views[id]?.send('fill', c);
}

/* ---------- rename ---------- */

let editing = false; // while true, render() leaves the DOM alone so the editor isn't wiped

function rename(kind, key, el) {
  if (editing) return;
  const obj = kind === 'group' ? groups[key] : accs.find(a => a.id === key);
  const field = kind === 'group' ? 'name' : 'label';
  el ??= kind === 'group'
    ? [...document.querySelectorAll(`#nav .grp[data-k] .lbl`)].find(e => e.closest('.grp').dataset.k === key)
    : document.querySelector(`#nav [data-label="${key}"]`);
  if (!obj || !el) return;
  const inp = document.createElement('input');
  inp.className = 'rename'; inp.value = obj[field];
  const started = Date.now();
  const outside = e => { if (e.target !== inp) finish(true); };
  function finish(commit) {
    if (!editing) return;
    editing = false;
    document.removeEventListener('mousedown', outside, true);
    if (commit && inp.value.trim()) { obj[field] = inp.value.trim(); save(); }
    $('#nav')._h = null; // the input replaced a row by hand: force a redraw
    render();
  }
  inp.onclick = inp.ondblclick = e => e.stopPropagation();
  inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
  // A site that just started loading grabs focus; keep editing instead of closing. Later blurs save.
  inp.onblur = () => Date.now() - started < 1500 ? setTimeout(() => editing && inp.focus()) : finish(true);
  editing = true;
  el.replaceWith(inp);
  inp.focus(); inp.select();
  setTimeout(() => document.addEventListener('mousedown', outside, true));
}

/* ---------- menus ---------- */

async function accMenu(id) {
  const open = !!views[id];
  const choice = await api.menu([{ id: 'open', label: 'Open' }, ...(open ? [{ id: 'close', label: 'Close' }] : []), { id: 'ext', label: 'Open in browser' }, { id: 'rename', label: 'Rename…' }, '-', { id: 'remove', label: 'Remove login…' }]);
  if (choice === 'open') openView(id);
  if (choice === 'ext') api.openExternal(nav[id]?.url || accs.find(a => a.id === id).url);
  if (choice === 'close') closeView(id);
  if (choice === 'rename') { if (!document.querySelector(`#nav [data-label="${id}"]`)) { const a = accs.find(a => a.id === id); groups[accs.find(a => a.id === id).group].collapsed = false; query = ''; render(); } rename('acc', id); }
  if (choice === 'remove') removeAccount(id);
}

async function groupMenu(k) {
  const choice = await api.menu([{ id: 'add', label: 'Add another login' }, { id: 'rename', label: 'Rename…' }, { id: 'icon', label: 'Refresh name & icon' }, '-', { id: 'remove', label: 'Remove site…' }]);
  if (choice === 'add') addAccount(k);
  if (choice === 'rename') rename('group', k);
  if (choice === 'icon') { groups[k].name = k; groups[k].icon = null; fetchMeta(k); }
  if (choice === 'remove') removeGroup(k);
}

/* ---------- events ---------- */

/* ---------- sidebar drag & drop ---------- */
// Drag a login above/below another (also across sites), or onto a site row to move it there.
// Drag a site row above/below another site to reorder sites.
let drag = null, dropAt = null; // drag: {acc} | {grp}; dropAt: {el, pos: 'before'|'after'|'into'}
const clearDrop = () => { dropAt?.el.classList.remove('drop-before', 'drop-after', 'drop-into'); dropAt = null; };
$('#nav').addEventListener('dragstart', e => {
  const row = e.target.closest?.('[draggable]');
  if (!row) return;
  drag = row.dataset.id ? { acc: row.dataset.id } : { grp: row.dataset.k };
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', row.dataset.id || row.dataset.k);
  requestAnimationFrame(() => row.classList.add('dragging'));
});
$('#nav').addEventListener('dragover', e => {
  if (!drag) return;
  let row = e.target.closest?.('.item.acc, .grp');
  if (drag.grp && row?.classList.contains('acc')) row = [...$('#nav').querySelectorAll('.grp')].find(g => g.dataset.k === accs.find(a => a.id === row.dataset.id).group);
  if (!row || (drag.acc && row.dataset.id === drag.acc) || (drag.grp && row.dataset.k === drag.grp)) return clearDrop();
  e.preventDefault();
  const r = row.getBoundingClientRect(), top = e.clientY < r.top + r.height / 2;
  const pos = drag.acc && row.classList.contains('grp') ? 'into' : top ? 'before' : 'after';
  if (dropAt?.el === row && dropAt.pos === pos) return;
  clearDrop();
  dropAt = { el: row, pos };
  row.classList.add('drop-' + pos);
});
$('#nav').addEventListener('drop', e => {
  e.preventDefault();
  if (!drag || !dropAt) return;
  const { el, pos } = dropAt;
  if (drag.acc) {
    const a = accs.find(x => x.id === drag.acc), from = a.group;
    accs = accs.filter(x => x !== a);
    if (pos === 'into') {
      a.group = el.dataset.k;
      groups[a.group].collapsed = false;
      const last = accs.map(x => x.group).lastIndexOf(a.group);
      accs.splice(last + 1, 0, a);
    } else {
      const t = accs.find(x => x.id === el.dataset.id);
      a.group = t.group;
      accs.splice(accs.indexOf(t) + (pos === 'after' ? 1 : 0), 0, a);
    }
    if (!inGroup(from).length) delete groups[from];
  } else {
    const keys = Object.keys(groups).filter(k => k !== drag.grp);
    keys.splice(keys.indexOf(el.dataset.k) + (pos === 'after' ? 1 : 0), 0, drag.grp);
    groups = Object.fromEntries(keys.map(k => [k, groups[k]])); // object key order = sidebar order
  }
  save();
});
$('#nav').addEventListener('dragend', () => { drag = null; clearDrop(); $('#nav')._h = null; render(); }); // rows were changed by hand: force a redraw

/* ---------- browser commands (menu shortcuts from main.js) ---------- */

const openIds = () => accs.filter(a => views[a.id]).map(a => a.id); // open logins = tabs, in sidebar order
const zoom = d => { const v = views[cur]; if (v) v.setZoomLevel(d ? v.getZoomLevel() + d : 0); };
function selectTab(n) {
  const ids = openIds();
  const id = n === 9 ? ids.at(-1) : ids[n - 1];
  if (id) openView(id);
}
function cycle(d) {
  const ids = openIds();
  if (!ids.length) return;
  openView(ids[(ids.indexOf(cur) + d + ids.length) % ids.length]);
}
async function focusBar(el) {
  if (!el) return;
  await api.focusHost(); // a site (webview) holding focus would otherwise keep the keyboard
  el.focus(); el.select();
}
function focusUrl() { $('#url').focus(); $('#url').select(); }
// ⌘L: a floating address bar over the page (the new-tab page already is one).
function openOmni() {
  if (!cur && page === 'new') return focusBar($('#newUrl'));
  $('#omniIn').value = cur ? nav[cur]?.url || '' : '';
  hideSug($('#omniIn'));
  $('#omni').classList.add('open');
  focusBar($('#omniIn'));
}
function closeOmni() {
  if (!$('#omni').classList.contains('open')) return;
  $('#omni').classList.remove('open');
  hideSug($('#omniIn'));
  views[cur]?.focus();
}
function openFind() {
  if (!views[cur]) return;
  $('#find').classList.remove('hide');
  $('#findIn').focus(); $('#findIn').select();
  if ($('#findIn').value) views[cur].findInPage($('#findIn').value, { findNext: true });
}
function closeFind() {
  if ($('#find').classList.contains('hide')) return;
  $('#find').classList.add('hide');
  $('#findN').textContent = '';
  views[cur]?.stopFindInPage('clearSelection');
}
async function refreshPage() {
  if (page === 'updates') return api.updateCheck();
  if (page === 'passwords') gAccounts = await api.googleAccounts();
  await refreshCreds(); render();
}
const commands = {
  newtab() {
    cur = null; page = 'new'; render();
    $('#newUrl').value = ''; $('#hint').textContent = ''; focusBar($('#newUrl'));
  },
  close() {
    if (!cur) return;
    const ids = openIds(), i = ids.indexOf(cur), next = ids[i + 1] || ids[i - 1];
    closeTab(cur);
    if (next) openView(next);
  },
  location: openOmni,
  search: focusUrl,
  find: openFind,
  home() { cur = null; page = 'home'; render(); },
  sidebar() { const off = document.body.classList.toggle('side-off'); localStorage.setItem('sideOff', JSON.stringify(off)); },
  updates() { cur = null; page = 'updates'; render(); },
  back: () => views[cur]?.canGoBack() && views[cur].goBack(),
  fwd: () => views[cur]?.canGoForward() && views[cur].goForward(),
  // ⌘R / Ctrl+R: reload the open site; on Loop's own pages, refresh them (Updates re-checks GitHub).
  reload: () => cur ? views[cur]?.reload() : refreshPage(),
  hardreload: () => cur ? views[cur]?.reloadIgnoringCache() : refreshPage(),
  zoomin: () => zoom(.5),
  zoomout: () => zoom(-.5),
  zoomreset: () => zoom(0),
  devtools: () => views[cur]?.openDevTools(),
  external: () => cur && api.openExternal(nav[cur]?.url || accs.find(a => a.id === cur).url),
  next: () => cycle(1),
  prev: () => cycle(-1),
};
api.onCmd(c => /^tab\d$/.test(c) ? selectTab(+c.slice(3)) : commands[c]?.());

// New-tab page: Enter adds the site as a new login.
document.addEventListener('input', e => {
  if (e.target.id !== 'newUrl') return;
  let k = ''; try { k = hostOf(normUrl(e.target.value)); } catch {}
  const n = groups[k] ? inGroup(k).length : 0;
  $('#hint').textContent = n ? `You have ${n} login${n > 1 ? 's' : ''} for ${groups[k].name} — this adds another.` : '';
});

$('#findIn').oninput = e => {
  const v = views[cur], q = e.target.value;
  if (q) v?.findInPage(q, { findNext: true }); else { v?.stopFindInPage('clearSelection'); $('#findN').textContent = ''; }
};
$('#findIn').onkeydown = e => {
  if (e.key === 'Enter' && e.target.value) views[cur]?.findInPage(e.target.value, { forward: !e.shiftKey });
  if (e.key === 'Escape') { closeFind(); views[cur]?.focus(); }
};

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  e.stopPropagation();
  const { act, id, k, cred } = t.dataset;
  const v = views[cur];
  if (act.startsWith('dl-')) {
    const error = await api.downloadAction(id, act.slice(3));
    if (error) toast(error);
    return;
  }
  switch (act) {
    case 'downloads': cur = null; page = 'downloads'; render(); break;
    case 'home': cur = null; page = 'home'; render(); break;
    case 'passwords':
      cur = null; page = 'passwords'; render();
      api.googleAccounts().then(l => { gAccounts = l; if (!cur && page === 'passwords') render(); });
      break;
    case 'add': commands.newtab(); break;
    case 'sidebar': commands.sidebar(); break;
    case 'updates': commands.updates(); if (upd.state !== 'available') api.updateCheck(); break;
    case 'upd-check': api.updateCheck(); break;
    case 'upd-install': api.updateInstall(); break;
    case 'upd-token': api.updateToken($('#updToken')?.value || ''); break;
    case 'findclose': closeFind(); break;
    case 'toggle': {
      groups[k].collapsed = !groups[k].collapsed; save();
      document.querySelector(`[data-kids="${CSS.escape(k)}"]`)?.classList.toggle('open', !groups[k].collapsed);
      setTimeout(render, 240); // after the slide
      break;
    }
    case 'addto': addAccount(k); break;
    case 'open': openView(id); break;
    case 'close': closeTab(id); break;
    case 'gmenu': groupMenu(k); break;
    case 'back': commands.back(); break;
    case 'fwd': commands.fwd(); break;
    case 'reload': commands.reload(); break;
    case 'stop': v?.stop(); break;
    case 'prompt-yes': savePrompt(); break;
    case 'prompt-no': prompt = null; render(); break;
    case 'fill': fill(cur, cred); break;
    case 'dismiss': dismissed[cur] = true; render(); break;
    case 'reveal': {
      const el = document.querySelector(`[data-pw="${cred}"]`);
      if (el.dataset.shown) { el.textContent = '••••••••••'; delete el.dataset.shown; }
      else { el.textContent = (await api.credsReveal(cred))?.password || ''; el.dataset.shown = 1; }
      break;
    }
    case 'editcred': editCred(cred); break;
    case 'addcred': addCred(); break;
    case 'data-open': api.dataOpen(); break;
    case 'external': commands.external(); break;
    case 'unblock': delete blocked[cur]; renderCredBar(); break;
    case 'openblocked': api.openExternal(blocked[cur].site); break;
    case 'savegoogle': addCred({ site: 'google.com', username: blocked[cur].email }); break;
    case 'copy': await navigator.clipboard.writeText((await api.credsReveal(cred))?.password || ''); toast('Password copied'); break;
    case 'delcred':
      if (await ask('Delete this saved password?', 'You will need to type it again next time you sign in.', 'Delete')) {
        await api.credsDelete(cred);
        for (const a of accs) if (a.credId === cred) delete a.credId;
        save(); await refreshCreds(); render();
      }
      break;
  }
});

document.addEventListener('contextmenu', e => {
  const t = e.target.closest('[data-menu]');
  if (!t) return;
  e.preventDefault();
  t.dataset.menu === 'acc' ? accMenu(t.dataset.id) : groupMenu(t.dataset.k);
});
// Triple-click to rename. Clicks re-draw the sidebar, so the browser's own multi-click events never fire
// (each click hits a new element) – use the click count instead.
document.addEventListener('click', e => {
  if (e.detail !== 3) return;
  const direct = e.target.closest('[data-rename-acc], [data-rename-grp]');
  const t = e.target.closest('#nav [data-menu]');
  if (!direct && !t) return;
  e.stopImmediatePropagation();
  if (direct) return direct.dataset.renameAcc ? rename('acc', direct.dataset.renameAcc, direct) : rename('group', direct.dataset.renameGrp, direct);
  if (t.dataset.menu === 'acc') return rename('acc', t.dataset.id);
  const k = t.dataset.k; // the main click handler (registered earlier) already folded on this third click: undo it
  groups[k].collapsed = !groups[k].collapsed; save();
  document.querySelector(`[data-kids="${CSS.escape(k)}"]`)?.classList.toggle('open', !groups[k].collapsed);
  rename('group', k);
}, true);

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#ask').classList.contains('hide')) $('#askNo').click();
  else if (!$('#edit').classList.contains('hide')) $('#editNo').click();
});

document.addEventListener('click', e => {
  const b = e.target.closest('.seg [data-theme]');
  if (!b) return;
  theme = b.dataset.theme;
  localStorage.setItem('theme', JSON.stringify(theme));
  api.theme(theme);
  render();
});

/* ---------- edit a saved password ---------- */

async function editCred(id) {
  const c = creds.find(c => c.id === id), old = await api.credsReveal(id);
  if (!c || !old) return;
  $('#editTitle').textContent = 'Edit password'; $('#editSiteField').hidden = true;
  $('#editSite').textContent = groups[c.group]?.name || c.group;
  $('#editUser').value = old.username; $('#editPw').value = old.password;
  $('#editPw').type = 'password'; $('#editHint').textContent = '';
  $('#edit').classList.remove('hide');
  setTimeout(() => { $('#editPw').focus(); $('#editPw').select(); });
  const close = () => $('#edit').classList.add('hide');
  $('#editNo').onclick = close;
  $('#edit').onmousedown = e => { if (e.target.id === 'edit') close(); };
  $('#editShow').onclick = () => { $('#editPw').type = $('#editPw').type === 'password' ? 'text' : 'password'; };
  $('#editForm').onsubmit = async e => {
    e.preventDefault();
    const username = $('#editUser').value.trim(), password = $('#editPw').value;
    if (!password) return void ($('#editHint').textContent = 'Password can’t be empty.');
    const r = await api.credsUpdate({ id, username, password });
    if (r === 'dup') return void ($('#editHint').textContent = 'Another saved login on this site already uses that username.');
    if (!r) return void ($('#editHint').textContent = 'Couldn’t save — this password may have been deleted.');
    // Logins named after the old username follow the rename.
    for (const a of accs) if (a.credId === id && a.label === old.username && username) a.label = username;
    save(); close();
    await refreshCreds(); render();
    toast('Password updated');
  };
}

// Save a login by hand (e.g. a Google account, whose sign-in page refuses to run inside the app).
function addCred({ site = '', username = '' } = {}) {
  $('#editTitle').textContent = 'Add password'; $('#editSite').textContent = '';
  $('#editSiteField').hidden = false;
  $('#editSiteIn').value = site; $('#editUser').value = username; $('#editPw').value = '';
  $('#editPw').type = 'password'; $('#editHint').textContent = '';
  $('#edit').classList.remove('hide');
  setTimeout(() => (site ? (username ? $('#editPw') : $('#editUser')) : $('#editSiteIn')).focus());
  const close = () => $('#edit').classList.add('hide');
  $('#editNo').onclick = close;
  $('#edit').onmousedown = e => { if (e.target.id === 'edit') close(); };
  $('#editShow').onclick = () => { $('#editPw').type = $('#editPw').type === 'password' ? 'text' : 'password'; };
  $('#editForm').onsubmit = async e => {
    e.preventDefault();
    let host = '';
    try { host = hostOf(normUrl($('#editSiteIn').value)); } catch {}
    if (!host.includes('.')) return void ($('#editHint').textContent = 'Enter the website, like google.com');
    const group = groups[host] ? host : rootOf(host);
    const username = $('#editUser').value.trim(), password = $('#editPw').value;
    if (!password) return void ($('#editHint').textContent = 'Password can’t be empty.');
    await api.credsSave({ group, username, password });
    close();
    await refreshCreds(); render();
    toast(`Saved for ${siteName(group)}`);
  };
}

// In-app confirm dialog (the native one ignores the app's font and theme).
function ask(title, msg, ok = 'Remove') {
  return new Promise(resolve => {
    $('#askTitle').textContent = title; $('#askMsg').textContent = msg; $('#askYes').textContent = ok;
    $('#ask').classList.remove('hide');
    setTimeout(() => $('#askYes').focus());
    const done = v => { $('#ask').classList.add('hide'); resolve(v); };
    $('#askYes').onclick = () => done(true);
    $('#askNo').onclick = () => done(false);
    $('#ask').onmousedown = e => { if (e.target.id === 'ask') done(false); };
  });
}

// Address bar: on a site, Enter goes to an address or searches Google. With no site open it
// filters the sidebar while typing; Enter adds an address as a new login, or searches Google.
// Select the whole address on focus; swallow the first mouseup so the click doesn't undo the selection.
let urlJustFocused = false;
document.addEventListener('focusin', e => { if (e.target.id === 'url') { e.target.select(); urlJustFocused = true; } });
document.addEventListener('mouseup', e => { if (e.target.id === 'url' && urlJustFocused) e.preventDefault(); urlJustFocused = false; });
$('#url').oninput = e => { if (!cur) { query = e.target.value.trim(); if (page === 'new') page = 'home'; render(); } };
$('#url').onkeydown = e => {
  const v = views[cur], u = e.target;
  if (e.key === 'Escape') {
    if (v) { u.value = nav[cur]?.url || ''; u.blur(); v.focus(); }
    else { u.value = ''; query = ''; u.blur(); render(); }
  }
  if (e.key === 'Enter') { u.blur(); go(u.value); }
};
$('#omniIn').onblur = closeOmni;

// On a site: open the address there, or Google the words. No site open: add the address as a new login, or Google it.
function go(raw) {
  raw = raw.trim();
  if (!raw) return;
  const v = views[cur];
  if (v) { v.loadURL(isAddr(raw) ? normUrl(raw) : 'https://www.google.com/search?q=' + encodeURIComponent(raw)).catch(() => {}); v.focus(); } // failures show in the page
  else { query = ''; isAddr(raw) ? addSite(raw) : googleSearch(raw); }
}

(async () => {
  document.body.classList.toggle('win', api.platform !== 'darwin');
  document.body.classList.toggle('side-off', load('sideOff', false));
  api.theme(theme);
  ({ webviewPreload: wvPreload, userData: dataDir } = await api.paths());
  await refreshCreds();
  api.onDownloads(onDownloads);
  downloads = await api.downloadsList();
  api.onNewTab(({ sourceId, url, background, referrer, postData }) => {
    const source = accs.find(a => views[a.id]?.getWebContentsId() === sourceId);
    if (!source) { if (/^https?:/.test(url)) addSite(url); return; }
    const a = { id: crypto.randomUUID(), group: source.group, url, label: 'New tab', sessionId: source.sessionId || source.id };
    accs.push(a); save();
    if (postData?.length) newTabNavigation[a.id] = { postData, httpReferrer: referrer };
    const previous = cur; openView(a.id);
    if (background) { cur = previous; render(); }
  });
  api.onUpdate(onUpdate);
  upd = await api.updateGet();
  justUpdated = upd.justUpdated;
  if (justUpdated) setTimeout(() => toast(`Updated to Loop ${justUpdated}`), 600);
  save();
  render();
  for (const k in groups) if (groups[k].v !== 3 || !groups[k].icon) fetchMeta(k);
  document.querySelectorAll('i[data-icon]').forEach(i => { i.outerHTML = icon(i.dataset.icon); });
})();
