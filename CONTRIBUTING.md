# Contributing

Lector is a small, security-minded project. Bug reports, suggestions and pull requests are welcome.

## Reporting

- **Bugs and ideas:** open an issue. For a bug in the Chrome extension, attach the diagnostic report (Settings, About, Show diagnostic report); it contains no page text.
- **Security problems:** do not open a public issue. Use GitHub's private vulnerability reporting (see [SECURITY.md](SECURITY.md)).

## Setting up

Lector needs **Node 24 or newer**. Older versions fail the pronunciation-pack tests because they lack regular-expression modifiers. If your Node is older, prefix commands with `npx -y -p node@24 --`.

```
npm ci --ignore-scripts
npm run verify        # the quick gate: tests, build, bundle check, smoke test, hostile files (what CI runs)
npm run check         # the full gate before a release: verify plus the Android web build and browser guards
cd mobile && npm ci --ignore-scripts && npm run build   # the Android web layer
```

`npm run check` needs Playwright with Chromium. The Android app also needs the Android SDK and JDK 21; see the README for the full build. A pull request should leave `npm run verify` and `cd mobile && npm run build` passing.

## Pull requests

- Keep changes small and focused, and say what changed and why. Add or update tests for behaviour changes.
- Every commit needs a Developer Certificate of Origin sign-off (`git commit -s`).
- Discuss new dependencies in an issue first. Runtime dependencies must be MIT, Apache-2.0, BSD or GPL-3.0-compatible, listed in `THIRD_PARTY_NOTICES.txt`, and added to the allow-list in `test/rules.test.js`.
- Keep the privacy promises: no accounts, no analytics, no server or proxy, and no network use beyond what the README lists. The extension has one network module; do not call `fetch` elsewhere.
- Do not add `innerHTML`, `eval` or similar to extension code (`test/rules.test.js` enforces this); build DOM with `createElement` and `textContent`.
- Do not delete superseded code outright if it may be wanted again; move it into an `_obsolete/` folder beside it.

## Style

- Canadian spelling in code comments, docs and interface text; plain, direct interface copy; no em dashes in user-facing text.
- Interface text goes through `src/_locales/en/strings.json` (extension) and the existing copy helpers (Android), not string literals scattered through the code.
- Values live in `src/constants.js`; design tokens are described in [docs/design.md](docs/design.md).
- Storage keys and IndexedDB names start with `lector-`.
- Source files carry `SPDX-License-Identifier: GPL-3.0-or-later`.

## Vendored code

`mobile/web/vendor/foliate-js` is pinned and patched. Every local change is marked `LECTOR PATCH` (security patches are marked `LECTOR PATCH (security)`). When updating it, re-apply each marked patch and re-check book opening on a device.

## Tests and test documents

- Test documents are generated in code (see `test/hostile/make-hostile.mjs` and `test/robust/`). **Never commit copyrighted documents** or real personal files.
- Never commit keys, tokens, keystores for release signing or passwords. Release signing material is supplied to CI as repository secrets only (the checked-in debug keystore is for local test builds).

## Forks

The GPL covers the code, not the name or icon. A fork must use a different name and icon so copies cannot pass themselves off as Lector.
