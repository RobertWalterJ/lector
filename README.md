# Lector

Private, on-device read-aloud for Chrome and Android, for dyslexic readers and anyone who reads better by listening. It reads web pages and selected text aloud in a clean reader view, highlighting each sentence (and each word, where the voice supports it) as it goes.

- **Private.** Nothing you read leaves your computer. No accounts, no analytics. The only network use is the one-time, hash-verified download of the Natural voice, when you ask for it.
- **Complete.** It reads every word. It never summarizes, paraphrases, translates or rewrites.
- **Free and open source** under GPL-3.0-or-later.

Status: **Phases 0, 1 and 2** of `docs/OpenRead-TTS-Spec-v6.txt`: the reader with the built-in Basic voice, and the Natural voice: small Piper voices (Scottish and Irish accents so far) that run on your computer and keep pace with reading without a graphics card. PDFs (Phase 3) are not built yet. See `docs/decisions.md`.

## Try it

```
npm ci --ignore-scripts
npm run verify
```

Then in Chrome 142 or newer: open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select the `dist` folder. Open any article and press **Alt+Shift+R**.

| Keys | What it does |
|---|---|
| Alt+Shift+R | Open the reader and read this page |
| Alt+Shift+S | Read selected text |
| Alt+Shift+P | Play or pause |
| Alt+Shift+. | Skip forward one sentence |
| Space, ← →, R, H | In the reader: play/pause, sentence back/forward, repeat, next heading |

More commands (skip back, repeat, read from here, slower, faster) have no default key. Assign them at `chrome://extensions/shortcuts`.

## Layout

```
src/background/   service worker: hotkeys, menus, injection, message checks
src/extractor/    page script (one IIFE): Readability → typed JSON blocks
src/sidepanel/    the reader (side panel), sheets, banners, toasts
src/reader/       reading surface and CSS Custom Highlight API highlighting
src/playback/     sentence splitting, chunking, document model, controller
src/engines/      SpeechEngine interface and the system-voice engine
src/pronunciation/ dictionary, packs
src/shared/       validator, storage, i18n, the one network module
src/welcome/ src/options/   welcome page and settings
scripts/          build, bundle checks, icon generator, dev harness
test/             unit tests, including the spec's rule checks
docs/             specs, decisions and findings, packaging notes
```

## Development

- `npm test` runs the unit tests. `npm run build` writes `dist/`. `npm run check:bundle` inspects the built package. `npm run smoke` starts the built side panel, Welcome page and Settings in jsdom with a stand-in for the chrome APIs and walks the main paths; it fails on any uncaught error. `npm run hostile` opens a generated corpus of hostile files. `npm run verify` runs all five; it needs only Node, and it is what CI runs.
- `node scripts/dev/harness-server.mjs 4173` serves `dist/` with a stubbed `chrome` API and a fake voice, so the pages can be opened in an ordinary browser tab. Dev only; never shipped.
- All values live in `src/constants.js`; all interface text in `src/_locales/en/strings.json`.

## Testing

- `npm run verify` is the quick gate (unit tests, build, bundle check, smoke test, hostile files). It needs only Node 24 and is what CI runs.
- `npm run check` is the full gate before a release. It runs `verify`, rebuilds the Android web build (`mobile/www`), then every guard below. It needs Playwright with Chromium (`npm i -g playwright`, or set `NODE_PATH` and `PLAYWRIGHT_BROWSERS_PATH`) and takes about two minutes.
- The browser guards live in `test/robust/` and drive the real app in Chromium at 400 px wide. They build their documents in code, so no copyrighted file is committed.
  - `npm run regress`: one check per hang or soft-lock fixed in 0.9.1 (a crashed or silent PDF worker, open A then B, Escape with focus outside a sheet, a dead "Try again", a stray rejection).
  - `npm run monkey`: seeded random taps, keys, Back presses, swipes, opens and play spam. After every step nothing may be left over the page, no screen may stay locked, nothing may stay on "Opening..." past 15 s, and Escape and Back must always unwind. A failure prints the seed and the last 30 actions; replay with `npm run monkey -- --seed 3 --steps 600`.
  - `npm run torture`: nineteen generated documents (a 2 MB text, a 300-page PDF, deeply nested Word and book files, a 1 MB word, right-to-left and control characters, damaged files) each opened through the full app within a time budget.
  - `npm run recovery`: damaged settings and damaged rows in every IndexedDB store, a kill between a reading place moving and its save, and storage that refuses to open. The app must start and keep what is good.
  - `npm run perf`: open-time budgets, a heap-growth check over 25 opens and a Library refresh budget.
- The Android service has plain-Java rules in `ReaderGuards.java` with JUnit tests (`mobile/android/app/src/test`). The rest of `ReaderService` needs a phone; see `docs/decisions.md` (11 December 2026, 0.9.1) for what to check by hand.

## Forks

The licence covers the code, not the name. Forks must use a different name and icon so that copies cannot pass themselves off as this extension. See `CONTRIBUTING.md` and `SECURITY.md`.

This is a reading aid. It makes no claim to treat, improve or diagnose dyslexia or any other condition.
