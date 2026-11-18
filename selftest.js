// Self-contained E2E test of the typing engine, run with:  npx electron selftest.js
//
// Opens a real window with a textarea, focuses it, drives the Typer through
// the same interim→final correction sequence a live Soniox session produces,
// then reads the textarea back and compares. Exits 0 on pass, 1 on fail.
'use strict';

const { app, BrowserWindow } = require('electron');
const koffi = require('koffi');
const { Typer } = require('./typer');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HTML = `<!DOCTYPE html><html lang="fa" dir="rtl"><head><meta charset="utf-8">
<title>VoiceTyper selftest</title>
<style>body{font-family:Tahoma,sans-serif;padding:24px;background:#f6f6fb}
textarea{width:100%;height:120px;font-size:20px;padding:10px;border:2px solid #7c6cf0;border-radius:8px}
#status{margin-top:12px;font-size:14px;color:#555}</style></head>
<body><h3>تست موتور تایپ — دست نزنید</h3>
<textarea id="ta" autofocus></textarea>
<div id="status">در حال تایپ...</div>
<script>setTimeout(()=>document.getElementById('ta').focus(),100)</script>
</body></html>`;

const user32 = koffi.load('user32.dll');
const GetForegroundWindow = user32.func('intptr_t GetForegroundWindow()');
const GetWindowThreadProcessId = user32.func('uint32_t GetWindowThreadProcessId(intptr_t, uint32_t *lpdwProcessId)');

function foregroundPid() {
  const pidPtr = koffi.alloc('uint32_t', 1);
  GetWindowThreadProcessId(GetForegroundWindow(), pidPtr);
  return koffi.decode(pidPtr, 'uint32_t');
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 640,
    height: 340,
    title: 'VoiceTyper selftest',
    show: false,
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(HTML));
  win.show();
  win.focus();
  win.focusOnWebView();
  await sleep(1200);

  const myPid = process.pid;
  if (foregroundPid() !== myPid) {
    console.error(`SELFTEST FAIL: foreground pid ${foregroundPid()} != electron pid ${myPid}`);
    app.exit(1);
    return;
  }

  const typer = new Typer();
  // mimic a live ASR stream: interim growth + wholesale replacement of the tail
  const steps = [
    'سلام دنی',
    'سلام دنیا ای',
    'سلام دنیا این ی',
    'سلام دنیا این یک ت',
    'سلام دنیا این یک تست است', // final
    'سلام دنیا این یک تست است و حالا اصلاح نهایی متن',
  ];
  for (const s of steps) {
    if (foregroundPid() !== myPid) {
      console.error(`SELFTEST FAIL: lost foreground at step ${JSON.stringify(s)} (fg=${foregroundPid()})`);
      app.exit(1);
      return;
    }
    typer.syncTo(s);
    process.stdout.write(`synced -> ${s}\n`);
    await sleep(600);
  }
  await sleep(400);

  const value = await win.webContents.executeJavaScript('document.getElementById("ta").value');
  const expected = steps[steps.length - 1];
  console.log('textarea value =', JSON.stringify(value));
  if (value === expected) {
    console.log('SELFTEST PASS ✓');
    app.exit(0);
  } else {
    console.log('SELFTEST FAIL: expected', JSON.stringify(expected));
    app.exit(1);
  }
}).catch((err) => {
  console.error('SELFTEST ERROR:', err);
  app.exit(1);
});
