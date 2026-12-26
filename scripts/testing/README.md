# Test harness

Run the checks inside Electron; the local ASR engine and Windows input path
cannot be validated reliably in plain Node.

1. **Typing engine**: `npx electron selftest.js`
   - Opens a real focused textarea.
   - Drives `Typer` through interim/final replacements.
   - Verifies the exact typed value.

2. **In-app Shenava acceptance**:
   - Start with `npx electron . --remote-debugging-port=9222`.
   - Run `node scripts/testing/e2e-in-app.cjs`.
   - Verifies model loading inside Electron, stable recording, 16 kHz PCM
     chunks, clean stop, and a real DPI-aware OS tap.

3. **Acoustic end-to-end** (manual):
   - Run `powershell -File scripts/testing/target-form.ps1 -Seconds 60`.
   - Keep its textbox focused, tap the floating button, and speak Persian.
   - Expect Shenava transcript logs and the same text in the target form.

4. **Floating-button drag**:
   - Keep the debug Electron process from step 2 running.
   - Run `node scripts/testing/drag-e2e.cjs`.
   - Verifies a real DPI-aware OS drag reaches the exact destination without
     reverse/jitter steps and keeps the button at 40×40.

5. **Model switching**:
   - Keep the debug Electron process from step 2 running.
   - Run `node scripts/testing/model-switch-e2e.cjs`.
   - Switches through the settings UI across v1.5, v1.6, and TinyASR Persian,
     verifies every model loads, the choice persists, and the floating button
     stays 40×40.

The floating window invariants in `CLAUDE.md` still apply to every test.
