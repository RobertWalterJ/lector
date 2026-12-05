# Security policy

## Reporting a vulnerability

Please use GitHub's **private vulnerability reporting** on this repository (Security tab, "Report a vulnerability"). Do not open a public issue for a security problem. A first reply is sent within 7 days. Fixes ship as a normal staged release with a security note in the changelog.

## What the extension protects

- No page text, selected text or PDF text leaves the computer. There are no accounts, analytics or telemetry.
- The extension reads a page only when the user asks (toolbar click, hotkey or right-click). It has **no host permissions** and the permissions `activeTab`, `scripting`, `sidePanel`, `storage` and `contextMenus` only.
- The only network use is the one-time download of a Natural voice, when the person asks for it, from huggingface.co and its CDN (*.hf.co), pinned to one commit. Every file is checked against a SHA-256 hash and exact size before it is kept. Reading never contacts any server.

## Entry points and their protections (spec v6, section 8.12)

| Entry point | How it is reached | Protection |
|---|---|---|
| Messages between extension pages | `chrome.runtime.sendMessage` | Every handler checks `sender.id` and which extension page sent it, then validates the message with one shared validator (`src/shared/validate-message.js`). Unknown types, extra or missing fields, wrong types, oversized values and `__proto__` / `constructor` / `prototype` keys are dropped. Tested in `test/validate-message.test.js`. |
| Page content (extractor) | Injected on a user action | One self-contained script. It clones the page, strips scripts, event handlers and resource-loading elements first, and returns `textContent` only, as typed JSON blocks. It never fetches. The service worker re-validates the result as untrusted input before use. |
| Web page talking to the extension | `window.postMessage`, page scripts | The extension has no persistent content script and no `externally_connectable`, so pages cannot message it. |
| Reader rendering | Block text from a page | Built with `createElement` and `textContent` only. `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` and `eval` are banned and checked by `test/rules.test.js`. |
| Extension storage | `chrome.storage.sync` / `local` | Values are re-validated and clamped when read (`sanitizePrefs`). Page text is never stored. Only error *codes* are kept for the diagnostic report. |
| Pronunciation import | A text file the user picks | Size-capped (100 KB), parsed as plain text, validated line by line, previewed before anything is added, never rendered as HTML. |
| Content Security Policy | All extension pages | `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. No remote scripts. |
| Voice download | The "Download" button | One network module. https only; host allowlist (huggingface.co, *.hf.co) checked again after redirects; no cookies or referrer; size cap; SHA-256 verified; nothing stored on a mismatch. Tested in `test/network.test.js` and `test/model-store.test.js`. |
| Stored voice files | Cache API, this extension only | A verification record is checked on every load. A file whose bytes do not match is deleted and never served. |
| The speech worker | Started by the side panel (`piper-worker.js`) | Imports the network guard first (`scripts/check-bundle.mjs` fails the build if it is missing): inside the worker, requests to any address but this extension are refused, and XMLHttpRequest, WebSocket and EventSource are removed. The speech library can only read the verified store. The CSP forbids remote scripts. |
| Speech libraries | Bundled | Node-only packages and Node built-ins are replaced with an empty module at build time. `scripts/check-bundle.mjs` fails the build on any unreviewed URL. The runtime dependencies are only Readability, onnxruntime-web (exact version) and phonemizer; `npm audit` reports no advisories (2026-10-17). |
| PDF parsing | Not in this release | Planned for Phase 3; requirements are in spec section 5.2. |

## Known limits

- The extractor runs inside the page's document, so a page can try to influence what text is returned. That text is only ever displayed as text and spoken; it cannot run code in the extension.
- Selected-text reading through the right-click menu passes the selection through the service worker's memory for up to ten seconds.

## Repository and release security

See spec v6, section 7.4 and 7.5: hardware-key-protected publisher and GitHub accounts, branch protection, signed tags, CI that builds and tests only, Verified CRX Uploads with an offline signing key, no secrets in the repository.
