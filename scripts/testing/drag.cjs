'use strict';

// DPI-aware real mouse drag used by drag-e2e.cjs.
// Coordinates are physical screen pixels.
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
user32.func('int SetProcessDPIAware()')();
const SetCursorPos = user32.func('int SetCursorPos(int, int)');

const MOUSEINPUT = koffi.struct('DragMI', {
  dx: 'int32_t', dy: 'int32_t', mouseData: 'uint32_t', dwFlags: 'uint32_t',
  time: 'uint32_t', dwExtraInfo: 'uintptr_t',
});
const KEYBD = koffi.struct('DragKI', {
  wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t',
  time: 'uint32_t', dwExtraInfo: 'uintptr_t',
});
const HARDWARE = koffi.struct('DragHW', { uMsg: 'uint32_t', wParamL: 'uint16_t', wParamH: 'uint16_t' });
const INPUT_UNION = koffi.union('DragUnion', { mi: MOUSEINPUT, ki: KEYBD, hi: HARDWARE });
const INPUT = koffi.struct('DragInput', { type: 'uint32_t', u: INPUT_UNION });
const SendInput = user32.func('uint32_t SendInput(uint32_t, DragInput*, int)');

const [startX, startY, endX, endY] = process.argv.slice(2, 6).map(Number);
const steps = Number(process.argv[6] || 36);
if (![startX, startY, endX, endY, steps].every(Number.isFinite)) {
  console.error('usage: node drag.cjs <startX> <startY> <endX> <endY> [steps]');
  process.exit(1);
}

function mouse(flags) {
  const input = { type: 0, u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } };
  SendInput(1, [input], koffi.sizeof(INPUT));
}

SetCursorPos(Math.round(startX), Math.round(startY));
setTimeout(() => {
  mouse(0x0002);
  let step = 0;
  const timer = setInterval(() => {
    step += 1;
    const progress = step / steps;
    SetCursorPos(
      Math.round(startX + (endX - startX) * progress),
      Math.round(startY + (endY - startY) * progress)
    );
    if (step >= steps) {
      clearInterval(timer);
      setTimeout(() => {
        mouse(0x0004);
        process.exit(0);
      }, 50);
    }
  }, 16);
}, 100);
