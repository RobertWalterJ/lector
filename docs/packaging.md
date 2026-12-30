# Packaging notes

Rule: all code is packaged and nothing executes from a remote URL.

## Bundles and the shipped package

- One bundle per entry point, built by `scripts/build.mjs` with esbuild (`format: iife`, `target: chrome142`, no minification, so the shipped code can be read):
  `background.js`, `extractor.bundle.js`, `sidepanel/sidepanel.js`, `welcome/welcome.js`, `options/options.js`.
- `extractor.bundle.js` is one self-contained IIFE with no `import` statements (checked by `scripts/check-bundle.mjs`).
- Page scripts are external files; no inline scripts (checked). The only worker is the Natural voice worker, below.
- Runtime dependency: `@mozilla/readability` 0.6.0 (Apache-2.0). `npm ci --ignore-scripts` works; nothing needs an install script.
- `dist/` contains no native binaries and no `onnxruntime-node` or `sharp` (checked).
- Remote URLs inside the bundle are limited to the SVG namespace, the project's own links, and five URLs inside Readability's comments / a JSON-LD string comparison. Each is listed in `scripts/check-bundle.mjs` with the review date; any new URL fails the check.
- `messages.json` is generated from `src/_locales/en/strings.json` (placeholders `$1`, `$2` become named placeholders).
- Icons are drawn by `scripts/make-icons.mjs` (pure Node), so they are reproducible from source.

## The Natural voice (Piper)

- One packaged worker, `piper-worker.js` (esbuild, iife, about 3 MB), started by the side panel with `new Worker(chrome.runtime.getURL('piper-worker.js'))`. It imports `net-guard.js` first. No Blob URLs.
- Runtime dependencies: `@mozilla/readability` 0.6.0, `onnxruntime-web` 1.22.0-dev.20250409-89f8206ba4 (exact), `phonemizer` 1.2.1 (embeds espeak-ng). The worker imports `onnxruntime-web/wasm` (processor only).
- Runtime files copied by `scripts/build.mjs` from `node_modules/onnxruntime-web/dist` into `dist/ort/`: `ort-wasm-simd-threaded.mjs` and `.wasm` (about 11 MB). The graphics-capable pair (`.jsep.`, about 21 MB) is not shipped; `check-bundle` fails if it is.
- The voices (63 MB each) are not packaged. They are downloaded on request from huggingface.co, pinned to one commit, hash-verified, and kept in the Cache API in 32 MB parts (part keys use a query string, never a #fragment).
- Package size: about 14.5 MB.

## Start-up smoke test

`scripts/smoke-test.mjs` (`npm run smoke`, part of `npm run verify`) loads the **shipped** files in `dist/` in jsdom, so a bundle that fails to start is caught even when every unit test passes. Pass a different folder to test a copy: `node scripts/smoke-test.mjs <distDir>`.

- Stand-ins: the chrome.* calls the pages make, a fake local voice, `caches`, `fetch` for packaged files only (any other address is refused), `crypto`, no-layout `Range` sizes. The speech worker is not started (a stand-in throws if anything tries).
- Checks: each page loads with no uncaught error, unhandled rejection or console error; the side panel shows its empty state, then a document after a read request (every block shown), reaches playing and stops, opens the options sheet on its three tabs, opens and closes the More menu, and shows the Natural voice card not yet downloaded; Welcome shows its three steps; Settings renders its four sections.
- Proven to fail: with the line that creates the playback controller deleted from a copy of the shipped side panel, it exits 1 ("controller is not defined"); with an element id removed from the page it exits 1. `test/page-ids.test.js` also checks, from the sources, that every element id a page script looks up exists in that page, that every translation key named in the pages exists, and that ids are unique.

## Android app

The Android web layer is built by `mobile/scripts/build-web.mjs`; PDF.js runs in its own worker bundle (`pdf-worker.js`), and the extension itself has no PDF reader. See `docs/architecture.md`.
