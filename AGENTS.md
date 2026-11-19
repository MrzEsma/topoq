Agent guide for this repo: **read `CLAUDE.md` first** — it is the complete,
current handoff (what works, the Soniox wire contract, hard invariants that
broke the app once, and the test harness in `scripts/testing/`).

Quick rules:
- Verify changes *inside Electron* (`npm start` / selftests), never only in
  plain node — two dependencies already shipped broken that way.
- Don't violate the invariants list in CLAUDE.md; every entry is a real
  regression from this project's history.
- UI copy stays Persian; code comments English.
