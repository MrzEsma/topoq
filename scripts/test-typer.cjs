// Dry-run test for the typing engine: types a Persian sentence via SendInput
// into whatever currently has keyboard focus, then corrects it — proving both
// unicode injection and backspace-based correction work outside Electron.
//
// Usage: focus a text field (e.g. Notepad) in another window, then run:
//   node scripts/test-typer.cjs
'use strict';

const { execFileSync } = require('node:child_process');
const { Typer } = require('../typer');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // Self-contained: ensure Notepad exists, bring it to the foreground, and
  // VERIFY the foreground window is really Notepad before typing — so the
  // injected keystrokes can never land in some other window by accident.
  // NOTE: execFileSync (no cmd.exe shell) — nested quotes through cmd would
  // mangle PowerShell pipes.
  const ps = (cmd) => execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', cmd],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim();

  const findNotepad = () => {
    try {
      return ps("$p = Get-Process notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 -ExpandProperty Id");
    } catch {
      return '';
    }
  };
  let notepadPid = findNotepad();
  if (!notepadPid) {
    ps('Start-Process "$env:WINDIR\\System32\\notepad.exe"');
    for (let i = 0; i < 12 && !notepadPid; i++) {
      await sleep(500);
      notepadPid = findNotepad();
    }
  }
  if (!notepadPid) throw new Error('could not start notepad (is it installed?)');
  console.log('notepad pid:', notepadPid);
  ps(`(New-Object -ComObject WScript.Shell).AppActivate(${notepadPid}) | Out-Null`);
  await sleep(500);

  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const GetForegroundWindow = user32.func('intptr_t GetForegroundWindow()');
  const GetWindowThreadProcessId = user32.func('uint32_t GetWindowThreadProcessId(intptr_t, uint32_t *lpdwProcessId)');
  const pidPtr = koffi.alloc('uint32_t', 1);
  GetWindowThreadProcessId(GetForegroundWindow(), pidPtr);
  const fgPid = koffi.decode(pidPtr, 'uint32_t');
  if (String(fgPid) !== String(notepadPid)) {
    throw new Error(`foreground window is pid ${fgPid}, not notepad (${notepadPid}) — aborting to avoid typing into the wrong window`);
  }
  console.log('foreground confirmed = notepad. typing...');

  const typer = new Typer();
  const steps = ['سلام دنی', 'سلام دنیا این ی', 'سلام دنیا این یک تست است'];
  for (const s of steps) {
    typer.syncTo(s);
    console.log('synced to:', JSON.stringify(s));
    await sleep(700);
  }
  console.log('done.');
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
