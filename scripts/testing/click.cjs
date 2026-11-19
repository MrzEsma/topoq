'use strict';
// DPI-aware REAL click at physical screen coordinates (SetCursorPos +
// SendInput LEFTDOWN/UP). Use for driving the floating button from tests.
//   node scripts/testing/click.cjs <physX> <physY>
// Physical coords = Electron DIP * scale factor (1.25 on this machine).
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
user32.func('int SetProcessDPIAware()')(); // CRITICAL on this 125% display
const SetCursorPos = user32.func('int SetCursorPos(int, int)');

const MOUSEINPUT = koffi.struct('MI', { dx: 'int32_t', dy: 'int32_t', mouseData: 'uint32_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t' });
const KEYBD = koffi.struct('KI', { wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t' });
const HW = koffi.struct('HW', { uMsg: 'uint32_t', wParamL: 'uint16_t', wParamH: 'uint16_t' });
const U = koffi.union('UU', { mi: MOUSEINPUT, ki: KEYBD, hi: HW });
const I = koffi.struct('II', { type: 'uint32_t', u: U });
const SendInput = user32.func('uint32_t SendInput(uint32_t, II*, int)');

const x = Number(process.argv[2]);
const y = Number(process.argv[3]);
if (!Number.isFinite(x) || !Number.isFinite(y)) {
  console.error('usage: node click.cjs <physX> <physY>');
  process.exit(1);
}
SetCursorPos(x, y);
setTimeout(() => {
  const down = { type: 0, u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: 0x0002, time: 0, dwExtraInfo: 0 } } };
  SendInput(1, [down], koffi.sizeof(I));
  setTimeout(() => {
    const up = { type: 0, u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: 0x0004, time: 0, dwExtraInfo: 0 } } };
    SendInput(1, [up], koffi.sizeof(I));
    console.log(`clicked (${x},${y})`);
    process.exit(0);
  }, 60);
}, 80);
