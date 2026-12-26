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
const koffi = require('koffi');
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
const ENGINE_WASM_PATHS = {
  legacy: path.join(APP_DIR, 'assets', 'shenava', 'tinyasr.wasm'),
  v10: path.join(APP_DIR, 'assets', 'shenava', 'tinyasr-v10.wasm'),
};
const ENGINE_VAD_PATH = path.join(APP_DIR, 'assets', 'shenava', 'silero_vad.onnx');
const ENGINE_MODELS = {
  'shenava-rizeh-v1.5': {
    id: 'shenava-rizeh-v1.5',
    name: 'Shenava Rizeh v1.5',
    path: path.join(APP_DIR, 'assets', 'shenava', 'shenava-rizeh-v1.5.tzf'),
    languages: ['fa', 'en'],
    engineApi: 'legacy',
  },
  'shenava-rizeh-v1.6': {
    id: 'shenava-rizeh-v1.6',
    name: 'Shenava Rizeh v1.6',
    path: path.join(APP_DIR, 'assets', 'shenava', 'shenava-rizeh-v1.6.tzf'),
    languages: ['fa', 'en'],
    engineApi: 'legacy',
  },
  'tinyasr-fa': {
    id: 'tinyasr-fa',
    name: 'TinyASR Persian (Telegram)',
    path: path.join(APP_DIR, 'assets', 'shenava', 'tinyasr-fa.tzf'),
    languages: ['fa'],
    engineApi: 'v10',
  },
};
const DEFAULT_MODEL_ID = 'shenava-rizeh-v1.6';
const BUTTON_SIZE = 40; // compact — must stay unobtrusive; no size/glow animations in button.html

// Pin userData to a stable folder regardless of the executable name
// (Electron derives it from package.json "name" in dev).
app.setAppUserModelId('ir.raitop.topoq');
app.setPath('userData', path.join(app.getPath('appData'), 'VoiceTyper'));
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

const DEFAULT_CONFIG = {
  languageHints: ['fa'],
  modelId: DEFAULT_MODEL_ID,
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
let engineReady = false;
let startRequested = false;
let stopping = false;
let stopResolve = null;
const engineAssets = new Map();
const typer = new Typer();
let state = 'idle'; // idle | connecting | recording | error
let lastStateMsg = '';
let lastApplyAt = 0;
let pendingTarget = null;
let pendingTimer = null;
let dragging = false;
let dragSafety = null;
let dragOrigin = null;
let lastDragPosition = null;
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
  if (!ENGINE_MODELS[merged.modelId]) merged.modelId = DEFAULT_MODEL_ID;
  delete merged.apiKey;
  delete merged.model;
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
  if (dragging || !buttonWin || buttonWin.isDestroyed()) return;
  const [w, h] = buttonWin.getContentSize();
  if (w !== BUTTON_SIZE || h !== BUTTON_SIZE) {
    const [x, y] = buttonWin.getPosition();
    buttonWin.setBounds({ x, y, width: BUTTON_SIZE, height: BUTTON_SIZE });
    console.log(`[vt] size pinned ${w}x${h} -> ${BUTTON_SIZE}x${BUTTON_SIZE} (${why})`);
  }
}

function saveButtonPosition(delay = 500) {
  clearTimeout(savePosTimer);
  savePosTimer = setTimeout(() => {
    if (!buttonWin || buttonWin.isDestroyed()) return;
    const [x, y] = buttonWin.getPosition();
    config.buttonPos = { x, y };
    saveConfig();
  }, delay);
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
  buttonWin.webContents.on('did-start-loading', () => { engineReady = false; });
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
    if (!dragging) saveButtonPosition();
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
    height: 430,
    title: 'تنظیمات تپق',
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

function selectedModel() {
  return ENGINE_MODELS[config.modelId] || ENGINE_MODELS[DEFAULT_MODEL_ID];
}

function selectedLanguageHints() {
  const supported = selectedModel().languages;
  const selected = config.languageHints.filter((language) => supported.includes(language));
  return selected.length ? selected : [supported[0]];
}

function modelMenuTemplate() {
  return Object.values(ENGINE_MODELS).map((model) => ({
    label: model.name,
    type: 'radio',
    checked: config.modelId === model.id,
    click: () => { void selectModel(model.id); },
  }));
}

async function selectModel(modelId) {
  if (!ENGINE_MODELS[modelId] || modelId === config.modelId) return;
  if (stopping) {
    const deadline = Date.now() + 8500;
    while (stopping && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  if (state === 'connecting' || state === 'recording') await stopRecording();
  config.modelId = modelId;
  saveConfig();
  engineReady = false;
  startRequested = false;
  setState('idle');
  if (buttonWin && !buttonWin.isDestroyed()) buttonWin.webContents.reload();
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('settings:model-changed', modelId);
  }
  rebuildTrayMenu();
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
  if ((!stopping && state !== 'recording') || !session) return;
  const now = Date.now();
  const apply = (t) => {
    try {
      typer.syncTo(t);
      if (process.env.VT_DEBUG_ASR) console.log(`[vt-typer] typed up to ${t.length} chars (final=${hasFinal}): "${t.slice(-40)}"`);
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
  startRequested = true;
  setState('connecting');
  if (engineReady && buttonWin && !buttonWin.isDestroyed()) {
    buttonWin.webContents.send('vt:mic-start', selectedLanguageHints());
  }
}

async function stopRecording() {
  if (stopping) return;
  startRequested = false;
  clearTimeout(pendingTimer);
  pendingTarget = null;
  if (!session) {
    if (buttonWin && !buttonWin.isDestroyed()) buttonWin.webContents.send('vt:mic-stop');
    setState('idle');
    return;
  }
  stopping = true;
  setState('connecting', 'در حال نهایی‌سازی متن…');
  const activeSession = session;
  const stopped = new Promise((resolve) => { stopResolve = resolve; });
  if (buttonWin && !buttonWin.isDestroyed()) buttonWin.webContents.send('vt:mic-stop');
  await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 8000))]);
  stopResolve = null;
  try { typer.syncTo(activeSession.text); } catch (err) { console.error('[vt] final sync failed:', err.message); }
  session = null;
  stopping = false;
  setState('idle');
}

/* ----------------------------------------------------------------- tray */

function rebuildTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'بازنشانی جای دکمه شناور', click: () => resetButtonPosition() },
    { label: 'تنظیمات', click: () => openSettings() },
    { label: 'مدل تشخیص گفتار', submenu: modelMenuTemplate() },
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
}

function createTray() {
  const icon = nativeImage.createFromPath(ICON_PATH);
  tray = new Tray(icon);
  tray.setToolTip('تپق — کلیک روی دکمه: شروع/توقف تایپ صوتی');
  rebuildTrayMenu();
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
    languageHints: config.languageHints,
    autostart: config.autostart,
    modelId: config.modelId,
    modelName: selectedModel().name,
    models: Object.values(ENGINE_MODELS).map(({ id, name, languages }) => ({ id, name, languages })),
    offline: true,
  }));

  ipcMain.handle('cfg:save', async (_e, patch) => {
    if (Array.isArray(patch.languageHints) && patch.languageHints.length > 0) {
      config.languageHints = patch.languageHints.filter((l) => typeof l === 'string' && l);
    }
    const nextModelId = ENGINE_MODELS[patch.modelId] ? patch.modelId : config.modelId;
    if (nextModelId !== config.modelId) {
      await selectModel(nextModelId);
      return { ok: true, modelId: config.modelId };
    }
    saveConfig();
    return { ok: true, modelId: config.modelId };
  });

  ipcMain.handle('vt:engine-assets', () => {
    const model = selectedModel();
    if (!engineAssets.has(model.id)) {
      engineAssets.set(model.id, {
        wasm: fs.readFileSync(ENGINE_WASM_PATHS[model.engineApi]),
        vad: fs.readFileSync(ENGINE_VAD_PATH),
        model: fs.readFileSync(model.path),
        modelId: model.id,
        modelName: model.name,
        engineApi: model.engineApi,
      });
    }
    return engineAssets.get(model.id);
  });

  ipcMain.on('vt:engine-ready', (_event, modelId) => {
    if (modelId !== config.modelId) return;
    engineReady = true;
    console.log(`[topoq] ${selectedModel().name} ready`);
    if (startRequested && state === 'connecting' && buttonWin && !buttonWin.isDestroyed()) {
      buttonWin.webContents.send('vt:mic-start', selectedLanguageHints());
    }
  });

  ipcMain.on('vt:recording-started', () => {
    if (!startRequested || state !== 'connecting') {
      if (buttonWin && !buttonWin.isDestroyed()) buttonWin.webContents.send('vt:mic-stop');
      return;
    }
    session = { text: '' };
    typer.begin();
    lastApplyAt = Date.now();
    setState('recording');
  });

  ipcMain.on('vt:transcript', (_event, payload) => {
    if (!session || typeof payload?.text !== 'string') return;
    session.text = payload.text;
    applyTranscript(payload.text, Boolean(payload.hasFinal));
  });

  ipcMain.on('vt:recording-stopped', (_event, text) => {
    if (session && typeof text === 'string') session.text = text;
    if (stopResolve) stopResolve();
  });

  ipcMain.on('vt:engine-error', (_event, message) => {
    console.error('[vt] Shenava error:', message);
    startRequested = false;
    stopping = false;
    session = null;
    if (stopResolve) stopResolve();
    stopResolve = null;
    setState('error', message);
    notify('تپق — خطا', message);
    setTimeout(() => { if (state === 'error') setState('idle'); }, 2500);
  });

  ipcMain.on('vt:toggle', () => {
    if (state === 'recording' || state === 'connecting') void stopRecording();
    else void startRecording();
  });

  ipcMain.on('vt:drag-start', () => {
    if (!buttonWin || buttonWin.isDestroyed()) return;
    dragging = true;
    dragOrigin = buttonWin.getPosition();
    lastDragPosition = dragOrigin;
    clearTimeout(savePosTimer);
    // safety: a lost pointerup would leave the drag active forever
    clearTimeout(dragSafety);
    dragSafety = setTimeout(() => {
      dragging = false;
      lastDragPosition = null;
      saveButtonPosition(0);
    }, 30000);
  });

  // Position updates come from renderer pointer deltas. Mouse uses absolute
  // screen coordinates; touch reconstructs them from window + client coords
  // because Chromium misreports touch screenX/screenY on this Windows device.
  ipcMain.on('vt:drag-move', (_e, dx, dy) => {
    if (!dragging || !buttonWin || buttonWin.isDestroyed()) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const clamped = clampToWorkArea(
      Math.round(dragOrigin[0] + dx),
      Math.round(dragOrigin[1] + dy),
      screen.getPrimaryDisplay().workArea
    );
    if (lastDragPosition && clamped.x === lastDragPosition[0] && clamped.y === lastDragPosition[1]) return;
    lastDragPosition = [clamped.x, clamped.y];
    // setBounds (not setPosition): repositioning frameless windows on Windows
    // can grow them a few px per call — pin width/height explicitly so it can
    // never accumulate. Position is clamped so the button can never leave
    // the screen.
    buttonWin.setBounds({ x: clamped.x, y: clamped.y, width: BUTTON_SIZE, height: BUTTON_SIZE });
  });

  ipcMain.on('vt:drag-end', () => {
    dragging = false;
    lastDragPosition = null;
    clearTimeout(dragSafety);
    saveButtonPosition(0);
    // the growth bug fires its last shot right after a drag ends — pin twice
    setTimeout(() => pinButtonSize('post-drag'), 80);
    setTimeout(() => pinButtonSize('post-drag-late'), 600);
  });

  ipcMain.on('vt:context-menu', () => {
    const menu = Menu.buildFromTemplate([
      { label: 'بازنشانی جای دکمه', click: () => resetButtonPosition() },
      { label: 'تنظیمات', click: () => openSettings() },
      { label: 'مدل تشخیص گفتار', submenu: modelMenuTemplate() },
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

    saveConfig();
  });

  app.on('before-quit', () => {
    if (buttonWin && !buttonWin.isDestroyed()) buttonWin.webContents.send('vt:mic-stop');
  });

  app.on('window-all-closed', () => {
    // Keep running as a tray app; quit via tray/button menu.
  });
}
