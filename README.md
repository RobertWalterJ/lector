# OpenRead (working name)

Private, on-device read-aloud for Chrome, for dyslexic readers and anyone who reads better by listening. It reads web pages and selected text aloud in a clean reader view, highlighting each sentence (and each word, where the voice supports it) as it goes.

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

- `npm test` runs the unit tests. `npm run build` writes `dist/`. `npm run check` inspects the built package. `npm run smoke` starts the built side panel, Welcome page and Settings in jsdom with a stand-in for the chrome APIs and walks the main paths; it fails on any uncaught error. `npm run verify` runs all four.
- `node scripts/dev/harness-server.mjs 4173` serves `dist/` with a stubbed `chrome` API and a fake voice, so the pages can be opened in an ordinary browser tab. Dev only; never shipped.
- All values live in `src/constants.js`; all interface text in `src/_locales/en/strings.json`.

## Forks

The licence covers the code, not the name. Forks must use a different name and icon so that copies cannot pass themselves off as this extension. See `CONTRIBUTING.md` and `SECURITY.md`.

This is a reading aid. It makes no claim to treat, improve or diagnose dyslexia or any other condition.
