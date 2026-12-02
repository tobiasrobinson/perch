const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification, screen, dialog } = require('electron');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { terminalArgs } = require('../shared/launch.cjs');
const exec = promisify(execFile);
const demo = process.argv.includes('--demo');
let window, tray, config, configPath, state, bridge, timer, quitting = false, polling = false;
let current = [], sources = [], errors = [], notified = new Set(), latestNotification;

const pixels = Buffer.alloc(32 * 32 * 4);
for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
  const body = x >= 3 && x <= 28 && y >= 7 && y <= 27;
  const antenna = x >= 15 && x <= 17 && y >= 2 && y <= 7;
  const eye = y >= 14 && y <= 19 && ((x >= 9 && x <= 12) || (x >= 20 && x <= 23));
  if (body || antenna) pixels.set(eye ? [36, 35, 22, 255] : [196, 240, 140, 255], (y * 32 + x) * 4);
}
const icon = nativeImage.createFromBitmap(pixels, { width: 32, height: 32 });
app.setName('Perch');

function send() {
  if (!window?.isDestroyed()) window.webContents.send('update', snapshot());
}
function snapshot() {
  return { sessions: current.map(({ _route, _source, ...session }) => ({ ...session, canReply: demo || !!(_route && _source) })), sources, errors, demo, settings: { ...config, bounds: undefined }, platform: process.platform };
}
async function save() {
  await fs.writeFile(configPath, JSON.stringify(config, null, 2));
}
function show() { window.show(); window.focus(); }
function launch(session) {
  try {
    if (demo) return;
    const args = terminalArgs(session);
    const child = spawn('wt.exe', args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', (error) => { void dialog.showMessageBox(window, { type: 'error', message: 'Could not open Windows Terminal', detail: `${error.message}\nInstall Windows Terminal and make sure wt.exe is available.` }); });
    child.unref();
  } catch (error) {
    void dialog.showMessageBox(window, { type: 'error', message: 'Could not attach to session', detail: error.message });
  }
}

async function discover() {
  if (process.platform !== 'win32') return;
  try {
    // Enumerate only running distributions: polling should not wake sleeping WSL instances.
    const { stdout } = await exec('wsl.exe', ['--list', '--running', '--quiet'], { encoding: 'buffer', timeout: 8000, windowsHide: true });
    const distros = stdout.toString('utf16le').replaceAll('\0', '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    sources = (await Promise.all(distros.map(async (distro) => {
      try {
        const { stdout: home } = await exec('wsl.exe', ['-d', distro, '--exec', 'sh', '-c', 'printf "%s" "$HOME"'], { timeout: 5000, windowsHide: true });
        const folder = `\\\\wsl.localhost\\${distro}${home.trim().replaceAll('/', '\\')}\\.local\\state\\opencode-huddle`;
        return { distro, path: folder };
      } catch { return null; }
    }))).filter(Boolean);
  } catch (error) { errors = [`WSL discovery: ${error.message}`]; }
}

async function readSource(source) {
  try {
    const names = await fs.readdir(source.path);
    const snapshots = await Promise.all(names.filter((n) => /^\d+-[\da-f-]+\.json$/.test(n)).map(async (name) => {
      try {
        const file = path.join(source.path, name);
        if ((await fs.stat(file)).size > 16 * 1024 * 1024) return null;
        const data = JSON.parse(await fs.readFile(file, 'utf8'));
        if (!Array.isArray(data.sessions)) return null;
        return { ...data, distro: source.distro || data.distro, sourcePath: source.path };
      } catch { return null; } // Atomic replacements can race a poll; next poll recovers.
    }));
    return snapshots.filter(Boolean);
  } catch (error) {
    if (error.code !== 'ENOENT') errors.push(`Cannot read ${source.path}: ${error.code || error.message}`);
    return [];
  }
}

async function poll() {
  if (polling || demo) return;
  polling = true;
  errors = [];
  try {
    const folders = [...sources, ...config.folders];
    const results = await Promise.all(folders.map(readSource));
    current = state.visibleSessions(results.flat(), { showSubagents: config.showSubagents });
    const liveAttention = new Set();
    for (const session of current) {
      const key = state.attentionKey(session);
      if (!state.ATTENTION.has(session.status)) continue;
      liveAttention.add(key);
      if (notified.has(key)) continue;
      notified.add(key);
      if (!config.muted && Notification.isSupported()) {
        const notification = new Notification({ title: `${session.status === 'done' ? '✓ Finished' : 'Needs you'} · ${session.title}`, body: session.detail, silent: !config.sound });
        notification.on('click', () => { show(); launch(session); });
        notification.show();
        latestNotification = notification;
      }
      if (session.status !== 'done') window.flashFrame(true);
    }
    notified = new Set([...notified].filter((key) => liveAttention.has(key)));
    tray?.setToolTip(`Perch · ${liveAttention.size} need attention`);
    send();
  } finally { polling = false; }
}

function demoSessions() {
  const now = Date.now();
  return [
    { id: 'ses_demo1', title: 'Ship the new dashboard', directory: '/home/you/code/dashboard', status: 'permission', detail: 'shell: npm run deploy:preview', pending: [{ id: 'p1', kind: 'permission', save: ['npm run deploy:*'], body: 'npm run deploy:preview' }], updatedAt: now - 24000,
      activity: [{ id: 'a1', name: 'edit', state: 'complete', diff: '--- src/dashboard.ts\n+++ src/dashboard.ts\n-const ready = false;\n+const ready = true;' }] },
    { id: 'ses_demo4', title: 'Choose a release strategy', directory: '/home/you/code/api', status: 'question', detail: 'How should we ship this?', pending: [{ id: 'q1', kind: 'question', form: { fields: [
      { key: 'strategy', type: 'string', title: 'Release strategy', required: true, options: [{ value: 'canary', label: 'Canary (Recommended)' }, { value: 'all', label: 'All at once' }] },
      { key: 'checks', type: 'multiselect', title: 'Extra checks', options: [{ value: 'smoke', label: 'Smoke tests' }, { value: 'load', label: 'Load tests' }], custom: true },
    ] } }], updatedAt: now - 12000 },
    { id: 'ses_demo2', title: 'Refactor authentication', directory: '/home/you/code/api', status: 'working', detail: 'Using apply_patch', pending: [], updatedAt: now - 85000 },
    { id: 'ses_demo3', title: 'Fix the flaky tests', directory: '/home/you/code/design-system', status: 'done', detail: 'Finished · ready for you', pending: [], updatedAt: now - 180000 },
  ].map((s) => ({ ...s, key: s.id, distro: 'Ubuntu', revision: 1 }));
}

// Reuse an existing installation's data/lock directory across the branding
// change. Respect custom userData paths (including isolated smoke-test runs).
const defaultData = path.join(app.getPath('appData'), app.getName());
if (app.getPath('userData') === defaultData && !existsSync(defaultData)) {
  const legacyData = ['OpenCode Huddle', 'opencode-huddle'].map((name) => path.join(app.getPath('appData'), name)).find(existsSync);
  if (legacyData) app.setPath('userData', legacyData);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => window && show());
  app.whenReady().then(async () => {
    app.setAppUserModelId('dev.opencode.huddle');
    state = await import('../shared/state.mjs');
    bridge = await import('../shared/bridge.mjs');
    configPath = path.join(app.getPath('userData'), 'settings.json');
    const defaults = { muted: false, sound: true, alwaysOnTop: true, collapsed: false, showSubagents: false, launchAtLogin: false, folders: [] };
    try { config = { ...defaults, ...JSON.parse(await fs.readFile(configPath, 'utf8')) }; }
    catch { config = defaults; }
    if (!Array.isArray(config.folders)) config.folders = [];
    if (config.launchAtLogin && process.platform === 'win32') app.setLoginItemSettings({ openAtLogin: true });
    const area = screen.getPrimaryDisplay().workArea;
    const bounds = config.bounds || { x: area.x + area.width - 416, y: area.y + area.height - 600 };
    const visible = screen.getAllDisplays().some(({ workArea: a }) => bounds.x >= a.x && bounds.x + 100 < a.x + a.width && bounds.y >= a.y && bounds.y + 48 < a.y + a.height);
    window = new BrowserWindow({
      width: 388, height: config.collapsed ? 76 : 540, minWidth: 350, minHeight: 76,
      ...(visible ? { x: bounds.x, y: bounds.y } : {}), frame: false, transparent: true,
      alwaysOnTop: config.alwaysOnTop, skipTaskbar: true, resizable: true, show: false,
      icon, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.on('close', (event) => { if (!quitting) { event.preventDefault(); window.hide(); } });
    window.on('focus', () => window.flashFrame(false));
    let boundsTimer;
    window.on('move', () => {
      clearTimeout(boundsTimer);
      boundsTimer = setTimeout(() => { config.bounds = window.getBounds(); void save().catch(() => {}); }, 500);
    });
    tray = new Tray(icon);
    tray.setToolTip('Perch');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show Perch', click: show },
      { label: 'Refresh WSL connections', click: async () => { await discover(); await poll(); } },
      { type: 'separator' }, { label: 'Quit', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('click', show);
    ipcMain.handle('get-state', () => snapshot());
    ipcMain.handle('action', async (_event, action, payload) => {
      if (action === 'reply') {
        const session = current.find((s) => s.key === payload?.key);
        const request = session?.pending?.find((r) => r.id === payload?.requestID);
        if (!request) return { ok: false, error: 'Request is no longer pending. Refresh the widget.' };
        try {
          if (payload.decision === 'always') {
            if (!request.save?.length) throw new Error('Saved approval is not available');
            const confirmation = await dialog.showMessageBox(window, { type: 'warning', buttons: ['Cancel', 'Always allow'], defaultId: 0, cancelId: 0,
              message: 'Save this permission in OpenCode?', detail: `Future requests matching these patterns may run without asking:\n\n${request.save.join('\n')}` });
            if (confirmation.response !== 1) return { ok: false, error: 'Saved approval cancelled. You can still allow once.' };
          }
          if (demo) {
            session.pending = session.pending.filter((r) => r.id !== request.id);
            session.status = session.pending[0]?.kind || 'working';
            session.detail = session.pending[0]?.detail || 'Demo reply accepted · working on it';
            session.revision++;
          } else {
            if (Date.now() - session._seenAt > 45000) throw new Error('WSL connection is stale');
            await bridge.sendReply(session._source, session._route, { sessionID: session.id, requestID: request.id,
              decision: payload.decision, answer: payload.answer });
            await poll();
          }
          send();
          return { ok: true };
        } catch (error) { return { ok: false, error: error.message }; }
      }
      if (action === 'hide') window.hide();
      if (action === 'open') { const session = current.find((s) => s.key === payload); if (session) launch(session); }
      if (action === 'refresh') { await discover(); await poll(); }
      if (action === 'folder') {
        const result = await dialog.showOpenDialog(window, { title: 'Select Perch WSL status folder', properties: ['openDirectory'] });
        if (!result.canceled) config.folders.push({ path: result.filePaths[0], distro: '' });
      }
      if (action === 'remove-folder' && Number.isInteger(payload)) config.folders.splice(payload, 1);
      if (action === 'setting' && ['muted', 'sound', 'alwaysOnTop', 'collapsed', 'showSubagents', 'launchAtLogin'].includes(payload?.key) && typeof payload.value === 'boolean') {
        config[payload.key] = payload.value;
        window.setAlwaysOnTop(config.alwaysOnTop);
        if (payload.key === 'collapsed') window.setSize(window.getSize()[0], config.collapsed ? 76 : 540);
        if (payload.key === 'launchAtLogin' && process.platform === 'win32') app.setLoginItemSettings({ openAtLogin: config.launchAtLogin });
      }
      await save();
      send();
      return snapshot();
    });
    if (demo) current = demoSessions();
    await window.loadFile(path.join(__dirname, 'index.html'));
    window.show();
    await discover();
    await poll();
    timer = setInterval(() => { void poll(); }, 1500);
    const discoveryTimer = setInterval(() => { void discover(); }, 30000);
    app.on('before-quit', () => { quitting = true; clearInterval(timer); clearInterval(discoveryTimer); latestNotification?.close(); });
  });
}
