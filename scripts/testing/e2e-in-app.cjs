'use strict';
// In-app acceptance test. Requires the app running WITH
// `--remote-debugging-port=9222`. Verifies via CDP (bypasses OS input, so it
// works even when input delivery is flaky):
//   1) toggle -> session reaches 'recording' AND STAYS (no red->blue bounce)
//   2) MediaRecorder mic chunks flow
//   3) real OS-level tap (SendInput) also toggles
// For the acoustic path (speakers -> mic -> STT -> typed text), see the
// manual flow in README: record + target-form.ps1 + speak/TTS + check
// [vt-typer] log lines under VT_DEBUG_WS=1.
// NOTE: do NOT stream a WAV into a live session — the mic's webm header is
// already on the wire and a second container format corrupts the decode
// (tokens stay empty). Use the speaker method for real-audio tests.
const WebSocket = require('ws');
const { execFile } = require('node:child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const list = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json());
  const t = list.find((x) => x.url.includes('button.html'));
  if (!t) throw new Error('button page not found — start with --remote-debugging-port=9222');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.on('open', r));
  let id = 1;
  const pend = new Map();
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const call = (method, params = {}) => new Promise((res) => { const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = (e) => call('Runtime.evaluate', { expression: e, returnByValue: true }).then((r) => r.result?.result?.value);

  // 1+2: toggle ON
  await ev('window.vt.toggle()');
  let cls = '';
  for (let i = 0; i < 12; i++) {
    await sleep(800);
    cls = await ev('document.getElementById("btn").className');
    if (cls === 'recording') break;
  }
  await sleep(2500); // stability window — must NOT bounce back to idle/error
  const stable = await ev('document.getElementById("btn").className');
  const mic = JSON.parse(await ev('JSON.stringify(window.__micDebug ? window.__micDebug.slice(-2) : [])'));
  console.log('1) state:', cls, '->', stable, (cls === 'recording' && stable === 'recording') ? 'OK' : 'FAIL');
  const micOk = mic.some((s) => String(s).includes('audio chunk'));
  console.log('2) mic chunks:', micOk ? 'OK' : 'FAIL', JSON.stringify(mic));

  await ev('window.vt.toggle()');
  await sleep(700);
  console.log('   stopped ->', await ev('document.getElementById("btn").className') || '(idle)');

  // 3: real OS tap (click.cjs) — foreground-independent input path check
  const pos = JSON.parse(await ev('(() => JSON.stringify({sx: screenX, sy: screenY, w: innerWidth, h: innerHeight}))()'));
  const cx = Math.round((pos.sx + pos.w / 2) * 1.25);
  const cy = Math.round((pos.sy + pos.h / 2) * 1.25);
  execFile(process.execPath, [require('path').join(__dirname, 'click.cjs'), String(cx), String(cy)], async () => {});
  await sleep(2200);
  const clsTap = await ev('document.getElementById("btn").className');
  const tapOk = clsTap === 'recording' || clsTap === 'connecting';
  console.log('3) real tap:', tapOk ? 'OK' : 'FAIL', '(' + (clsTap || 'idle') + ')');
  if (tapOk) { await sleep(400); await ev('window.vt.toggle()'); }

  const pass = cls === 'recording' && stable === 'recording' && micOk && tapOk;
  console.log(pass ? 'IN-APP E2E PASS' : 'IN-APP E2E FAIL');
  ws.close();
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
