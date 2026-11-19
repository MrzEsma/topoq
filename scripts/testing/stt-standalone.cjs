'use strict';
// Standalone Soniox round-trip OUTSIDE the app: temp key -> websocket ->
// stream a WAV -> print recognized text. Validates key validity, network
// routing (direct vs local proxy) and the STT contract in isolation.
//   node scripts/testing/stt-standalone.cjs [wavPath] [lang1,lang2]
// Defaults: %TEMP%\vt-speech.wav (generate with make-speech.ps1), langs fa,en.
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { getTemporaryApiKey, SonioxRealtimeSession } = require('../../soniox.js');

const wavPath = process.argv[2] || path.join(process.env.TEMP || '/tmp', 'vt-speech.wav');
const langs = (process.argv[3] || 'fa,en').split(',');
const cfgPath = path.join(process.env.APPDATA || process.env.HOME, 'VoiceTyper', 'config.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
if (!cfg.apiKey) { console.error('no apiKey in', cfgPath); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const tempKey = await getTemporaryApiKey(cfg.apiKey);
  console.log('temp key OK; langs:', langs);
  const wav = fs.readFileSync(wavPath);

  const session = new SonioxRealtimeSession({ tempKey, model: cfg.model || 'stt-rt-v5', languageHints: langs });
  session.on('error', (e) => console.log('session error:', e.message));
  await session.open();
  console.log('ws open; streaming', wav.length, 'bytes (WAV header included, audio_format auto)');

  for (let off = 0; off < wav.length; off += 4096) {
    session.addAudio(wav.subarray(off, off + 4096));
    await sleep(80);
  }
  console.log('streamed; draining 2.5s...');
  await sleep(2500);
  await session.stop();

  console.log('RECOGNIZED:', JSON.stringify(session.text.trim()));
  process.exit(session.text.trim() ? 0 : 2);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
