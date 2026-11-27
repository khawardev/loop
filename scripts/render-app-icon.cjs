// Renders build/logo.svg onto the dark macOS-style tile → build/icon.png (1024²) with Chromium,
// so the logo's blur/noise filters come out exactly as in a browser. Run: npx electron scripts/render-app-icon.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const build = path.join(__dirname, '..', 'build');
const logo = fs.readFileSync(path.join(build, 'logo.svg'), 'utf8');
// Apple icon grid: 824² tile centred on a 1024² canvas, ~185px corners; logo ~57% of the tile.
const html = `<!doctype html><html><body style="margin:0;background:transparent">
<div style="position:absolute;left:100px;top:100px;width:824px;height:824px;border-radius:185px;background:#1c1c1c;
  box-shadow:inset 0 0 0 2px rgba(255,255,255,.07), inset 0 2px 0 rgba(255,255,255,.06)"></div>
<img src="data:image/svg+xml;base64,${Buffer.from(logo).toString('base64')}" style="position:absolute;left:192px;top:192px;width:640px;height:640px">
</body></html>`;
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: false, width: 1024, height: 1024, transparent: true, frame: false, webPreferences: { offscreen: true } });
  w.webContents.setFrameRate(1);
  let done = false;
  w.webContents.on('paint', (_, __, img) => {
    if (done || img.getSize().width !== 1024) return;
    done = true;
    setTimeout(async () => {
      const shot = await w.webContents.capturePage();
      fs.writeFileSync(path.join(build, 'icon.png'), (shot.getSize().width === 1024 ? shot : img).toPNG());
      app.quit();
    }, 800);
  });
  w.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
});
