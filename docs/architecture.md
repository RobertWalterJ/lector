# Architecture

Lector is one reading core with two front ends. The core is plain JavaScript in `src/`. The Chrome extension uses it directly. The Android app (`mobile/`) imports the same modules into a Capacitor WebView and adds native Android plugins for the things a browser cannot do reliably: playing audio with the screen off, running neural voices, opening files and shares, and exporting.

```
                 +--------------------------- src/ (shared core) ---------------------------+
                 | documents/  extractor/  playback/  reader/  pronunciation/  shared/      |
                 +--------------------------------------------------------------------------+
                         ^                                              ^
   Chrome extension      |                                              |     Android app
   background/ sidepanel/ welcome/ options/            mobile/web/ (main.js, lib/, ui/)
   engines/ (system voice, Piper in a worker)          mobile/android/ (Java plugins + service)
```

## Shared core (`src/`)

| Module | Job |
|---|---|
| `documents/` | Opens PDF, EPUB, Word and text into typed blocks. `limits.js` holds every size and time limit; `zip.js` inspects archives before inflating; `pdf-*.js` is the PDF layout engine (tagged order first, then a geometric block-based reading order). |
| `extractor/` | Turns an inert HTML document (a web page) into typed JSON blocks. Text content only; scripts and handlers are stripped first. |
| `playback/` | `sentences.js` splits text into sentences (with an abbreviation table), `chunker.js` makes length-safe chunks, `document-model.js` builds the sentence list from displayed text, `controller.js` is the playback state machine, `pcm-player.js` plays synthesized audio. |
| `reader/` | The reading surface. Highlighting uses the CSS Custom Highlight API (one highlight for the sentence band, one for the word), so no DOM is wrapped. |
| `pronunciation/` | A rule engine (plain, case-sensitive, regular-expression and "next token" rules) with packs in `packs/*.json`, plus the user's own entries. Packs ship with the code and are never downloaded. |
| `engines/` | The `SpeechEngine` interface, the system-voice engine, and the Piper engine (a worker running onnxruntime-web, with a hash-verified model store and a network guard). |
| `shared/` | The message validator, storage with validation on read, i18n, URL safety, diagnostics, and the single network module. |
| `constants.js` | Every shared value and the design tokens. Nothing is written twice. |

## The reading pipeline

From a file or link to highlighted speech:

1. **Way in.** A shared link or text (`ShareIn` plugin, "Read aloud" selection menu, Quick Settings tile, launcher shortcuts), an opened file (`FileIn` plugin, a private cache copy that is deleted after reading), the clipboard, or a paste box. In the extension: the toolbar, a hotkey or the context menu.
2. **Sniff and open.** `mobile/web/lib/documents.js` sniffs the bytes (not just the name) and routes to the PDF worker, the book loader (`lib/book.js`, foliate-js, loaded on demand), Word (mammoth, on demand) or text. Web addresses go through `src/shared/url-safety.js` and `lib/article.js`, then Readability.
3. **Blocks.** Everything becomes a list of typed blocks (heading, paragraph, list item, table row, and so on). Control, bidirectional and tag characters are stripped; counts and lengths are capped. PDFs also set aside references, footnotes, figures and captions, counted in one quiet line.
4. **Document model.** `buildDocument` splits blocks into sentences once, from the displayed text, so the highlight and the audio always agree on boundaries.
5. **Pronunciation.** Rules and packs rewrite the *spoken* text only. The displayed text never changes.
6. **Speech.**
   - On Android the sentence list goes to the native `Reader` plugin and `ReaderService`, which owns the queue, synthesizes ahead (in short chunks for neural voices), plays through an `AudioTrack`, and emits `sentence` and `word` events.
   - In the extension (and as the browser fallback) `PlaybackController` drives a `SpeechEngine`: the system voice, or Piper through `PcmPlayer`.
7. **Highlight.** Events from the engine move the sentence band and word underline on the reading surface, and the reading place is saved (see storage).

The UI never holds a second copy of the position: the controller (native service or `PlaybackController`) owns it and the screen follows its events.

## Android web layer (`mobile/web/`)

- `main.js` owns state and wires platform events to the core. It is large by design; screens live in `ui/` (library, reader, sheets, settings pages, mini player) and logic in `lib/` (history, shelves, notes, backup, search, exporter client, updater client, faults, first-run copy, error copy, the More menu, and so on).
- The build (`mobile/scripts/build-web.mjs`) bundles with esbuild into `mobile/www/`, code-split so Word and book support load only when needed. Node-only packages are replaced with an empty module.
- Theme tokens are in `lib/theme-tokens.js` and written to `tokens.css` at build time (see [design.md](design.md)).

## Native Android plugins (`mobile/android/app/src/main/java/io/github/robertwalterj/lector/`)

| Class | Job |
|---|---|
| `ReaderPlugin`, `ReaderService` | The reading engine. A foreground media-playback service with a media session (lock screen, notification and Bluetooth controls, audio focus). Owns the sentence queue, runs either the system voice or a neural voice, and watches for stalls. Pure decision rules are in `ReaderGuards` (unit tested). |
| `Synth`, `NeuralSynthesizer`, `SystemSynthesizer`, `Chunker`, `SpeechText`, `Sonic` | Synthesis. `Chunker` cuts sentences into short chunks so sound starts quickly. `SpeechText` turns numbers, dates and abbreviations into words for voices with no text front end (Supertonic). `Sonic` time-stretches audio. Supertonic is always made at its normal pace and sped up by stretching, because its own speed control garbles speech above about 1.25x. |
| `VoiceCatalog`, `NetRules`, `TarRules` | The list of downloadable voice packs with pinned sizes and SHA-256 hashes, the download (redirects only to GitHub hosts), and the safe unpacker (no traversal, links or devices; entry and size caps). Plain Java with JUnit tests. |
| `ExporterPlugin`, `ExportSynth`, `CardRenderer`, `CardSpec`, `VideoExporter`, `AacWriter`, `Mp4Chapters`, `AudioEnvelope` | Exports: audio files with chapters, quote cards, short videos, and saving a backup into Downloads. File names are reduced to `a-z`, `0-9` and `-`. |
| `UpdaterPlugin`, `UpdaterFileProvider` | Checks GitHub Releases at most once a day, downloads the asset it checked, verifies size, SHA-256, package name, signing key and a higher version code, then hands the file to the system installer. |
| `ShareInPlugin`, `FileInPlugin`, `ExportFileProvider`, `MainActivity`, `ReadClipboardTileService` | Shares, file opens, the selection menu, shortcuts, the Quick Settings tile, and a WebView client that drops any address that is not the app's own. |
| `OcrPlugin` | On-device text recognition (Google ML Kit, Latin script) for photographed or scanned pages. |

The sherpa-onnx library for neural voices is fetched by `mobile/scripts/fetch-sherpa-onnx.sh` at a pinned version and checked against a SHA-256. It is pinned to 1.13.x on purpose: 2.0 removed espeak-ng, which the Kokoro and Piper packs depend on (see [decisions.md](decisions.md)). To upgrade, change the version and hash in that script and the file name in `mobile/android/app/build.gradle`.

## The Chrome extension

- `background/service-worker.js`: hotkeys, menus, injection of the extractor on demand, and message checks. There is no persistent content script and no host permission; only `activeTab`, `scripting`, `sidePanel`, `storage` and `contextMenus`.
- `extractor/`: one self-contained script injected on a user action.
- `sidepanel/`: the reader. `welcome/` and `options/`: first-run and settings pages.
- `scripts/build.mjs` bundles each entry point with esbuild (IIFE, unminified so the shipped code can be read). `scripts/check-bundle.mjs` fails the build on any unreviewed remote URL, a missing network guard, or a forbidden runtime file. See [packaging.md](packaging.md).

## Data storage

Everything is local. Storage names carry a `lector-` prefix.

| Where | Name | Holds |
|---|---|---|
| localStorage | `lector-prefs` | Settings (validated and clamped on read) |
| localStorage | `lector-position` | Journal of the reading place, replayed into the library on next start |
| localStorage | `lector-up-next`, `lector-updates`, `lector-sound`, `lector-library-view`, `lector-library-filter`, `lector-share-look`, small hint flags | Small UI state |
| IndexedDB | `lector-history` | Library items (with text, so they reopen without fetching) |
| IndexedDB | `lector-docs` | Parsed-document cache (150 MB cap, evicts oldest) |
| IndexedDB | `lector-files` | Original files kept for re-reading (300 MB cap) |
| IndexedDB | `lector-notes` | Notes, highlights, bookmarks |
| IndexedDB | `lector-shelves` | Shelves and reading states |
| App files | `files/voices/<pack>` | Downloaded neural voice packs |
| Extension | `chrome.storage.sync` `prefs`, `dictMeta`, `dict:<n>` | Settings and pronunciation entries |
| Extension | `chrome.storage.local` `errorCodes` | Error codes only (never page text), for the diagnostic report |
| Extension | Cache API | Natural voice files, in 32 MB parts keyed by query string (the Cache API drops `#fragments` and refuses one very large entry) |

Android cloud backup and device transfer are off. A backup is a file the user saves and restores; import validates every field.

## Where the hardening guards live

| Guard | Where |
|---|---|
| Zip, XML, HTML and PDF limits, name safety | `src/documents/limits.js`, `zip.js`, `pdf*.js` |
| Address rules (schemes, ports, private hosts, redirects) | `src/shared/url-safety.js`, `mobile/web/lib/article.js` |
| Message validation between extension pages | `src/shared/validate-message.js` |
| Book scripts and remote loads (sandboxed frames, per-chapter CSP) | `mobile/web/vendor/foliate-js`, patches marked `LECTOR PATCH` |
| Link and navigation guard | `mobile/web/lib/links.js`, `MainActivity.java` |
| Backup validation | `mobile/web/lib/backup.js` |
| Timeouts, supersession and worker restarts | `mobile/web/lib/documents.js`, `book.js`, `covers.js` |
| Uncaught-error handler (one plain toast, log in `window.__lectorFaults`) | `mobile/web/lib/faults.js` |
| Damaged-row repair, retry on failed IndexedDB open | `lib/idb-open.js`, `history.js`, `doc-cache.js`, `file-store.js` |
| Service stall watchdogs and decision rules | `ReaderService.java`, `ReaderGuards.java` |
| Download and unpack rules | `NetRules.java`, `TarRules.java`, `VoiceCatalog.java` |
| Network allowlist and worker network guard (extension) | `src/shared/network.js`, `src/engines/net-guard.js` |
| Content Security Policies | `src/manifest.json`, `mobile/web/index.html` |

The tests that exercise these (`test/safety.test.js`, `test/hostile.test.js`, `test/harden.test.js`, `test/robust/`) are described in the README. Details and limits are in [SECURITY.md](../SECURITY.md).

## Exports

The web layer builds a card or video `spec` (`mobile/web/lib/exporter.js`) and the `Exporter` plugin renders it natively: a PNG card, an audio file made with the chosen voice, or an MP4 that combines the card with audio and word timings. Clips are limited in length, and progress and cancel are reported to the UI.
