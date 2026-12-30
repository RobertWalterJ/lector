# Lector

Private, on-device read-aloud for Android and Chrome. Lector reads web pages, documents and books aloud and highlights the sentence (and, where the voice reports it, the word) as it goes. It is built for dyslexic readers and for anyone who takes things in better by listening.

- **Private.** No accounts, no analytics, no tracking. Documents, text and reading history stay on the device.
- **Complete.** It reads every word. It never summarizes, paraphrases, translates or rewrites.
- **Free and open source** under GPL-3.0-or-later.

Lector has two front ends that share one reading core (`src/`):

- an **Android app** (Capacitor shell, `mobile/`), the main product;
- a **Chrome extension** (Manifest V3 side panel, `src/`), which reads the current page or selection.

## Features

- Read web pages (from a shared link, the clipboard or a paste box), PDFs, EPUB, MOBI/AZW3, FB2, comics (CBZ), Word (.docx), and plain text or Markdown.
- Sentence and word highlighting, a "back to reading" shortcut, contents and page navigation, in-document search, notes and bookmarks.
- A library with shelves, an Up next queue, and a reading place that survives the app being killed.
- Reading continues with the screen off, with lock screen and Bluetooth controls (Android).
- Scanned pages and photos are read with on-device text recognition (Android).
- Export a passage or a whole document as audio, a quote card or a short video (Android).
- A pronunciation dictionary with built-in packs (planning, law, finance, transit, academic citations) and your own entries.
- Four page colours (White, Paper, Mist, Night), adjustable text size and spacing, a dyslexia-friendly default typeface (Atkinson Hyperlegible Next).
- Protected (DRM) books are detected and left alone. Lector never decrypts anything.

## Privacy

- There are no accounts and no telemetry. Nothing you read is uploaded.
- The network is used only for: a web page or PDF address you ask Lector to read; downloading a voice pack you choose (size and SHA-256 are checked before use); and checking GitHub for a newer Lector release. The Chrome extension's only network use is the voice download.
- Android cloud backup and device transfer are switched off for the app.
- All of this is enforced in code and covered by tests; see [SECURITY.md](SECURITY.md).

## Voices

- **System voices.** The device's own text-to-speech (offline voices only).
- **Neural voices (Android).** Downloadable [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) packs that run on the device: Supertonic (10 voices, OpenRAIL-M model weights), Piper (Alba, Cori and Joe; CC BY 4.0, public domain and CC0), and Kokoro (Bella, Michael, Emma; Apache-2.0). Voices are labelled "quick" or "slower" by how well they keep up on a phone.
- **Natural voice (Chrome extension).** Small Piper voices that run in the browser through onnxruntime-web: Alba, Jenny (Dioco), Cori and Joe.

Licences and credits for every voice and library are in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).

## Install

**Android.** Download the latest APK from [GitHub Releases](https://github.com/RobertWalterJ/lector/releases), or follow the repository with [Obtainium](https://obtainium.imranr.dev/) so updates arrive as they are published. Allow "install unknown apps" for the app you install from. The app also has an in-app updater (Settings) that uses a GitHub read-only token you save on the device.

**Chrome extension.** Not published to the Chrome Web Store. Build it (below), open `chrome://extensions`, turn on Developer mode, choose Load unpacked and select the `dist` folder. Chrome 142 or newer. Press Alt+Shift+R on any article.

| Keys (extension) | Action |
|---|---|
| Alt+Shift+R | Open the reader and read this page |
| Alt+Shift+S | Read selected text |
| Alt+Shift+P | Play or pause |
| Alt+Shift+. | Skip forward one sentence |
| Space, Left, Right, R, H | In the reader: play/pause, sentence back/forward, repeat, next heading |

## Build from source

Requires Node 24 or newer (older versions fail the pronunciation tests, which use regular-expression modifiers).

```
npm ci --ignore-scripts
npm run verify        # tests, build, bundle check, smoke test, hostile files
npm run build         # writes the Chrome extension to dist/
```

Android app:

```
cd mobile
npm ci --ignore-scripts
./scripts/fetch-sherpa-onnx.sh   # pinned neural-voice library, SHA-256 checked
npm run build                    # web layer into mobile/www/
npm run sync                     # build, then copy into the Android project
npm run apk                      # debug APK (needs the Android SDK and JDK 21)
```

Or open `mobile/android` in Android Studio after `npm run sync`. Release builds are signed with a key supplied through the `LECTOR_KEYSTORE` and `LECTOR_KEYSTORE_PASSWORD` environment variables; without them only debug builds are made. Never commit a release key.

## Repository layout

```
src/              shared reading core and the Chrome extension
  documents/      PDF, EPUB, Word and text readers, hostile-input limits
  extractor/      web page to typed blocks (Readability)
  playback/       sentence splitting, chunking, document model, controller
  reader/         reading surface and highlighting
  pronunciation/  dictionary, rules and packs
  engines/        speech engine interface, system and Piper engines
  background/ sidepanel/ welcome/ options/   extension pages
  shared/         message validator, storage, i18n, the one network module
mobile/
  web/            Android web layer (main.js, lib/ logic, ui/ screens)
  android/        Capacitor project and native plugins (Java)
  scripts/        web build, sherpa-onnx fetch, icons
  design/         UI mockups and screenshots
test/             unit tests, hostile-file corpus, browser guards (test/robust)
scripts/          extension build, bundle checks, smoke test, dev harness
docs/             architecture, design, decisions, packaging, accessibility
```

## Architecture

See [docs/architecture.md](docs/architecture.md) for how the pieces fit together, from a file or link to highlighted speech. Design principles and tokens are in [docs/design.md](docs/design.md), and the reasons behind major choices, with measurements, are in [docs/decisions.md](docs/decisions.md).

## Testing

- `npm run verify` is the quick gate: unit tests, extension build, bundle check, smoke test and the hostile-file corpus. It needs only Node 24 and is what CI runs.
- `npm run check` is the full gate before a release. It runs `verify`, builds the Android web layer, then the browser guards in `test/robust/` (needs Playwright with Chromium, about two minutes):
  - `npm run regress`: one check per hang or soft-lock that was fixed.
  - `npm run monkey`: seeded random taps, keys, Back presses and opens; nothing may be left stuck. A failure prints the seed (`npm run monkey -- --seed 3 --steps 600` replays it).
  - `npm run torture`: generated large, deeply nested, right-to-left and damaged documents opened through the full app within a time budget.
  - `npm run recovery`: damaged settings and database rows, a kill mid-save, storage that refuses to open.
  - `npm run perf`: open-time budgets and a heap-growth check.
- Android decision rules are plain Java with JUnit tests in `mobile/android/app/src/test`. The rest of the reading service needs a device; see [docs/decisions.md](docs/decisions.md) for what to check by hand.

## Security

Every document, link and backup is treated as hostile. See [SECURITY.md](SECURITY.md) for the defences, limits and how to report a vulnerability privately.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

GPL-3.0-or-later; see [LICENSE](LICENSE). The licence covers the code, not the name or icon: forks must use a different name and icon. Bundled and downloaded components keep their own licences ([THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)).

Lector is a reading aid. It makes no claim to treat, improve or diagnose dyslexia or any other condition.
