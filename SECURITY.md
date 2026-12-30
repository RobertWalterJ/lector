# Security policy

This file covers the Chrome extension and the Android app. The Android app and the shared document code are covered in the sections "Hostile files and links" and "Robustness" below.

## Reporting a vulnerability

Please use GitHub's **private vulnerability reporting** on this repository (Security tab, "Report a vulnerability"). Do not open a public issue for a security problem. A first reply is sent within 7 days. Fixes ship as a normal staged release with a security note in the changelog.

## What the extension protects

- No page text, selected text or PDF text leaves the computer. There are no accounts, analytics or telemetry.
- The extension reads a page only when the user asks (toolbar click, hotkey or right-click). It has **no host permissions** and the permissions `activeTab`, `scripting`, `sidePanel`, `storage` and `contextMenus` only.
- The only network use is the one-time download of a Natural voice, when the person asks for it, from huggingface.co and its CDN (*.hf.co), pinned to one commit. Every file is checked against a SHA-256 hash and exact size before it is kept. Reading never contacts any server.

## Entry points and their protections (Chrome extension)

| Entry point | How it is reached | Protection |
|---|---|---|
| Messages between extension pages | `chrome.runtime.sendMessage` | Every handler checks `sender.id` and which extension page sent it, then validates the message with one shared validator (`src/shared/validate-message.js`). Unknown types, extra or missing fields, wrong types, oversized values and `__proto__` / `constructor` / `prototype` keys are dropped. Tested in `test/validate-message.test.js`. |
| Page content (extractor) | Injected on a user action | One self-contained script. It clones the page, strips scripts, event handlers and resource-loading elements first, and returns `textContent` only, as typed JSON blocks. It never fetches. The service worker re-validates the result as untrusted input before use. |
| Web page talking to the extension | `window.postMessage`, page scripts | The extension has no persistent content script and no `externally_connectable`, so pages cannot message it. |
| Reader rendering | Block text from a page | Built with `createElement` and `textContent` only. `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` and `eval` are banned and checked by `test/rules.test.js`. |
| Extension storage | `chrome.storage.sync` / `local` | Values are re-validated and clamped when read (`sanitizePrefs`). Page text is never stored. Only error *codes* are kept for the diagnostic report. |
| Pronunciation import | A text file the user picks | Size-capped (100 KB), parsed as plain text, validated line by line, previewed before anything is added, never rendered as HTML. |
| Content Security Policy | All extension pages | `script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`. `connect-src` allows only the voice host. No remote scripts. |
| Voice download | The "Download" button | One network module. https only; host allowlist (huggingface.co, *.hf.co) checked again after redirects; no cookies or referrer; size cap; SHA-256 verified; nothing stored on a mismatch. Tested in `test/network.test.js` and `test/model-store.test.js`. |
| Stored voice files | Cache API, this extension only | A verification record is checked on every load. A file whose bytes do not match is deleted and never served. |
| The speech worker | Started by the side panel (`piper-worker.js`) | Imports the network guard first (`scripts/check-bundle.mjs` fails the build if it is missing): inside the worker, requests to any address but this extension are refused, and XMLHttpRequest, WebSocket and EventSource are removed. The speech library can only read the verified store. The CSP forbids remote scripts. |
| Speech libraries | Bundled | Node-only packages and Node built-ins are replaced with an empty module at build time. `scripts/check-bundle.mjs` fails the build on any unreviewed URL. The runtime dependencies are only Readability, onnxruntime-web (exact version) and phonemizer; `npm audit` reports no advisories (2026-10-17). |
| PDF parsing | Android app only (see "Hostile files and links") | Not available in the extension. |

## Known limits

- The extractor runs inside the page's document, so a page can try to influence what text is returned. That text is only ever displayed as text and spoken; it cannot run code in the extension.
- Selected-text reading through the right-click menu passes the selection through the service worker's memory for up to ten seconds.

## Repository and release security

The intended practice: hardware-key-protected publisher and GitHub accounts, branch protection, signed tags, CI that builds and tests only, Verified CRX Uploads with an offline signing key, and no secrets in the repository. Android release keys are supplied to CI only as repository secrets.

## Hostile files and links (Android app and shared document code)

Every document, book, web page, shared text, address and backup is treated as hostile. Nothing in one can run code, load a remote resource, move the app to another page, or use more than a fixed amount of memory or time.

### What is defended, and how

| Threat | Defence | Where |
|---|---|---|
| Zip bombs, many entries, lying sizes, ratio bombs | Entry headers are read without inflating; entry count, declared total, per-part size, total size and compression ratio are checked first; a lying size cannot write past its declared length | `src/documents/zip.js` |
| Zip-slip names | Traversal, absolute, backslash, drive-letter, control-character and over-long names are skipped | `isSafeEntryName` |
| XML bombs and XXE (EPUB, FB2, DOCX, NCX, OPF) | External, parameter and recursive entities refused before parsing; depth and size capped | `src/documents/limits.js`, `zip.js`, `mobile/web/lib/book.js` |
| Deep nesting (XML and HTML) | Depth counted before parsing; too deep is refused as unreadable | `markupDepth` |
| Scripts and remote loads in books | Frames sandboxed with `allow-same-origin` only (no scripts); chapters cleaned and given a CSP that allows only blob and data resources; external resources return empty | patched `mobile/web/vendor/foliate-js` |
| Huge text, paragraphs, words, control and bidi characters | Block counts, line and word lengths capped; control and tag characters stripped; binary files refused as text | `src/documents/index.js`, `src/extractor/blocks.js` |
| PDF abuse | Script and form features off (`isEvalSupported`, `enableXfa` false), page count, page size, image size and text size capped, PDF worker killed after 10 minutes | `src/documents/pdf*.js`, `mobile/web/lib/documents.js` |
| Slow books | 60 second open timeout and 3 minute text budget | `mobile/web/lib/book.js` |
| Article addresses | http and https only, no credentials, ports 80, 443, 8080, 8443 only, no private, loopback, link-local or single-label hosts, at most 5 redirects, each hop rechecked, sizes capped | `src/shared/url-safety.js`, `mobile/web/lib/article.js` |
| Links inside documents | A click guard stops all navigation; the Java WebView client drops any non-app address; external links open in the system browser only after a tap, http and https only | `mobile/web/lib/links.js`, `MainActivity.java`, `ShareInPlugin.java` |
| Shared files and intents | `content:` URIs only, our own providers refused, stale inbox files purged | `FileInPlugin.java` |
| Voice pack downloads | Redirects only to GitHub hosts over https, size pinned, SHA-256 checked before unpacking; unpacker refuses traversal, absolute names, links and devices, caps entries and bytes | `VoiceCatalog.java`, `NetRules.java`, `TarRules.java` |
| Updates | Only the asset that was checked, from GitHub hosts, size and SHA-256 verified; Android's signature check is the final gate | `UpdaterPlugin.java` |
| Backups | Every field validated and clamped on import | `mobile/web/lib/backup.js` |
| Export file names | Reduced to `a-z`, `0-9` and `-`, 40 characters, in the app's own cache folder | `ExporterPlugin.java` |
| Page policy | Mobile CSP with no inline script, no eval and no remote hosts; referrer off; cleartext traffic off | `mobile/web/index.html`, `network_security_config.xml` |

### Limits

All document limits are in `src/documents/limits.js`; address limits are in `src/shared/url-safety.js`; Java limits are in `TarRules.java`, `NetRules.java` and `UpdaterPlugin.java`.

| Limit | Value |
|---|---|
| Document file | 60 MB (books 120 MB) |
| Zip entries | 20,000 |
| Zip part, unpacked | 40 MB |
| Zip total, unpacked | 200 MB |
| Zip declared total | 2 GB |
| Zip compression ratio | 1000 to 1 (checked above 1 MB) |
| Entry name | 512 characters |
| XML nesting | 256 |
| HTML nesting | 3000 |
| XML size | 40 million characters |
| PDF pages | 5000 |
| PDF page size | 14,400 points |
| PDF text | 4 million characters |
| PDF time | 10 minutes |
| Line | 20,000 characters |
| Word | 200 characters |
| Article HTML | 8 million characters |
| Article PDF | 60 MB |
| Redirects | 5 |
| Address | 2048 characters |
| Backup items, notes, up next | 5000, 50,000, 500 |
| Voice pack entries | 2000 |
| Voice pack unpacked | 4 times the archive plus 64 MB |
| Update file | 400 MB |

### Running the hostile tests

    npm run hostile:files   # write the corpus to test/hostile/out/ (ignored by git)
    npm run hostile         # open every file in its own process with a 1.5 GB heap cap
    npm run hostile:big     # also the multi-hundred-megabyte cases
    npm test                # includes test/safety.test.js and test/hostile.test.js
    npm run verify          # runs all of the above plus the build checks

Every file is generated by `test/hostile/make-hostile.mjs`. No real or copyrighted document is stored. A file passes when it opens or fails with a plain error code, within 120 seconds, without a network request or a script running. Android rules have JUnit tests under `mobile/android/app/src/test`.

### Known limits

- A public host name that resolves to a private address cannot be detected from the web layer. Redirect hops are checked by name and address literal only.
- The native HTTP client downloads a response before its size can be checked; the Content-Length header is checked first and a final size check follows.
- The updater's saved token is kept in ordinary app storage, which Android protects per app.
- A very large text file or book can still use several hundred megabytes while it is turned into blocks.
- The mobile CSP and the script-free book frames must be checked on a device after each Capacitor or foliate-js update.

## Robustness

A crash, hang or soft-lock is a safety problem for a reading app: a person who cannot get out of a screen, or who loses their place, stops trusting it. What is defended:

- **Nothing waits for ever.** The PDF worker is ended after 60 s of silence (10 minutes overall) and when a newer open or Back supersedes it; the Pages view and cover maker time their renderer and restart it after repeated failures; every open has a 90 s ceiling with a plain message; the web side of the reader watches the Android service and ends "playing" or "preparing" that has gone quiet; a plugin call that never returns cannot block later ones.
- **Uncaught errors are caught.** One handler (`mobile/web/lib/faults.js`) turns any stray error or rejection into one plain toast and a record in `window.__lectorFaults`, and the app carries on.
- **Damaged saved data is mended or left out.** Library rows, the document cache, the file store, shelves, notes and settings are checked on read; one bad row never hides the rest, and a failed IndexedDB open is retried instead of remembered.
- **The reading place survives a kill.** It is journalled to one small localStorage entry the moment it moves and replayed into the Library at the next start. Library writes are single transactions, so a position write cannot be overwritten by a stale copy.
- **Android service.** An empty queue says so; a sentence with no speakable sound is silence, not a failed reading; a dead writer thread, a failed audio track or a silent system voice ends in an error the screen shows (the audio track is restarted twice first); a user pause is not undone by audio focus returning.
- **Tests.** `npm run check` runs `test/harden.test.js` (in `npm test`) and the browser guards in `test/robust/`; see the README Testing section.
- **Known limits.** The Android service changes are covered by plain-Java unit tests for the decision rules only; the service itself was not run on a device in this round. `PlaybackController`, the shared browser fallback, was not changed.
