// Runs inside every website (isolated from the page's own scripts).
// Detects login forms, captures submitted logins, and fills saved ones.
const { ipcRenderer, webFrame } = require('electron');

// Report the same "Google Chrome" brands main.js sends in request headers, so page scripts see one consistent
// browser. Runs in the page's own world before its scripts.
// On Google sign-in, present as Firefox instead (Google blocks embedded Chromium; see FIREFOX_UA in main.js).
if (location.hostname === 'accounts.google.com') {
  // Keep 140 (Firefox ESR): tested 2026-11-27, Google accepted ESR 140 3/3 but rejected current Firefox 157 3/3.
  const FF = 140;
  const ua = process.platform === 'win32'
    ? `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${FF}.0) Gecko/20100101 Firefox/${FF}.0`
    : `Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:${FF}.0) Gecko/20100101 Firefox/${FF}.0`;
  webFrame.executeJavaScript(`(() => {
    const N = Navigator.prototype, def = (k, v) => Object.defineProperty(N, k, { get: () => v, configurable: true });
    def('userAgent', ${JSON.stringify(ua)}); def('appVersion', ${JSON.stringify(ua.slice(8))}); def('vendor', '');
    def('userAgentData', undefined); def('oscpu', ${JSON.stringify(process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'Intel Mac OS X 10.15')});
    try { delete window.chrome; } catch {}
  })()`);
} else {
  const major = process.versions.chrome.split('.')[0], full = process.versions.chrome;
  webFrame.executeJavaScript(`(() => {
    const d = navigator.userAgentData; if (!d) return;
    const P = Object.getPrototypeOf(d);
    const brands = [{ brand: 'Google Chrome', version: '${major}' }, { brand: 'Chromium', version: '${major}' }, { brand: 'Not=A?Brand', version: '24' }];
    const fullVersionList = [{ brand: 'Google Chrome', version: '${full}' }, { brand: 'Chromium', version: '${full}' }, { brand: 'Not=A?Brand', version: '24.0.0.0' }];
    const high = P.getHighEntropyValues, toJSON = P.toJSON;
    Object.defineProperty(P, 'brands', { get: () => brands, configurable: true });
    P.getHighEntropyValues = function (hints) { return high.call(this, hints).then(v => ({ ...v, brands, ...((hints || []).includes('fullVersionList') ? { fullVersionList } : {}) })); };
    P.toJSON = function () { return { ...toJSON.call(this), brands }; };
  })()`);
}

const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const USERISH = /user|email|login|account|phone|identifier/i;
const inputs = () => [...document.querySelectorAll('input')].filter(visible);
const pwField = () => inputs().find(i => i.type === 'password');

function userField() {
  const all = inputs().filter(i => ['text', 'email', 'tel', ''].includes(i.type));
  const hinted = all.find(i => /username|email/.test(i.autocomplete) || i.type === 'email' || USERISH.test(i.name + ' ' + i.id + ' ' + (i.placeholder || '')));
  if (hinted) return hinted;
  const pw = pwField();
  // Otherwise: the last text field that comes before the password field.
  return pw ? all.filter(i => i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).pop() : null;
}

// Multi-step logins (email page, then password page) – remember the username across steps.
let lastUser = sessionStorage.getItem('__acc_user') || '';
document.addEventListener('input', e => {
  const t = e.target;
  if (t.tagName === 'INPUT' && t.type !== 'password' && t === userField()) {
    lastUser = t.value;
    try { sessionStorage.setItem('__acc_user', lastUser); } catch {}
  }
}, true);

function capture() {
  const pw = pwField();
  if (!pw || !pw.value) return;
  ipcRenderer.sendToHost('cred-captured', { username: userField()?.value || lastUser, password: pw.value });
}
document.addEventListener('submit', capture, true);
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') capture(); }, true);
document.addEventListener('click', e => { if (e.target.closest?.('button, [type=submit], [role=button]')) capture(); }, true);

let had = null;
function check() {
  const has = !!pwField() || !!inputs().find(i => /username|email/.test(i.autocomplete) || i.type === 'email');
  if (has !== had) { had = has; ipcRenderer.sendToHost('login-form', has); }
}
let timer;
const schedule = () => { clearTimeout(timer); timer = setTimeout(check, 300); };
window.addEventListener('DOMContentLoaded', () => {
  check();
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'style', 'class', 'hidden'] });
});

// Set values the way a user would, so React/Vue forms notice the change.
function setValue(el, value) {
  if (!el || value == null) return;
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
ipcRenderer.on('fill', (_, { username, password }) => {
  setValue(userField(), username);
  setValue(pwField(), password);
});
