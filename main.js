const { app, BrowserWindow, ipcMain, session, protocol, net, Menu, dialog, clipboard, webContents } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const { createRelay } = require('./server/relay');
const { History, hostOf } = require('./history');

if (process.env.OPIUM_DATA) app.setPath('userData', path.resolve(process.env.OPIUM_DATA));
const RELAY_PORT = Number(process.env.OPIUM_PORT) || 4820;
const APP_URL = pathToFileURL(path.join(__dirname, 'app', 'index.html')).href;
const isWeb = u => /^https?:\/\//i.test(u);

// A failure while starting must never be silent.
let started = false;
const startupError = e => {
  const text = String(e?.stack || e);
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'error.log'), `${new Date().toISOString()} ${text}\n`); } catch { /* nowhere to write */ }
  if (!started) { dialog.showErrorBox("Opium couldn't start", text); app.exit(1); }
};
process.on('uncaughtException', startupError);
process.on('unhandledRejection', startupError);

let win, history, relay;
const tell = (name, data) => { if (win && !win.isDestroyed()) win.webContents.send('event', name, data); };

if (!process.env.OPIUM_DATA && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

/* ---------- window ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 820, minHeight: 560, backgroundColor: '#17392f', title: 'Opium',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true },
  });
  win.loadURL(APP_URL);
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Web pages get no Node access and no preload, whatever the tag asks for.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true });
    if (!isWeb(params.src) || params.partition !== 'persist:web') e.preventDefault();
  });
  win.on('closed', () => { win = null; });
}

app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() !== 'webview') return;
  wc.setWindowOpenHandler(({ url }) => { if (isWeb(url)) tell('open', { url, from: wc.id }); return { action: 'deny' }; });
  wc.on('will-navigate', e => { if (!isWeb(e.url)) e.preventDefault(); });
  wc.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'Escape') tell('command', 'escape'); });
  wc.on('context-menu', (_ev, p) => {
    const items = [];
    if (isWeb(p.linkURL)) items.push({ label: 'Open link on canvas', click: () => tell('open', { url: p.linkURL, from: wc.id }) }, { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) }, { type: 'separator' });
    if (p.selectionText) items.push({ role: 'copy' });
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'paste' });
    items.push({ role: 'selectAll' });
    Menu.buildFromTemplate(items).popup({ window: win });
  });
});

/* ---------- web session ---------- */
const ASKABLE = { media: 'use your camera or microphone', geolocation: 'see your location', notifications: 'send you notifications', 'clipboard-read': 'read your clipboard' };
const QUIET = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
const granted = new Set();
function setupWeb() {
  const web = session.fromPartition('persist:web');
  // Many sites turn away browsers they don't know, so identify as the Chromium this is built on.
  web.setUserAgent(web.getUserAgent().replace(/ (Electron|opium|Opium)\/\S+/g, ''));
  web.setPermissionRequestHandler(async (wc, perm, done, details) => {
    if (QUIET.has(perm)) return done(true);
    if (!ASKABLE[perm]) return done(false);
    let origin; try { origin = new URL(details.requestingUrl || wc.getURL()).origin; } catch { return done(false); }
    const key = origin + perm;
    if (granted.has(key)) return done(true);
    const { response } = await dialog.showMessageBox(win, { type: 'question', message: `Let ${origin} ${ASKABLE[perm]}?`, buttons: ['Block', 'Allow'], defaultId: 0, cancelId: 0 });
    if (response === 1) granted.add(key);
    done(response === 1);
  });
  web.setPermissionCheckHandler((_wc, perm, origin) => {
    let o = origin; try { o = new URL(origin).origin; } catch { /* keep */ }
    return QUIET.has(perm) || granted.has(o + perm);
  });
  web.on('will-download', (_e, item) => {
    const name = item.getFilename();
    item.once('done', (_ev, state) => tell('toast', state === 'completed' ? `Downloaded ${name}` : `Download of ${name} didn't finish`));
  });
}

/* ---------- saved state ---------- */
const stateFile = () => path.join(app.getPath('userData'), 'state.json');
ipcMain.handle('state:load', () => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return null; } });
ipcMain.on('state:save', (_e, s) => {
  fs.writeFileSync(stateFile() + '.tmp', JSON.stringify(s));
  fs.renameSync(stateFile() + '.tmp', stateFile());
});

/* ---------- time machine ---------- */
const within = (p, ms) => Promise.race([p, new Promise((_r, no) => setTimeout(() => no(new Error('timeout')), ms))]);
const READ_PAGE = `(() => {
  const secret = [...document.querySelectorAll('input[type=password],input[autocomplete^="cc-"],input[autocomplete="one-time-code"]')].some(e => e.offsetParent);
  return { secret, text: secret ? '' : (document.body ? document.body.innerText.slice(0, 20000) : '') };
})()`;
ipcMain.handle('page:capture', async (_e, { id, canvas, card, record }) => {
  const wc = webContents.fromId(id);
  if (!record || !wc || wc.isDestroyed() || wc.getType() !== 'webview' || !isWeb(wc.getURL())) return null;
  const url = wc.getURL(), title = wc.getTitle();
  try {
    const page = await within(wc.executeJavaScript(READ_PAGE), 3000);
    let jpeg = null;
    if (!page.secret) {
      try {
        const img = await within(wc.capturePage(), 3000);
        if (!img.isEmpty()) jpeg = img.resize({ width: Math.min(900, img.getSize().width), quality: 'good' }).toJPEG(72);
      } catch { /* off-screen pages may not paint; keep the text */ }
    }
    // The page may have moved on (to a sign-in form, say) while the picture was being taken.
    if (wc.isDestroyed() || wc.getURL() !== url) return null;
    return { url, shot: history.addVisit({ canvas, card, url, title, text: page.text, jpeg }) };
  } catch { return null; }
});
ipcMain.handle('history:frame', (_e, canvas, cards, groups) => history.addFrame(canvas, cards, groups));
ipcMain.handle('history:times', (_e, canvas) => history.times(canvas));
ipcMain.handle('history:frameAt', (_e, canvas, t) => history.frameAt(canvas, t));
ipcMain.handle('history:search', (_e, q) => history.search(q));
ipcMain.handle('history:forget', (_e, what) => history.forget(what));

/* ---------- hosting shared canvases ---------- */
function lanAddress() {
  const all = Object.values(os.networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal);
  return (all.find(a => /^(192\.168|10)\./.test(a.address)) || all[0])?.address || '127.0.0.1';
}
let starting;
function startRelay() {
  const file = path.join(app.getPath('userData'), 'rooms.json');
  return starting ??= createRelay({ port: RELAY_PORT, file }).then(r => (relay = r), e => { starting = null; throw e; });
}
ipcMain.handle('relay:host', async (_e, { room, meta }) => {
  try {
    const r = await startRelay();
    const code = room || r.createRoom(meta);
    return { server: `ws://127.0.0.1:${r.port}`, room: code };
  } catch (e) { return { error: e.code === 'EADDRINUSE' ? `Port ${RELAY_PORT} is in use. Close the app using it, then try again.` : e.message }; }
});
ipcMain.handle('relay:invite', (_e, room) => `ws://${lanAddress()}:${RELAY_PORT}/#${room}`);
ipcMain.handle('clipboard:copy', (_e, text) => clipboard.writeText(String(text)));

/* ---------- menu (these shortcuts work even while a page has focus) ---------- */
function buildMenu() {
  const cmd = (label, accelerator, name) => ({ label, accelerator, click: () => tell('command', name) });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'Tab', submenu: [
      cmd('New tab', 'CmdOrCtrl+T', 'new'), cmd('Edit address', 'CmdOrCtrl+L', 'address'), cmd('Reload', 'CmdOrCtrl+R', 'reload'), cmd('Close tab', 'CmdOrCtrl+W', 'close'),
      { type: 'separator' },
      cmd('Set purpose', 'CmdOrCtrl+P', 'purpose'), cmd('Keep from fading', 'CmdOrCtrl+K', 'keep'), cmd('Lock to screen', 'CmdOrCtrl+Shift+L', 'lock'), cmd('Group selected tabs', 'CmdOrCtrl+G', 'group'),
      { type: 'separator' }, { role: process.platform === 'darwin' ? 'close' : 'quit', accelerator: process.platform === 'darwin' ? 'CmdOrCtrl+Shift+W' : 'CmdOrCtrl+Q' },
    ] },
    { role: 'editMenu' },
    { label: 'Canvas', submenu: [
      cmd('Time machine', 'CmdOrCtrl+H', 'time'), cmd('Search everything you have read', 'CmdOrCtrl+Shift+F', 'search'), { type: 'separator' },
      cmd('Zoom in', 'CmdOrCtrl+=', 'zoomIn'), cmd('Zoom out', 'CmdOrCtrl+-', 'zoomOut'), cmd('Show everything', 'CmdOrCtrl+0', 'fit'),
      { type: 'separator' }, { role: 'togglefullscreen' }, { label: 'Developer tools', role: 'toggleDevTools' },
    ] },
  ]));
}

app.whenReady().then(() => {
  if (!process.env.OPIUM_DATA && !app.hasSingleInstanceLock()) return;
  history = new History(path.join(app.getPath('userData'), 'time-machine'));
  protocol.handle('shot', req => {
    const file = history.shotPath(new URL(req.url).hostname);
    return file && fs.existsSync(file) ? net.fetch(pathToFileURL(file).href) : new Response('', { status: 404 });
  });
  setupWeb(); buildMenu(); createWindow();
  win.webContents.once('did-finish-load', () => { started = true; });
  app.on('activate', () => { if (!win) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', () => relay?.close());
