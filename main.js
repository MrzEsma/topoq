'use strict';

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  nativeImage,
  Notification,
  screen,
  session: electronSession,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const koffi = require('koffi');
const { getTemporaryApiKey, validateKey, SonioxRealtimeSession } = require('./soniox');
const { Typer } = require('./typer');

// Electron's `focusable: false` on Windows breaks mouse input delivery.
// Instead we keep the window focusable (input works) and add the Win32
// WS_EX_NOACTIVATE style ourselves: clicking the button never activates it,
// so keyboard focus stays in the app the user is dictating into.
const user32 = koffi.load('user32.dll');
const GetWindowLongPtrW = user32.func('int64_t GetWindowLongPtrW(intptr_t hWnd, int nIndex)');
const SetWindowLongPtrW = user32.func('int64_t SetWindowLongPtrW(intptr_t hWnd, int nIndex, int64_t dwNewLong)');
const GWL_EXSTYLE = -20;
const WS_EX_NOACTIVATE = 0x08000000;

function makeNonActivating(win) {
  try {
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0);
    const style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | WS_EX_NOACTIVATE);
  } catch (err) {
    console.error('[vt] WS_EX_NOACTIVATE failed:', err.message);
  }
}

const APP_DIR = __dirname;
const ICON_PATH = path.join(APP_DIR, 'assets', 'icon.png');
const BUTTON_SIZE = 40; // compact — must stay unobtrusive; no size/glow animations in button.html

// Pin userData to a stable folder regardless of the executable name
// (Electron derives it from package.json "name" in dev).
app.setAppUserModelId('ir.raitop.voicetyper');
app.setPath('userData', path.join(app.getPath('appData'), 'VoiceTyper'));
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');
// Same convention as the CloudCLI soniox plugin — reuse its key if present.
const PLUGIN_CONFIG_FALLBACK = path.join(os.homedir(), '.claude-code-ui', 'soniox-config.json');

const DEFAULT_CONFIG = {
  apiKey: '',
  languageHints: ['fa'],
  model: 'stt-rt-v5',
  updateIntervalMs: 250,
  autostart: false,
  buttonPos: null,
  buttonHidden: false,
};

let config = loadConfig();
let buttonWin = null;
let settingsWin = null;
let tray = null;
let session = null;
const typer = new Typer();
let state = 'idle'; // idle | connecting | recording | error
let lastStateMsg = '';
let lastApplyAt = 0;
let pendingTarget = null;
let pendingTimer = null;
let dragging = false;
let dragSafety = null;
let dragOrigin = null;
let savePosTimer = null;

function loadConfig() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch { /* first run */ }
  const merged = { ...DEFAULT_CONFIG, ...cfg };
  if (!Array.isArray(merged.languageHints) || merged.languageHints.length === 0) {
    merged.languageHints = ['fa'];
  }
  // Fallback: pick up a locally configured CloudCLI soniox key.
  if (!merged.apiKey) {
    try {
      const pluginCfg = JSON.parse(fs.readFileSync(PLUGIN_CONFIG_FALLBACK, 'utf8'));
      if (pluginCfg.apiKey && !pluginCfg.managed) merged.apiKey = pluginCfg.apiKey;
    } catch { /* not configured */ }
  }
  return merged;
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    const tmp = `${CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`);
    fs.renameSync(tmp, CONFIG_PATH);
  } catch (err) {
    console.error('config save failed:', err.message);
  }
}

function notify(title, body) {
  try {
    new Notification({ title, body, icon: nativeImage.createFromPath(ICON_PATH) }).show();
  } catch { /* notifications may be disabled */ }
}

/* ---------------------------------------------------------------- button */

function clampToWorkArea(x, y, workArea) {
  const margin = 6; // keep at least this much of the button inside the screen
  return {
    x: Math.min(Math.max(x, workArea.x + margin), workArea.x + workArea.width - BUTTON_SIZE - margin),
    y: Math.min(Math.max(y, workArea.y + margin), workArea.y + workArea.height - BUTTON_SIZE - margin),
  };
}

function pinButtonSize(why) {
  if (!buttonWin || buttonWin.isDestroyed()) return;
  const [w, h] = buttonWin.getContentSize();
  if (w !== BUTTON_SIZE || h !== BUTTON_SIZE) {
    const [x, y] = buttonWin.getPosition();
    buttonWin.setBounds({ x, y, width: BUTTON_SIZE, height: BUTTON_SIZE });
    console.log(`[vt] size pinned ${w}x${h} -> ${BUTTON_SIZE}x${BUTTON_SIZE} (${why})`);
  }
}

function defaultButtonPos() {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: workArea.x + workArea.width - BUTTON_SIZE - 40,
    y: workArea.y + Math.round(workArea.height * 0.45),
  };
}

function resetButtonPosition() {
  if (!buttonWin || buttonWin.isDestroyed()) return;
  const p = clampToWorkArea(defaultButtonPos().x, defaultButtonPos().y, screen.getPrimaryDisplay().workArea);
  buttonWin.setBounds({ x: p.x, y: p.y, width: BUTTON_SIZE, height: BUTTON_SIZE });
  config.buttonPos = p;
  saveConfig();
  buttonWin.showInactive();
}

function createButtonWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const wanted = config.buttonPos || defaultButtonPos();
  // Never restore an off-screen position — a lost button is unrecoverable UI.
  const pos = clampToWorkArea(wanted.x, wanted.y, workArea);
  buttonWin = new BrowserWindow({
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    x: pos.x,
    y: pos.y,
    frame: false,
    // OPAQUE on purpose: transparent windows on this machine intermittently
    // stop delivering mouse input at the Chromium HWND->renderer hop (clicks
    // pass through while painted). An opaque rounded-square button has none
    // of the layered-window input/compositing paths — input is always solid.
    transparent: false,
    backgroundColor: '#5f4fd6',
    thickFrame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true, // must stay focusable for mouse input on Windows; see makeNonActivating()
    hasShadow: false,
    show: false,
    useContentSize: true,
    webPreferences: {
      preload: path.join(APP_DIR, 'button-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  makeNonActivating(buttonWin);
  // Watchdog: transparent frameless windows on Windows GROW (mostly in height)
  // on reposition (Electron bug family). Correct ANY drift ≥1px, and also poll
  // periodically — growth can settle in after the resize events stop flowing.
  buttonWin.on('resize', () => pinButtonSize('resize-event'));
  buttonWin._pinTimer = setInterval(() => pinButtonSize('poll'), 250);
  buttonWin.on('closed', () => clearInterval(buttonWin._pinTimer));
  buttonWin.setAlwaysOnTop(true, 'screen-saver');
  buttonWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  buttonWin.loadFile(path.join(APP_DIR, 'button.html'));
  buttonWin.once('ready-to-show', () => {
    if (!config.buttonHidden) buttonWin.showInactive();
  });
  buttonWin.on('moved', () => {
    clearTimeout(savePosTimer);
    savePosTimer = setTimeout(() => {
      if (!buttonWin || buttonWin.isDestroyed()) return;
      const [x, y] = buttonWin.getPosition();
      config.buttonPos = { x, y };
      saveConfig();
    }, 500);
  });
  buttonWin.on('closed', () => { buttonWin = null; });
}

/* -------------------------------------------------------------- settings */

function openSettings(notice) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    if (notice) settingsWin.webContents.send('settings:notice', notice);
    return;
  }
  settingsWin = new BrowserWindow({
    width: 500,
    height: 580,
    title: 'تنظیمات تایپ صوتی',
    autoHideMenuBar: true,
    resizable: false,
    maximizable: false,
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(APP_DIR, 'settings-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  settingsWin.loadFile(path.join(APP_DIR, 'settings.html'));
  settingsWin.on('closed', () => { settingsWin = null; });
  if (notice) {
    settingsWin.webContents.once('did-finish-load', () => {
      settingsWin.webContents.send('settings:notice', notice);
    });
  }
}

/* ------------------------------------------------------------ recording */

function setState(next, message = '') {
  state = next;
  lastStateMsg = message;
  if (buttonWin && !buttonWin.isDestroyed()) {
    buttonWin.webContents.send('vt:state', next, message);
  }
}

function applyTranscript(text, hasFinal) {
  if (state !== 'recording' || !session) return;
  const now = Date.now();
  const apply = (t) => {
    try {
      typer.syncTo(t);
      if (process.env.VT_DEBUG_WS) console.log(`[vt-typer] typed up to ${t.length} chars (final=${hasFinal}): "${t.slice(-40)}"`);
    } catch (err) {
      console.error('[vt-typer] FAILED:', err.message);
    }
  };
  if (hasFinal || now - lastApplyAt >= config.updateIntervalMs) {
    pendingTarget = null;
    clearTimeout(pendingTimer);
    lastApplyAt = now;
    apply(text);
  } else {
    pendingTarget = text;
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      if (pendingTarget == null || state !== 'recording') return;
      lastApplyAt = Date.now();
      const target = pendingTarget;
      pendingTarget = null;
      apply(target);
    }, config.updateIntervalMs);
  }
}

async function startRecording() {
  if (state === 'connecting' || state === 'recording') return;
  if (!config.apiKey) {
    openSettings('برای شروع، کلید API سونیوکس را وارد کنید (console.soniox.com).');
    notify('تایپ صوتی', 'کلید API سونیوکس تنظیم نشده است — پنجره تنظیمات باز شد.');
    return;
  }
  setState('connecting');
  let opened = null;
  try {
    const tempKey = await getTemporaryApiKey(config.apiKey);
    opened = new SonioxRealtimeSession({
      tempKey,
      model: config.model,
      languageHints: config.languageHints,
    });
    opened.on('text', ({ text, hasFinal }) => applyTranscript(text, hasFinal));
    opened.on('error', (err) => {
      console.error('[vt] session error:', err.message);
      if (session === opened && (state === 'recording' || state === 'connecting')) {
        stopRecording();
        notify('تایپ صوتی — خطا', err.message);
      }
    });
    await opened.open();
    session = opened;
    typer.begin();
    lastApplyAt = Date.now();
    if (buttonWin && !buttonWin.isDestroyed()) buttonWin.webContents.send('vt:mic-start');
    setState('recording');
  } catch (err) {
    console.error('[vt] start failed:', err.message);
    if (opened) { try { opened.stop(0); } catch { /* ignore */ } }
    setState('error', err.message);
    notify('تایپ صوتی — خطا', err.message);
    setTimeout(() => { if (state === 'error') setState('idle'); }, 2500);
  }
}

async function stopRecording() {
  const s = session;
  session = null;
  clearTimeout(pendingTimer);
  pendingTarget = null;
  if (buttonWin && !buttonWin.isDestroyed()) buttonWin.webContents.send('vt:mic-stop');
  setState('idle');
  if (s) {
    // Best-effort final sync with whatever the server flushed before close.
    try { typer.syncTo(s.text); } catch (err) { console.error('[vt] final sync failed:', err.message); }
    try { await s.stop(); } catch { /* ignore */ }
  }
}

/* ----------------------------------------------------------------- tray */

function createTray() {
  const icon = nativeImage.createFromPath(ICON_PATH);
  tray = new Tray(icon);
  tray.setToolTip('تایپ صوتی — کلیک روی دکمه: شروع/توقف تایپ صوتی');
  const rebuild = () => {
    const menu = Menu.buildFromTemplate([
      { label: 'بازنشانی جای دکمه شناور', click: () => resetButtonPosition() },
      { label: 'تنظیمات', click: () => openSettings() },
      {
        label: 'نمایش دکمه شناور',
        type: 'checkbox',
        checked: !config.buttonHidden,
        click: (item) => {
          config.buttonHidden = !item.checked;
          saveConfig();
          if (item.checked && buttonWin && !buttonWin.isDestroyed()) buttonWin.showInactive();
          else if (!item.checked && buttonWin && !buttonWin.isDestroyed()) buttonWin.hide();
        },
      },
      {
        label: 'اجرای خودکار در استارتآپ ویندوز',
        type: 'checkbox',
        checked: config.autostart,
        click: (item) => {
          config.autostart = item.checked;
          saveConfig();
          applyAutostart(item.checked);
        },
      },
      { type: 'separator' },
      { label: 'خروج', click: () => app.quit() },
    ]);
    tray.setContextMenu(menu);
  };
  rebuild();
  // Plain tray click only ever SHOWS the button (never hides — hiding from
  // the tray is how users lose the button). Hiding stays in the context menu.
  tray.on('click', () => {
    if (buttonWin && !buttonWin.isDestroyed() && !buttonWin.isVisible()) buttonWin.showInactive();
  });
}

function applyAutostart(enabled) {
  try {
    if (enabled) {
      app.setLoginItemSettings({
        openAtLogin: true,
        path: process.execPath,
        args: [APP_DIR],
      });
    } else {
      app.setLoginItemSettings({ openAtLogin: false });
    }
  } catch (err) {
    console.error('autostart toggle failed:', err.message);
  }
}

/* ------------------------------------------------------------------ ipc */

function registerIpc() {
  ipcMain.handle('cfg:get', () => ({
    apiKeySet: Boolean(config.apiKey),
    apiKeyPreview: config.apiKey ? `${config.apiKey.slice(0, 5)}…${config.apiKey.slice(-3)}` : '',
    languageHints: config.languageHints,
    autostart: config.autostart,
  }));

  ipcMain.handle('cfg:save', (_e, patch) => {
    if (typeof patch.apiKey === 'string') {
      const key = patch.apiKey.trim();
      if (key) config.apiKey = key;
      else if (patch.clearApiKey) config.apiKey = '';
    }
    if (Array.isArray(patch.languageHints) && patch.languageHints.length > 0) {
      config.languageHints = patch.languageHints.filter((l) => typeof l === 'string' && l);
    }
    saveConfig();
    return { ok: true, apiKeySet: Boolean(config.apiKey) };
  });

  ipcMain.handle('cfg:test-key', async (_e, key) => {
    const master = (key || config.apiKey || '').trim();
    if (!master) throw new Error('کلیدی وارد نشده است.');
    const result = await validateKey(master);
    return result;
  });

  ipcMain.on('vt:toggle', () => {
    if (state === 'recording' || state === 'connecting') void stopRecording();
    else void startRecording();
  });

  ipcMain.on('vt:audio', (_e, chunk) => {
    if (session && state === 'recording') session.addAudio(chunk);
  });

  ipcMain.on('vt:drag-start', () => {
    if (!buttonWin || buttonWin.isDestroyed()) return;
    dragging = true;
    dragOrigin = buttonWin.getPosition();
    // safety: a lost pointerup would leave the drag active forever
    clearTimeout(dragSafety);
    dragSafety = setTimeout(() => { dragging = false; }, 30000);
  });

  // Position updates come from the RENDERER's pointer-event deltas — the OS
  // mouse cursor never moves during TOUCH input, so cursor-tracking drags
  // were touch-dead. Pointer-event deltas are mouse/touch/touchpad agnostic.
  ipcMain.on('vt:drag-move', (_e, dx, dy) => {
    if (!dragging || !buttonWin || buttonWin.isDestroyed()) return;
    const clamped = clampToWorkArea(
      dragOrigin[0] + dx,
      dragOrigin[1] + dy,
      screen.getPrimaryDisplay().workArea
    );
    // setBounds (not setPosition): repositioning frameless windows on Windows
    // can grow them a few px per call — pin width/height explicitly so it can
    // never accumulate. Position is clamped so the button can never leave
    // the screen.
    buttonWin.setBounds({ x: clamped.x, y: clamped.y, width: BUTTON_SIZE, height: BUTTON_SIZE });
  });

  ipcMain.on('vt:drag-end', () => {
    dragging = false;
    clearTimeout(dragSafety);
    // the growth bug fires its last shot right after a drag ends — pin twice
    setTimeout(() => pinButtonSize('post-drag'), 80);
    setTimeout(() => pinButtonSize('post-drag-late'), 600);
  });

  ipcMain.on('vt:context-menu', () => {
    const menu = Menu.buildFromTemplate([
      { label: 'بازنشانی جای دکمه', click: () => resetButtonPosition() },
      { label: 'تنظیمات', click: () => openSettings() },
      { type: 'separator' },
      { label: 'خروج', click: () => app.quit() },
    ]);
    menu.popup({ window: buttonWin || undefined });
  });
}

/* ----------------------------------------------------------------- boot */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => openSettings());

  app.whenReady().then(() => {
    // Electron asks before granting getUserMedia; we are the only consumer.
    electronSession.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media');
    });

    registerIpc();
    createButtonWindow();
    createTray();
    if (config.autostart) applyAutostart(true);

    if (!config.apiKey) {
      openSettings('خوش آمدید! برای شروع، کلید API سونیوکس را از console.soniox.com بگیرید و اینجا وارد کنید.');
    }
  });

  app.on('before-quit', async (event) => {
    if (session) {
      event.preventDefault();
      const s = session;
      session = null;
      try { await s.stop(200); } catch { /* ignore */ }
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    // Keep running as a tray app; quit via tray/button menu.
  });
}
