'use strict';

/**
 * Typing engine — injects text into whatever window currently has keyboard focus
 * using Win32 SendInput with KEYEVENTF_UNICODE (works for Persian regardless of
 * the active keyboard layout). Corrections are done by sending VK_BACK for the
 * characters we ourselves injected earlier — never more than that, so text the
 * user typed before us is never destroyed.
 */

const koffi = require('koffi');

const user32 = koffi.load('user32.dll');

const KEYBDINPUT = koffi.struct('VT_KEYBDINPUT', {
  wVk: 'uint16_t',
  wScan: 'uint16_t',
  dwFlags: 'uint32_t',
  time: 'uint32_t',
  dwExtraInfo: 'uintptr_t',
});
// The union must be sized by its largest member (MOUSEINPUT, 32 bytes on x64),
// otherwise sizeof(INPUT) comes out 32 instead of 40 and SendInput rejects the cbSize.
const MOUSEINPUT = koffi.struct('VT_MOUSEINPUT', {
  dx: 'int32_t',
  dy: 'int32_t',
  mouseData: 'uint32_t',
  dwFlags: 'uint32_t',
  time: 'uint32_t',
  dwExtraInfo: 'uintptr_t',
});
const HARDWAREINPUT = koffi.struct('VT_HARDWAREINPUT', {
  uMsg: 'uint32_t',
  wParamL: 'uint16_t',
  wParamH: 'uint16_t',
});
const INPUTU = koffi.union('VT_INPUTU', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT });
const INPUT = koffi.struct('VT_INPUT', { type: 'uint32_t', u: INPUTU });

const SendInput = user32.func('uint32_t SendInput(uint32_t cInputs, VT_INPUT *pInputs, int cbSize)');
const INPUT_SIZE = koffi.sizeof(INPUT);

const INPUT_KEYBOARD = 1;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;
const VK_BACK = 0x08;

// Windows injects one UTF-16 code unit per UNICODE event; a code point outside
// the BMP must be sent as its surrogate pair.
function charToUnits(cp) {
  if (cp >= 0x10000) {
    cp -= 0x10000;
    return [0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)];
  }
  return [cp];
}

function key(vk, scan, flags) {
  return {
    type: INPUT_KEYBOARD,
    u: { ki: { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
  };
}

/**
 * Send a batch of INPUT events in a single atomic SendInput call.
 * Returns the number of events injected. Throws if injection was blocked
 * (typically UIPI: the focused window is running elevated).
 */
function sendEvents(events) {
  if (events.length === 0) return 0;
  const injected = SendInput(events.length, events, INPUT_SIZE);
  if (injected === 0) {
    throw new Error(
      'SendInput blocked — focused window is probably running as administrator (UIPI). ' +
        'Run VoiceTyper elevated or dictate into a non-elevated window.'
    );
  }
  if (injected !== events.length) {
    throw new Error(`SendInput partially blocked (${injected}/${events.length} events).`);
  }
  return injected;
}

/** Type `text` as unicode keystrokes, in chunks to keep each call atomic. */
function typeRaw(text) {
  const events = [];
  for (const ch of text) {
    for (const unit of charToUnits(ch.codePointAt(0))) {
      events.push(key(0, unit, KEYEVENTF_UNICODE));
      events.push(key(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
    }
  }
  for (let i = 0; i < events.length; i += 400) {
    sendEvents(events.slice(i, i + 400));
  }
}

/** Press backspace `n` times. */
function backspaceRaw(n) {
  const events = [];
  for (let i = 0; i < n; i++) {
    events.push(key(VK_BACK, 0, 0));
    events.push(key(VK_BACK, 0, KEYEVENTF_KEYUP));
  }
  for (let i = 0; i < events.length; i += 400) {
    sendEvents(events.slice(i, i + 400));
  }
}

class Typer {
  constructor() {
    this.typed = '';
  }

  /** Start a new dictation session: forget everything typed so far. */
  begin() {
    this.typed = '';
  }

  /**
   * Make the focused input show exactly `target`, assuming it currently shows
   * (user text) + this.typed. Only the part WE typed may be corrected:
   * backspace over the divergent tail of this.typed, then type the new tail.
   */
  syncTo(target) {
    target = String(target ?? '');
    const a = [...this.typed];
    const b = [...target];
    let common = 0;
    while (common < a.length && common < b.length && a[common] === b[common]) common += 1;
    const back = a.length - common;
    const add = b.slice(common).join('');
    if (back > 0) backspaceRaw(back);
    if (add) typeRaw(add);
    this.typed = target;
  }
}

module.exports = { Typer, typeRaw, backspaceRaw };
