# Topoq (تپق) — agent handoff

Local Windows tray app with a 40×40 always-on-top floating microphone button.
Speech is recognized fully offline with selectable Shenava Rizeh v1.5/v1.6 or
Telegram TinyASR Persian through tinyasr WebAssembly, then typed into the
currently focused control with Win32 `SendInput`.

## Current status

Verified inside Electron on 2026-12-16:

- Both Shenava TZF models, TinyASR Persian, Silero VAD, and their matching
  tinyasr WASM engines load locally.
- Model load completed in about 0.5 seconds on this laptop.
- The microphone path produces 16 kHz mono `Float32Array` chunks.
- Recording remains stable, stops cleanly, and real OS taps work.
- Real Persian speech produced transcript events and reached `Typer.syncTo()`.
- No network, API key, proxy, Soniox package, or GPU is required.

## Run and test

```powershell
npm install
npm start
npx electron selftest.js

# In-app acceptance
npx electron . --remote-debugging-port=9222
node scripts/testing/e2e-in-app.cjs
```

Always verify changes inside Electron. See `scripts/testing/README.md`.

## Architecture

| File | Role |
|---|---|
| `main.js` | Window/tray lifecycle, local engine assets IPC, recording state, transcript throttling, `Typer` orchestration |
| `button.html` | Floating UI, microphone capture, AudioWorklet resampling, worker lifecycle, transcript assembly |
| `button-preload.js` | Narrow IPC bridge between renderer and main |
| `tinyasr-worker.js` | tinyasr WASM bindings and streaming session |
| `typer.js` | Unicode `SendInput` typing and provisional-text correction |
| `settings.html` | Offline model and language selection |
| `assets/shenava/` | TZF model, Silero VAD, and tinyasr WASM |

Data flow:

`tap → main connecting → renderer getUserMedia → AudioWorklet 16 kHz PCM →
tinyasr worker → commit/partial word events → renderer text assembly → IPC →
main throttle → Typer.syncTo() → focused Windows control`.

## Recognition behavior

- Shenava supports Persian and English; TinyASR Persian supports only Persian.
  Config defaults to `['fa']`, and unsupported hints are filtered per model.
- AudioWorklet downsamples the device's native rate to 16 kHz and emits about
  40 ms per chunk.
- Renderer transcript = committed words + current open words + current tail.
- Commit events bypass the 250 ms typing throttle; partial events are throttled.
- Stop keeps the session alive while `tinyasr_session_finish()` flushes final
  events, shows the connecting/finalizing state, and has an 8 second safety timeout.

## Hard Windows invariants

Every item below fixed a real regression. Do not change casually.

1. Button window stays `focusable: true`; apply `WS_EX_NOACTIVATE` with koffi.
   Electron `focusable:false` breaks mouse input on this system.
2. Keep the button window opaque. `transparent:true` caused intermittent input
   loss and size drift.
3. Drag uses absolute pointer deltas and main-process `setBounds` with a pinned
   40×40 size. Mouse uses `screenX/screenY`; real touch on this Windows device
   must reconstruct the desktop point as `window.screenX/Y + clientX/Y` because
   Chromium reports touch screen coordinates as client coordinates. Do not use
   client deltas alone (moving-window feedback) or OS cursor polling (touch-dead).
4. Keep the size watchdog, but never run it during an active drag; frameless
   Windows drift after repositioning and competing corrections cause jitter.
5. The koffi `INPUT` struct in `typer.js` must remain 40 bytes.
6. External click tools must call `SetProcessDPIAware()`; display scale is 125%.
7. Test dependency/runtime changes inside Electron, never only plain Node.

## Configuration

`%APPDATA%\VoiceTyper\config.json` remains the compatibility data path after the
Topoq rename. It contains model/language selection, startup choice, button
position, and visibility. Old `apiKey` and `model` fields are removed on startup.
No credential is used or stored by the current app.

## Licensing

Bundled tinyasr and Shenava artifacts are GPL-3.0-or-later. The app package is
therefore GPL-3.0-or-later; keep `LICENSE` and the upstream references in
`README.md` with distributions.
