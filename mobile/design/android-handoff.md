# OpenRead for Android: handoff for Claude Code

Prepared 5 December 2026 for Robert Walter-Joseph. Read this first, then the code.

## 1. What OpenRead is

OpenRead is Robert's own Chrome extension (Manifest V3, version 0.1.0, GPL-3.0-or-later). It reads web pages and selected text aloud, privately and on the device, for dyslexic readers and anyone who reads better by listening. It never summarizes or rewrites; it reads every word.

- Reader view in Chrome's side panel. The page text is pulled out with Mozilla Readability.
- Highlights the current sentence (the "lamp" band) and the current word where the voice supports it, using the CSS Custom Highlight API.
- Two voices. **Basic** uses the browser's system voices (`speechSynthesis`). **Natural** runs small Piper voices on the device through onnxruntime-web (WASM). Current Natural voices: Alba (Scottish), Cori (English), Joe (American), plus an Irish voice.
- Pronunciation dictionary and packs (for example transit and transport terms).
- No accounts, no analytics. The only network use is the one-time, hash-verified download of the Natural voice files.

Status: spec phases 0, 1 and 2 are built. PDFs (phase 3) are not. The spec and the decision log are in `docs/` (`OpenRead-TTS-Spec-v6.txt`, `OpenRead-TTS-UX-UI-Spec.txt`, `decisions.md`). Read `decisions.md` in full before changing anything: it records measured findings (for example that the Cache API refuses a single 325 MB entry, which is why model files are stored in 32 MB parts).

## 2. Where the code is

- **Master copy:** Robert's laptop, `C:\Users\Robert Walter-Joseph\Documents\OpenRead TTS\`. It has a local git repo; it is not on GitHub.
- **Full zip:** `Documents\OpenRead TTS.zip` (14 MB), everything except `node_modules`.
- **Google Drive:** `OpenRead TTS (source).zip` (1.2 MB). Same as the full zip but without `dist/ort/*.wasm` (the 11 MB onnxruntime engine, copied from npm at build time) and `docs/samples/*.wav` (voice samples). Run `npm ci --ignore-scripts && npm run verify` to rebuild `dist/` completely.

Commands (from `package.json`): `npm test` (vitest), `npm run build` (writes `dist/`), `npm run check:bundle`, `npm run smoke`, `npm run verify` (the quick gate), `npm run check` (the full gate: verify plus the browser guards in `test/robust/`). Dependencies: `@mozilla/readability` 0.6.0, `onnxruntime-web` 1.22.0-dev, `phonemizer` 1.2.1; dev: esbuild, jsdom, vitest.

## 3. The goal

An OpenRead app for Robert's **Android** phone, with the same reading engine and the same privacy promise, and a simpler, brighter look (more white). The main way in is Android's Share menu: in Chrome, Share, then OpenRead, and the article opens in the reader ready to play. Pasting text is the second way in.

Design mockups (three screens: Home, Reader, Voice and look): https://claude.ai/artifact/B29Gnxv6QRHKpui39z1f6p

The extension must keep working. Do not break `npm run verify`.

## 4. Recommended approach: one shared core, a Capacitor Android app

Recommendation, to confirm with the spikes in section 7: wrap the existing web code in a **Capacitor** Android app rather than building a PWA or a fully native app.

Why not a PWA (installable web app) alone:

- A shared URL has to be fetched. From a web page that hits CORS on most sites, and the only way round it is a proxy server, which breaks the "nothing leaves your phone" promise. A native shell can fetch the page directly.
- Listening with the screen off or while in another app needs a proper media session and, on Android, a foreground service. A browser tab is unreliable for this.
- Web Share Target does work on Android Chrome, so a PWA could handle shared **text**. Keep it as a fallback if Capacitor runs into trouble.

Why not fully native (Kotlin): it would throw away the tested reading engine (sentence splitting, chunking, the document model, the pronunciation packs, the Piper pipeline). Capacitor keeps all of it.

## 5. What carries over and what changes

Chrome APIs are concentrated in a few files. Counted `chrome.` uses: `background/service-worker.js` 20, `shared/storage.js` 17, `sidepanel/sidepanel.js` 12, `options/options.js` 3, `welcome/welcome.js` 3, and one each in `constants.js`, `engines/piper-engine.js`, `shared/diagnostics.js`, `shared/i18n.js`, `shared/validate-message.js` (plus 2 in `shared/network.js`).

Should port largely as is:

- `src/playback/` (chunker, controller, document model, pcm-player, sentences)
- `src/reader/reading-surface.js` and the highlight CSS
- `src/pronunciation/` (dictionary and packs)
- `src/engines/` Piper files and the `SpeechEngine` interface (check `piper-engine.js` for its one `chrome.` call)
- `src/extractor/` Readability logic (on Android it runs on fetched HTML parsed with `DOMParser`, not injected into a tab)
- `src/_locales/en/strings.json`, `src/constants.js` tokens

Needs an Android version:

- **Way in:** the background service worker (hotkeys, context menus, tab injection) is replaced by an Android share intent (`ACTION_SEND`, `text/plain`, which carries either a URL or selected text) plus a paste box.
- **Fetching a shared URL:** a native HTTP call (for example CapacitorHttp), then Readability. Treat the fetched HTML as untrusted, the same as the extension's extractor does.
- **Storage:** `chrome.storage` becomes Capacitor Preferences or IndexedDB. Keep the validator.
- **Basic voice:** Android WebView support for `speechSynthesis` is weak or missing; plan on a native TTS plugin (for example `@capacitor-community/text-to-speech`) behind the existing `SpeechEngine` interface. Check whether it reports word boundaries; if not, Basic gets sentence highlighting only.
- **Natural voice:** Piper in the WebView. The threaded WASM build needs `SharedArrayBuffer` (cross-origin isolation); if the WebView can't provide it, use the single-threaded build and measure speed on Robert's phone.
- **Model files:** Cache API storage may hit WebView quota limits; the app's own files directory is the fallback. Keep the size and SHA-256 verification exactly as it is.
- **Background playback:** media session with lock-screen controls (play, pause, next and previous sentence) and a foreground service so audio continues with the screen off.

## 6. Look and feel

Simple and bright: white surfaces, generous spacing, one blue accent, the warm yellow lamp for the sentence being read. Keep the existing tokens (from `src/constants.js`): ink `#1D2433` and `#4A5468`, accent `#2F4FA3`, lamp `#FFE2A1`, word highlight `#2F4FA3`, border `#D9DDE5`, success `#2E7D4F`. Mockups use Atkinson Hyperlegible; check it against the fonts already bundled in `src/fonts/` and the licences in `docs/decisions.md` (Fonts section) before switching. Reading backgrounds White, Paper, Mist and Night carry over. Targets at least 44 px; play button 72 px.

Robert also likes the style of his Bloom Coffee app; ask him for it or a screenshot if you want to borrow from it.

## 7. Suggested order of work

1. **Read and verify.** Read `README.md`, `docs/decisions.md` and the specs. Run `npm ci --ignore-scripts && npm run verify` and confirm it passes before moving anything.
2. **Spikes (small, throwaway, report back):** (a) Piper Natural voice speed in an Android WebView on Robert's phone, threaded vs single-thread; (b) native TTS plugin word-boundary events; (c) share intent receiving a Chrome URL, fetching it natively and running Readability.
3. **Restructure** into a shared core plus two shells (for example `packages/core`, `apps/chrome`, `apps/android`), keeping all extension tests green.
4. **Android phase 1:** share and paste in, reader with sentence highlight, Basic voice, speed, page colour, text size, recent items.
5. **Android phase 2:** Natural voices (download with verification), word highlight, background playback and lock-screen controls.
6. **Ship to Robert's phone** as a debug APK installed over USB. Play Store later, if he wants it.

## 8. What Robert needs installed

Android Studio is already installed on his laptop. He will also need a JDK (Android Studio bundles one), USB debugging turned on in his phone's Developer options, and a USB cable. Claude Code should tell him each step plainly when it gets there.

## 9. Ground rules

- Privacy invariants from the spec apply unchanged: no accounts, no analytics, no network except fetching the page the user shared and the verified voice download. Never add a server or proxy.
- It must read every word: no summarizing, no rewriting.
- GPL-3.0-or-later. A public fork must use a different name and icon (see `CONTRIBUTING.md`).
- Robert's working rules: never delete files (move superseded ones to an `_obsolete` folder), no em dashes in anything written for him, Canadian spelling.

## 10. Open questions for Robert

- Phone model and Android version (for the Piper performance target).
- Same name, OpenRead, on Android? He has said he is open to renaming.
- Should the phone app keep its own reading history, and for how long?
- Put the code on GitHub (private repo) so it can move between machines more easily?
