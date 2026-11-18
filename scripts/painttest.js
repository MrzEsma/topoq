// Click-delivery matrix: three overlay windows, different transparency/focus
// combos, all with event probes. Positions chosen in DIP; physical = DIP*1.25.
// Run: npx electron scripts/painttest.js
'use strict';
const { app, BrowserWindow } = require('electron');
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const GetWindowLongPtrW = user32.func('int64_t GetWindowLongPtrW(intptr_t hWnd, int nIndex)');
const SetWindowLongPtrW = user32.func('int64_t SetWindowLongPtrW(intptr_t hWnd, int nIndex, int64_t dwNewLong)');

function makeNonActivating(win) {
  try {
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0);
    const style = GetWindowLongPtrW(hwnd, -20);
    SetWindowLongPtrW(hwnd, -20, style | 0x08000000);
  } catch (e) { console.error('noact fail', e.message); }
}

const CASES = [
  // dip x=200 -> physical center (300, 507)
  { name: 'X-transparent-focus', x: 200, transparent: true, focusable: true, noactivate: false, color: '255,60,60' },
  // dip x=420 -> physical center (575, 507)
  { name: 'Y-transparent-noact', x: 420, transparent: true, focusable: true, noactivate: true, color: '60,220,80' },
  // dip x=640 -> physical center (850, 507)
  { name: 'Z-opaque-noact', x: 640, transparent: false, focusable: true, noactivate: true, color: '60,120,255' },
];

app.whenReady().then(() => {
  for (const c of CASES) {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;width:100%;height:100%;background:${c.transparent ? 'transparent' : '#222'};overflow:hidden}
      #dot{width:100%;height:100%;border-radius:50%;background:rgb(${c.color});cursor:pointer}
      </style></head><body><div id="dot"></div>
      <script>window.__evts=[];['pointerdown','pointerup','mousedown','click'].forEach(t=>window.addEventListener(t,e=>{window.__evts.push(t);e.preventDefault()},true));</script>
      </body></html>`;
    const win = new BrowserWindow({
      width: 80, height: 80, x: c.x, y: 366,
      frame: false, transparent: c.transparent, resizable: false,
      skipTaskbar: true, alwaysOnTop: true, focusable: true,
      hasShadow: false, show: false,
      webPreferences: { contextIsolation: true },
    });
    if (c.noactivate) makeNonActivating(win);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    win.once('ready-to-show', () => win.showInactive());
    global['w_' + c.name] = win;
  }
  console.log('cases up. dip positions:', CASES.map((c) => `${c.name}=${c.x},366`).join(' '));
});
