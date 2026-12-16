'use strict';
// In-app acceptance test. Requires the app running WITH
// `--remote-debugging-port=9222`. Verifies via CDP (bypasses OS input, so it
// works even when input delivery is flaky):
//   1) Shenava model loads inside Electron
//   2) toggle -> session reaches 'recording' AND STAYS (no red->blue bounce)
//   3) resampled 16 kHz PCM mic chunks flow to tinyasr
//   4) real OS-level tap (SendInput) also toggles
// For the acoustic path (speakers -> mic -> STT -> typed text), see the
// manual flow in README: record + target-form.ps1 + speak + check
// [vt-typer] log lines under VT_DEBUG_ASR=1.
const { execFile } = require('node:child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const list = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json());
  const t = list.find((x) => x.url.includes('button.html'));
  if (!t) throw new Error('button page not found — start with --remote-debugging-port=9222');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 1;
  const pend = new Map();
  ws.addEventListener('message', (event) => {
    const m = JSON.parse(event.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const call = (method, params = {}) => new Promise((res) => { const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = (e) => call('Runtime.evaluate', { expression: e, returnByValue: true }).then((r) => r.result?.result?.value);

  let modelReady = false;
  for (let i = 0; i < 30; i++) {
    modelReady = await ev('Boolean(window.__shenavaDebug?.ready)');
    if (modelReady) break;
    await sleep(500);
  }
  const modelLoadMs = await ev('window.__shenavaDebug?.modelLoadMs || 0');
  console.log('1) Shenava model:', modelReady ? 'OK' : 'FAIL', `(${modelLoadMs}ms)`);

  // 2+3: toggle ON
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
  console.log('2) state:', cls, '->', stable, (cls === 'recording' && stable === 'recording') ? 'OK' : 'FAIL');
  const micOk = mic.some((s) => String(s).includes('pcm chunk'));
  console.log('3) PCM chunks:', micOk ? 'OK' : 'FAIL', JSON.stringify(mic));

  await ev('window.vt.toggle()');
  let stoppedState = '';
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    stoppedState = await ev('document.getElementById("btn").className');
    if (!stoppedState || stoppedState === 'idle') break;
  }
  const stopOk = !stoppedState || stoppedState === 'idle';
  console.log('   stopped ->', stopOk ? 'idle OK' : `${stoppedState} FAIL`);

  // 4: real OS tap (click.cjs) — foreground-independent input path check
  const pos = JSON.parse(await ev('(() => JSON.stringify({sx: screenX, sy: screenY, w: innerWidth, h: innerHeight}))()'));
  const cx = Math.round((pos.sx + pos.w / 2) * 1.25);
  const cy = Math.round((pos.sy + pos.h / 2) * 1.25);
  execFile(process.execPath, [require('path').join(__dirname, 'click.cjs'), String(cx), String(cy)], async () => {});
  await sleep(2200);
  const clsTap = await ev('document.getElementById("btn").className');
  const tapOk = clsTap === 'recording' || clsTap === 'connecting';
  console.log('4) real tap:', tapOk ? 'OK' : 'FAIL', '(' + (clsTap || 'idle') + ')');
  if (tapOk) {
    await sleep(400);
    await ev('window.vt.toggle()');
    for (let i = 0; i < 40; i++) {
      await sleep(300);
      const current = await ev('document.getElementById("btn").className');
      if (!current || current === 'idle') break;
    }
  }

  const pass = modelReady && cls === 'recording' && stable === 'recording' && micOk && stopOk && tapOk;
  console.log(pass ? 'IN-APP E2E PASS' : 'IN-APP E2E FAIL');
  ws.close();
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
