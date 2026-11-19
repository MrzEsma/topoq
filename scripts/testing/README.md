# Test harness

Layered verification, cheapest first. Everything here exists because a
bug once shipped past a weaker check.

1. **Typing engine** (no mic, no network): `npx electron selftest.js`
   — opens its own window, drives the Typer through interim→final
   corrections, asserts the textarea content. PASS expected.

2. **STT + network** (no app): `powershell -File scripts\testing\make-speech.ps1`
   then `node scripts/testing/stt-standalone.cjs` — full Soniox round-trip
   with the configured key and auto proxy routing; prints RECOGNIZED text.

3. **In-app acceptance**: start the app with
   `npx electron . --remote-debugging-port=9222`, then
   `node scripts/testing/e2e-in-app.cjs` — session stays recording, mic
   chunks flow, a real OS-level tap toggles.

4. **Acoustic E2E** (real mic path, manual):
   - `powershell -File scripts\testing\target-form.ps1 -Seconds 60` and
     AppActivate its window (it must be FOREGROUND — the typer types into
     the foreground).
   - Start the app with `VT_DEBUG_WS=1`, tap record.
   - Speak (or play TTS through the speakers at volume 100).
   - Expect `[vt-ws] msg: {"tokens":[...is_final...]}` and
     `[vt-typer] typed up to N chars` in the app log, and the sentence in
     the target form dump.

Rules learned the hard way:
- External tools must be DPI-aware (`SetProcessDPIAware`) — 125% display.
- Never test dependencies only in plain node — run them inside Electron.
- Don't stream WAV into a live mic session (container mixing → empty tokens).
