# VoiceTyper — agent handoff / project guide

Local Windows app: a small always-on-top floating mic button. Tap it and speak —
your speech is transcribed **in real time** into whatever text input currently
has keyboard focus (any app), via Soniox realtime STT. Persian-first (`fa`
language hint), English optional. Built 2026-11-18/19 by Claude Code for
@MrzEsma on their Windows 11 laptop ( touchscreen, 125% DPI scaling ).

## Status: WORKING (verified end-to-end 2026-11-19)

All of the following were verified **inside the running Electron app**, with
log evidence (see `scripts/testing/` to re-run the same verification):

- Session opens and **stays** recording (temp key → websocket → tokens)
- Mic capture via MediaRecorder (webm/opus) streams to Soniox
- Real acoustic speech (played through speakers, heard by the real mic) was
  transcribed live; final tokens received
- The typing engine injected the complete final sentence into the foreground
  window via `SendInput`
- Tap toggles recording; drag moves the button (mouse + touch, JS-delta drag)

## Run / develop

```bash
npm install          # electron, ws, koffi, https-proxy-agent@5 (CJS pin!)
npm run gen-icon     # regenerates assets/icon.png + icon.ico
npm start            # dev run
VT_DEBUG_WS=1 npm start   # logs every Soniox websocket frame + typer activity
npx electron selftest.js  # typing-engine selftest (own window, no mic needed)
```

- Config + Soniox key: `%APPDATA%\VoiceTyper\config.json` (key is the
  BeTeam **tenant** Soniox key taken from the Titan pod PVC at the owner's
  request — NOT the control-plane master key, which must stay in-cluster).
- Desktop shortcut: `تایپ صوتی` (created; regenerate via temp-ASCII-name +
  .NET rename — see gotchas). Startup toggle lives in the tray menu.

## Architecture (5 files, keep it this small)

| file | role |
|---|---|
| `main.js` | button window (opaque 40px, always-on-top, `WS_EX_NOACTIVATE`), tray, settings window, recording state machine, throttled transcript→typing, network route cache consumer |
| `soniox.js` | temp-key exchange + realtime websocket session + transcript buffer; **auto network routing** (direct → local proxies) |
| `typer.js` | `SendInput` KEYEVENTF_UNICODE typing + backspace-only correction of text the app itself typed |
| `button.html` | floating button UI + MediaRecorder capture + click/drag gesture logic (all in one file, no framework) |
| `settings.html` / `*-preload.js` | settings UI (API key, languages) + contextBridge preloads |

Data flow: `pointer tap → ipc vt:toggle → main: temp key → WS open → vt:mic-start
→ MediaRecorder chunks → ipc vt:audio → ws binary frames → tokens (interim +
final) → LiveTranscriptBuffer semantics (committed+provisional) → throttled
Typer.syncTo() → keystrokes into the focused input`.

## The Soniox wire contract (do not deviate without testing)

Exactly mirrors what the CloudCLI UI (`cloudcli-plugin-soniox` on Titan) does:

1. `POST https://api.soniox.com/v1/auth/temporary-api-key` with the master/
   tenant key → single-use temp key (60 s).
2. `wss://stt-rt.soniox.com/transcribe-websocket`; **first frame (text)** =
   `{api_key, model:"stt-rt-v5", audio_format:"auto", language_hints,
   language_hints_strict:false, enable_endpoint_detection:true}`
3. Audio = binary frames of **MediaRecorder `audio/webm;codecs=opus`** chunks.
   `audio_format:"auto"` — the server auto-detects the container.
4. Keepalive every 5 s: `{"type":"keepalive"}` — NOT `{"keep_alive":true}`
   (that's the TTS class format; the STT server answers *"Control request
   type is invalid"* and it must be treated as fatal for the session).
5. Results: `{"tokens":[{text, is_final, start_ms…}]}`; control tokens
   `<end>`/`<fin>` are ignored. Interims replace wholesale; finals accumulate.

## Network routing (Iran reality)

Direct reachability of `api.soniox.com` from this ISP **flips day to day**.
`soniox.js` routes automatically: try direct (5 s timeout) → fall back to
`http://127.0.0.1:2080` then `:2081` (nekobox defaults; override with
`VT_PROXY=url1,url2`), caches the working route for 5 min. Both the HTTPS
key exchange and the websocket use the active route.

## Hard invariants (each one broke the app once — never regress these)

1. **Button window: `focusable: true` + `WS_EX_NOACTIVATE` set at runtime via
   koffi.** Electron's `focusable:false` silently kills ALL mouse input on
   Windows; plain focusable:true steals focus from the app being dictated
   into (the whole point of the product).
2. **Opaque window, never `transparent: true`.** Transparent overlay windows
   on this machine intermittently stop delivering mouse input at the
   Chromium HWND→renderer hop (per-instance flakiness) and grow a few px per
   reposition. The rounded-square look is CSS only.
3. **Drag = JS pointer-event deltas** (renderer accumulates, main applies via
   `setBounds` with pinned size, clamped to the work area). Touch never moves
   the OS mouse cursor, so any cursor-tracking drag is touch-dead. Known
   limitation: ~1-2 frames of trail on fast touch drags. **Dead ends, do not
   retry:** injected `WM_NCLBUTTONDOWN`/`WM_SYSCOMMAND` (Chromium swallows
   them), `-webkit-app-region: drag` (eats ALL input incl. taps; also dead on
   NOACTIVATE windows), window blur as drag-killer (fires on our own
   non-focused window and kills every drag).
4. **CJS-only dependencies.** `undici@8` crashes Electron main on require;
   `https-proxy-agent@9` is ESM-only (Node 22 CLI loads it fine — Electron
   dies at boot). Hence the `@5` pin. **Always test dependency changes inside
   Electron, not plain node.**
5. **koffi `INPUT` struct must be 40 bytes** (union sized by MOUSEINPUT) or
   `SendInput` returns 0. The typing engine is verified by `selftest.js`.
6. **External test tooling must call `SetProcessDPIAware()`** — this display
   is 125% (physical = DIP × 1.25). Every "it's broken" that turned out to be
   a coordinate mismatch came from ignoring this.
7. Size watchdog pins the window to 40×40 (resize-event + 250 ms poll) —
   frameless windows on Windows drift a few px per reposition; keep it.

## Testing harness (`scripts/testing/`)

| script | what it does |
|---|---|
| `target-form.ps1` | shows a focused WinForms textbox for N seconds, dumps its text to a file — the E2E typing target |
| `make-speech.ps1` | writes a 16 kHz mono WAV of English TTS (`vt-speech.wav`) |
| `click.cjs` | DPI-aware real click at physical coordinates (SendInput) |
| `stt-standalone.cjs` | full Soniox round-trip outside the app: temp key → WS → stream the WAV → prints recognized text. Validates key/route/network in isolation |
| `e2e-in-app.cjs` | THE acceptance test, inside the running app (needs `--remote-debugging-port=9222`): toggle via CDP → recording stays red → mic chunks flow → (optional `VT_DEBUG_WS` log) |
| `speaker-e2e.ps1` + flow | plays speech through the speakers while recording — the real-mic acoustic path; verify tokens + `[vt-typer]` log lines |

Re-verify after any change: `npx electron selftest.js` (typing), then
`stt-standalone.cjs` (network/STT), then the in-app E2E.

## Known limitations / backlog (fair game for the next agent)

- Touch drag trails the finger slightly (see invariant 3). Ideas not yet
  tried: dedicated drag-strip window (activatable + app-region, auto
  focus-restore to previous foreground), or accept as-is.
- 30-minute max session (Soniox temp-key cap) — auto-restart mid-session.
- No push-to-talk / hold-to-talk mode; no global hotkey.
- `cmd.exe` legacy consoles don't accept UNICODE keystrokes well; elevated
  (admin) target windows need the app elevated (UIPI).
- Settings UI has key + languages only; no proxy override field, no model
  picker, no first-class installer (electron-builder NSIS is the natural
  next step — see `MrzEsma/cloudcli-desktop` for a working example).
- Error surfacing is a Windows toast; a small status bubble near the button
  would be nicer.

## Repo facts

- git repo of its own (no remote yet — `gh` is authed as MrzEsma if the owner
  wants it pushed).
- UI copy is Persian; keep it that way.
- `README.md` is the Persian user-facing doc; this file is the agent doc.
