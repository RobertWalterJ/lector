# Testing, security checks and benchmarks

This is the map of everything that checks Lector, how to run each part, what it covers, and the latest results. The results below were measured on 2026-12-30 at commit 042a5dc plus the changes of that day (see "Findings and fixes").

## Which command to run

| Command | What it does | Time | In CI |
|---|---|---|---|
| `npm run verify` | Unit tests, extension build, bundle check, smoke test, hostile corpus (121 files) | about 1.5 min | every push and pull request, and the Android build waits for it |
| `npm run check` | `verify`, the mobile build, then the browser guards: regress, recovery, torture, perf, monkey | several minutes | weekly (slow checks) |
| `npm run security` | Security suite (`test/security/`): Android manifest and MASVS checks, CSP evaluation, workflow rules, secret patterns, dangerous APIs | 5 s | Security workflow |
| `npm run audit` | `npm audit` for production dependencies, root and `mobile/` | 10 s | Security workflow |
| `npm run audit:osv` | Every locked npm package and Gradle coordinate looked up in OSV (needs internet) | 20 s | Security workflow |
| `npm run lint:security` | ESLint with `eslint-plugin-security` and `eslint-plugin-no-unsanitized` over `src/` and `mobile/web/` | 15 s | Security workflow (informational) |
| `npm run csp` | Content Security Policy evaluation of the app page and the extension manifest | 1 s | part of `npm run security` |
| `npm run fuzz` | Property-based fuzzing with fast-check (`FUZZ_RUNS=2000` for a long run, `FUZZ_SEED=n` to replay) | 10 s | weekly (2000 runs) |
| `npm run fuzz:coverage` | Optional coverage-guided fuzzing with Jazzer.js (`npm i --no-save @jazzer.js/core` first) | 2 min | weekly |
| `npm run bench` | Benchmarks, written to `test/bench/results/latest.json` and `latest.md` (`-- --quick` for a fast pass) | 4 min | weekly |
| `npm run bench:compare` | Compares the last run to `test/bench/baseline.json`; fails on a regression over 3x and 5 ms | 1 s | weekly |
| `npm run coverage` | Unit tests with V8 coverage, reported by directory | 30 s | weekly |
| `npm run complexity` | Top 15 functions by cyclomatic complexity | 10 s | weekly |
| `npm run loc` | Lines of code by module | 1 s | weekly |
| `npm run mutation` | Stryker mutation sample on the sentence splitter, chunker and URL safety | 6 min | weekly |

Node 24 is needed (the unit tests rely on it). The browser guards and the startup benchmark need Playwright's Chromium (`npx playwright install chromium`).

## What each suite covers

- **Unit tests** (`test/*.test.js`, 1,111 tests): behaviour of the shared core, the app's `lib/` code, the Java-free parts of the plugins' contracts.
- **Hostile corpus** (`test/hostile/`): 121 generated files (zip bombs, XML bombs, zip-slip names, deep nesting, binary noise, hostile backups) opened one per process with a memory cap.
- **Browser guards** (`test/robust/`): random-tap monkey, torture, recovery from killed state, performance budgets, regression flows.
- **Security suite** (`test/security/*.sec.js`): reads the Android manifest, network security config, file provider paths, WebView code, Gradle signing, the capacitor config, both CSPs, every workflow file and every tracked file. Findings the project accepts are written as `it.todo` with the reason.
- **Fuzzing** (`test/fuzz/*.fuzz.js`): fast-check properties. Text pipeline: the sentence splitter, chunker (`splitToLimit`), `decodeText`, pasted-text blocks, word breaking, in-document search and pronunciation rules (no throw, ordered spans, no lost non-whitespace characters, no lone surrogates, idempotence, limits, time bounds). File readers: `openDocument` on arbitrary and mutated bytes, zip inspection, XML helpers, Word and EPUB parsers on generated content, PDF layout on random geometry, backup import (including prototype pollution). Addresses: `checkFetchUrl` and `safeLinkUrl` (private IPv4 in every notation the URL parser accepts, IPv6 forms, credentials, ports, control characters). A regular expression denial of service battery times every expression flagged by ESLint and Semgrep on hostile input.
- **Jazzer.js targets** (`test/fuzz/jazzer/`): coverage-guided byte fuzzing of the same invariants.
- **Benchmarks** (`test/bench/`): see "Benchmarks".
- **Java unit tests** (`mobile/android/app/src/test`): `ChunkerTest`, `NetRulesTest`, `ReaderGuardsTest`, `SonicTest`, `SpeechTextTest`, `TarRulesTest`. They run in CI with `gradle testDebugUnitTest`. All 33 tests also pass when compiled with plain `javac` and JUnit 4.13.2 (done on 2026-12-30, because this machine has no Android SDK).

## Findings and fixes from this round

Bugs found by the new tools, with their status:

| # | Where | Finding | Found by | Status |
|---|---|---|---|---|
| 1 | `src/playback/chunker.js` `hardSplit` | A hard split at a space kept the space and ran one unit over the engine limit (`splitToLimit('O. Reg.', 2)` gave a piece of 3). | fast-check | Fixed, test `test/chunker-limit.test.js` |
| 2 | `src/documents/pdf-layout.js:341` | The dotted-leader (contents page) test `(\.\s?){5,}` was quadratic: a paragraph of 60,000 dots took 10 s, so a hostile PDF could stall opening. | ReDoS battery (flagged by ESLint and Semgrep) | Fixed with `{5,40}` (same result, proven equivalent in the battery); test in `test/fuzz/redos.fuzz.js` |
| 3 | `src/documents/limits.js` `hasDangerousEntities` | The entity-declaration regular expression was quadratic on `<!ENTITY` followed by spaces (1.5 s at 60,000, minutes at megabytes in a hostile EPUB or DOCX part). | ReDoS battery | Fixed: a linear hand-written scan; the old version is kept as an oracle and the two agree on 3,000 random inputs |
| 4 | `src/extractor/blocks.js:8` | The invisible-character class contained literal bidirectional control characters in the source ("Trojan Source" risk). | eslint-plugin-security `detect-bidi-characters` | Fixed: written as `\u` escapes (checked equal for all 65,536 code units) |
| 5 | `UpdaterPlugin.java` | The GitHub token is stored in plain private SharedPreferences. | MASVS review | Open, low (see the checklist) |
| 6 | `.github/workflows/build.yml` | Actions pinned to mutable tags (`@v4`). | Semgrep, Scorecard rules | Fixed: every action pinned to a full commit SHA |
| 7 | `mobile/android/app/lector-debug.keystore` | The debug signing key and its password (`android`) are in a now public repository. | Review | Open, needs the owner (see "What needs the repository owner") |

Not bugs, recorded so they are not rediscovered: `piper-frontend.js:12` (`PUNCT_SPLIT`) and the trailing-space strip in `dictionary.js` are quadratic on a run of tens of thousands of spaces, but `cleanText` collapses every run of whitespace to one space before text reaches them, so it cannot arrive. The battery skips those inputs for those two on purpose.

## Dependency audit

| Check | Result |
|---|---|
| `npm audit --omit=dev`, root | 0 vulnerabilities |
| `npm audit --omit=dev`, `mobile/` | 0 vulnerabilities |
| `npm audit`, root, all dependencies | Before: 7 (1 critical `vite`, 1 high `parse5`, 5 moderate). `npm audit fix` raised `vite` 8.3.4 to 8.4.6, `parse5` 8.0.1 to 8.1.1 and a few build-only packages. All were dev-only (test runner and jsdom); `npm run verify` stays green. After: 5 moderate (`minimatch`, `qs`) inside `@stryker-mutator/core`, dev only, no fix published. |
| `npm audit`, `mobile/`, all dependencies | `@capacitor/cli` 9.1.0 depends on `tar` 7.5.24 (high advisories on symlink extraction). Dev tooling only; it never extracts untrusted archives. `npm audit fix` updated `minimatch` and friends; `tar` needs a Capacitor CLI release that moves to tar 8. Left for Dependabot. |
| OSV-Scanner v2 (binary) over both lockfiles | Read both lockfiles (434 and 104 packages) but could not reach api.osv.dev from this build machine (blocked by the network proxy), so it reported nothing. Not a clean result. `scripts/osv-scan.mjs` does the same lookup (plus the Gradle coordinates) and runs in the Security workflow. |
| Gradle dependencies | `androidx.*`, `media:1.7.1`, `commons-compress:1.27.1`, `mlkit text-recognition:16.0.1`, sherpa-onnx 1.13.8 (pinned file with SHA-256), Android Gradle plugin 9.4.1. Not checked against OSV locally for the reason above; checked in CI by `osv-scan.mjs` and watched by Dependabot. |

## Static analysis

**ESLint** (`eslint.security.config.js`, `eslint-plugin-security` 4.2.1, `eslint-plugin-no-unsanitized` 4.1.5): 0 errors, 271 warnings over `src/` and `mobile/web/`.

| Rule | Count | Triage |
|---|---:|---|
| `detect-object-injection` | 218 | False positives as a class: bracket access with keys the code itself builds (counters, enum maps). The one place user keys reach objects, backup import, is fuzzed for prototype pollution. |
| `detect-possible-timing-attacks` | 26 | False positives: string comparisons of UI state, no secret is compared. |
| `detect-unsafe-regex` | 16 | False positives except the two fixed above. Every flagged expression is timed in `test/fuzz/redos.fuzz.js`. |
| `detect-non-literal-regexp` | 4 | `limits.js:143` builds from a numeric constant; `dictionary.js` compiles pack rules (packaged and reviewed) and user entries escaped as literals. |
| `detect-bidi-characters` | 5 | Real, fixed (finding 4). |
| `no-unsanitized/*`, `no-eval`, `no-new-func`, `detect-eval-with-expression` | 0 | Clean. `test/rules.test.js` and the security suite also ban `innerHTML`, `eval` and friends. |

**Semgrep 1.190** with the rule sets from the semgrep-rules repository (javascript, java, generic secrets, yaml github-actions, html, problem-based packs; the registry packs `p/javascript` and so on could not be downloaded from here, so the same rules were taken from GitHub): 566 rules over 269 files, 45 findings after the workflow fix (50 before).

| Rule | Count | Triage |
|---|---:|---|
| `github-actions-mutable-action-tag` | 6 (fixed) | Real; actions are pinned now. |
| `detect-redos` | 7 | Two real (fixed, findings 2 and 3 above came from this class); the rest false positives, timed. |
| `jquery-insecure-method` | 8 | False positive: `Element.append()` on plain DOM, no jQuery in the project. |
| `html-in-template-string`, `playwright-setcontent-injection` | 9 | False positive: build-time icon scripts (`mobile/scripts/icons/`) that render their own SVG. Not shipped. |
| `detect-non-literal-regexp` | 6 | As above. |
| `unsafe-dynamic-method` | 4 | False positive: `V[name]` and `BUILDERS[id]` index internal tables with internal keys; `globalThis[name]` runs with a constant name (`EXTRACTOR_GLOBAL`). |
| `no-replaceall` | 3 | False positive (Chrome 142 and Android WebView support it). |
| `missing-template-string-indicator` | 3 | False positive (template text with `${}` is intended). |
| `exported_activity` | 2 | Accepted: the launcher activity and the "Save for later" share target must be exported. |
| `manifest-usesCleartextTraffic-ignored-by-nsc` | 1 | Informational: the network security config already forbids clear text. |
| `no-stringify-keys`, `detect-non-literal-fs-filename` | 2 | Dev scripts only. |

**CodeQL** (JavaScript/TypeScript and Java/Kotlin, `security-extended`) runs in `.github/workflows/codeql.yml` once the workflow is on GitHub; no local result exists yet.

**Secrets**: gitleaks 8.30.1 over all history (44 commits reachable from all refs, 6.5 MB): no leaks. The Security workflow repeats the scan on every push with a SHA-256 checked binary. `test/security/repo.sec.js` also scans tracked files for private keys, cloud keys and tokens.

## OWASP MASVS review (Android)

Checked against the manifest, resources, Java and Gradle files. "Test" names the check in `test/security/android.sec.js` that keeps the item true.

| # | Area | Check | Result |
|---|---|---|---|
| 1 | Manifest | Not debuggable; `allowBackup=false`; `fullBackupContent=false`; data extraction rules exclude every domain from cloud backup and device transfer | Pass (test) |
| 2 | Manifest | Permissions limited to INTERNET, REQUEST_INSTALL_PACKAGES, FOREGROUND_SERVICE (+ media playback), POST_NOTIFICATIONS, WAKE_LOCK, CAMERA; camera feature optional | Pass (test). REQUEST_INSTALL_PACKAGES is for the self-updater and is not allowed on Google Play; fine for GitHub and Obtainium distribution. |
| 3 | Manifest | minSdk 26, targetSdk 37 | Pass |
| 4 | Network | `usesCleartextTraffic=false`; network security config forbids clear text, trusts system roots only, no user CAs, no debug overrides | Pass (test). No certificate pinning: the app talks to GitHub only, through native code that checks hosts and redirects. Reasonable. |
| 5 | Network | `http://` literals in Java; custom TrustManager or hostname verifier; redirects followed by hand with each hop checked | Pass (test) |
| 6 | WebView | File access, content access, file-URL access all off; no `addJavascriptInterface`; no mixed content; `CapacitorHttp` disabled; navigation away from the app's own address dropped; remote debugging only in debuggable builds | Pass (test) |
| 7 | WebView | `config.xml` carries `<access origin="*">` | Info: it only affects the Cordova plugin allow list, which Capacitor does not use. Could be removed. |
| 8 | Components | Exported components limited to the launcher activity, the "Save for later" alias and the Quick Settings tile; the tile service requires `BIND_QUICK_SETTINGS_TILE`; the reader service is not exported; no receivers | Pass (test). The "Read aloud" selection alias was removed in this release, which shrinks the surface. |
| 9 | Components | The "Open with" filter accepts `content:` only and is not BROWSABLE, so a web page cannot start it; no custom scheme or http deep links | Pass (test) |
| 10 | Components | Incoming shares and files are untrusted | Pass by design: `FileInPlugin` takes `content:` URIs only, refuses the app's own providers (SECURITY.md); everything then goes through the hostile-file defences (121-file corpus) |
| 11 | File providers | Three providers, none exported, authorities per app id | Pass (test) |
| 12 | File providers | Updates and exports share one cache folder each | Pass (test) |
| 13 | File providers | `file_paths.xml` (the camera plugin's) shares whole app-private folders (`path="."`) | Accepted, low: the provider is not exported and URIs are granted one at a time by the camera flow. Could be narrowed to a `camera/` sub-folder. |
| 14 | Storage | App data in private storage; no external storage permission; exports go through share sheet with temporary read grants | Pass |
| 15 | Crypto and storage | The updater's GitHub token is stored in plain private SharedPreferences | **Fail, low** (`it.todo` in the security suite). Mitigations: app-private, backup excluded, release builds not debuggable, token length and character checked, never logged, never in a URL, and dropped on the redirect to the download host (test). Fix: wrap with an Android Keystore AES-GCM key. Since the repository is public the token is probably no longer needed at all; see below. |
| 16 | Updates | The updater verifies size, SHA-256, package name, signing certificate and a higher version code before installing, and talks only to api.github.com and the release download hosts | Pass (code review) |
| 17 | Signing | The release key comes from the environment (CI secret) only; no release key or password in the repository; release builds are not debuggable | Pass (test) |
| 18 | Signing | A debug keystore with the public password `android` is committed | **Fail, low, needs owner**: debug builds only, but the repository is public now, so anyone can sign an APK that Android treats as an update to a debug-signed install. Anyone installing the release APK is unaffected. |
| 19 | Resilience | Release minification off (`minifyEnabled false`) | Info (`it.todo`): no obfuscation, which is fine for open source. |
| 20 | Build | Gradle wrapper and sherpa-onnx download checked by SHA-256 | Pass |

## Content Security Policy evaluation

`scripts/csp-evaluate.mjs` applies the rules of Google's CSP Evaluator (script-src bypasses, unsafe-inline and unsafe-eval, wildcards, missing object-src and base-uri, JSONP-capable hosts).

| Policy | High | Medium | Info |
|---|---:|---:|---|
| Android app, `mobile/web/index.html` | 0 | 0 | `wasm-unsafe-eval` (needed to compile WebAssembly; it does not allow `eval()`); `style-src 'unsafe-inline'` (styles only); `frame-ancestors` cannot be set in a meta policy. `connect-src` allows `self data: blob:` only, so the page cannot reach the network. |
| Chrome extension, `src/manifest.json` | 0 | 0 | `wasm-unsafe-eval` as above; `connect-src` allows only huggingface.co, `*.huggingface.co` and `*.hf.co`. No host permissions, no content scripts, no `externally_connectable`. |

Both policies set `object-src 'none'`, `base-uri 'none'` and `form-action 'none'`. The only wildcard host is the voice CDN (`*.hf.co`, `*.huggingface.co`), kept for the pinned, hash-verified download; it appears in `connect-src`, not in `script-src`.

## Fuzzing results

All properties pass at 150 runs (the default), and at 2,000 runs per property for the text pipeline, 1,500 for the file readers and 5,000 for addresses. The Jazzer.js targets ran 20 to 30 seconds each (sentences, chunker, urls, blocks, markup): 325,000 to 1.4 million executions each, no crash. Two first-run "crashes" were mistakes in the target (an over-strict private-host test, and the documented `RangeError('too-deep')` of `markupDepth`), corrected. The fuzzing found finding 1; the regular expression battery found findings 2 and 3.

## Benchmarks

Machine: Intel Xeon (2.1 GHz), 4 cores, 15.7 GB, Linux 6.18 (a virtual machine), Node 24.23. One run, shared hardware, so expect noise of 10 to 20 percent; the regression check allows 3x. Phone speeds are lower: the startup test throttles the CPU 4x to approximate that. Generated documents only; nothing copyrighted.

Machine: Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 15.7 GB, Linux 6.18.44-fc-v5796, Node v24.23.0. Generated 2026-12-30T16:50:39.180Z.


#### Text pipeline

| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |
|---|---:|---:|---:|---:|---:|
| Sentence splitting, 1 MB prose | 27.4 | 32.0 | 1.41 | 12 | 36.5 MB/s |
| Sentence splitting, 100 KB prose | 3.25 | 4.11 | 0.52 | 30 | 30.8 MB/s |
| Chunker splitToLimit (limit 200), 1 MB one string | 19.7 | 20.7 | 0.41 | 12 | 50.8 MB/s |
| Chunker per sentence (limit 40, forces splits), 1 MB | 20.3 | 23.1 | 0.98 | 8 | 49.2 MB/s |
| Text decode (UTF-8), 1 MB | 0.39 | 0.45 | 0.06 | 25 | 2582 MB/s |
| Pasted text to blocks (textBlocks), 1 MB | 38.4 | 47.0 | 2.94 | 10 | 26.0 MB/s |
| buildDocument (blocks to sentences), 1 MB | 29.4 | 43.7 | 6.92 | 8 | 34.0 MB/s |
| Pronunciation rules (all packs), 100 KB | 7.40 | 7.69 | 0.19 | 20 | 13.5 MB/s |

#### Search over a 1 MB document

| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |
|---|---:|---:|---:|---:|---:|
| Common word (capped at 500 hits) | 17.4 | 19.8 | 1.46 | 25 |  |
| Rare phrase (no hits, full scan) | 164 | 176 | 25.8 | 25 |  |
| Accented query (folding) | 162 | 174 | 16.6 | 25 |  |

#### Library list, 2,000 items

| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |
|---|---:|---:|---:|---:|---:|
| Filter by reading state | 0.12 | 0.24 | 0.05 | 60 |  |
| Counts per state | 0.15 | 0.32 | 0.20 | 60 |  |
| Shelf statistics (2 shelves) | 0.18 | 0.48 | 0.12 | 60 |  |

#### Document open (parse to blocks)

| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |
|---|---:|---:|---:|---:|---:|
| DOCX, 100 KB of text (file 17 KB) | 53.2 | 62.7 | 8.89 | 10 | 1.88 MB/s |
| EPUB, 100 KB of text (file 22 KB) | 30.5 | 41.6 | 4.21 | 10 | 3.28 MB/s |
| Plain text, 100 KB | 5.74 | 6.18 | 0.32 | 10 | 17.4 MB/s |
| DOCX, 1 MB of text (file 157 KB) | 380 | 480 | 42.0 | 10 | 2.63 MB/s |
| EPUB, 1 MB of text (file 181 KB) | 252 | 315 | 27.7 | 10 | 3.97 MB/s |
| Plain text, 1 MB | 65.7 | 79.8 | 9.35 | 10 | 15.2 MB/s |
| DOCX, 5 MB of text (file 778 KB) | 1858 | 1921 | 108 | 5 | 2.69 MB/s |
| EPUB, 5 MB of text (file 901 KB) | 626 | 677 | 88.8 | 5 | 7.98 MB/s |
| Plain text, 5 MB | 244 | 285 | 25.7 | 10 | 20.5 MB/s |

#### PDF, 10 generated pages (38 KB, 30 lines per page)

| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |
|---|---:|---:|---:|---:|---:|
| Text extraction (PDF.js) | 32.4 | 37.7 | 3.11 | 10 |  |
| Layout and reading order | 5.43 | 10.6 | 1.90 | 20 |  |
| Whole open (extract + layout + blocks) | 34.9 | 43.1 | 4.47 | 10 |  |

#### PDF, 100 generated pages (379 KB, 30 lines per page)

| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |
|---|---:|---:|---:|---:|---:|
| Text extraction (PDF.js) | 239 | 272 | 26.3 | 5 |  |
| Layout and reading order | 45.4 | 56.9 | 6.19 | 10 |  |
| Whole open (extract + layout + blocks) | 279 | 321 | 28.9 | 5 |  |

#### PDF, 300 generated pages (1143 KB, 30 lines per page)

| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |
|---|---:|---:|---:|---:|---:|
| Text extraction (PDF.js) | 710 | 749 | 29.4 | 3 |  |
| Layout and reading order | 151 | 194 | 17.7 | 6 |  |
| Whole open (extract + layout + blocks) | 978 | 1055 | 66.4 | 3 |  |

#### Browser startup (Chromium, CPU throttled 4x)

| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |
|---|---:|---:|---:|---:|---:|
| Empty library: first contentful paint | 364 | 496 | 58.5 | 15 |  |
| Empty library: app screen ready (wall clock) | 426 | 556 | 60.9 | 15 |  |
| Library of 2,000 items: first contentful paint | 552 | 716 | 89.6 | 15 |  |
| Library of 2,000 items: app screen ready (wall clock) | 605 | 752 | 91.4 | 15 |  |

#### Memory peak per open (separate process per file, peak RSS)

| Document | File size | Peak RSS (MB) | Before the open (MB) | Added by the open (MB) | JS heap after (MB) |
|---|---:|---:|---:|---:|---:|
| Text 1 MB | 977 KB | 218 | 206 | 12 | 41.8 |
| Text 20 MB | 19531 KB | 354 | 329 | 25 | 43.9 |
| DOCX 1 MB of text | 157 KB | 323 | 217 | 106 | 45.9 |
| EPUB 5 MB of text | 901 KB | 325 | 270 | 55 | 46.6 |
| PDF 100 pages | 379 KB | 259 | 227 | 32 | 50.2 |
| PDF 300 pages | 1143 KB | 319 | 258 | 61 | 59.3 |

The "before" figure includes Node, the DOM shim and PDF.js, so it is higher than the phone's WebView; read the "added" column.

Headlines: sentence splitting runs at about 36 MB/s; a 300-page PDF opens in about one second (text extraction 710 ms, layout and reading order 150 ms); one megabyte of EPUB text parses in 250 ms and of Word text in 380 ms; a full scan of a 1 MB document for a phrase takes 160 ms (a search that folds accents on every sentence; caching the folded text would make repeats instant); filtering a 2,000-item library takes under a millisecond; the app reaches first contentful paint in about 360 ms with an empty library and 550 ms with 2,000 items at 4x CPU throttle. Memory: opening a 300-page PDF adds about 60 MB, a 1 MB Word file about 105 MB (the Word reader holds the zip, the XML and mammoth's HTML at once).

Regressions: `npm run bench:compare` compares with `test/bench/baseline.json` (this run). Update the baseline deliberately with `node scripts/bench-compare.mjs --update` after an intended change.

## Code quality metrics

**Coverage** (V8, unit tests only; `src/` and `mobile/web/lib/`): lines 71.1 %, branches 69.7 %, functions 65.4 %, statements 68.5 %.

| Directory | Files | Lines | Branches | Functions |
|---|---:|---:|---:|---:|
| mobile/web/lib/ | 44 | 86.1% | 80.0% | 80.4% |
| src/ (top level files) | 1 | 100.0% | 50.0% | 100.0% |
| src/background/ | 1 | 0.0% | 0.0% | 0.0% |
| src/documents/ | 16 | 92.6% | 78.6% | 93.0% |
| src/engines/ | 8 | 61.6% | 52.5% | 48.5% |
| src/extractor/ | 2 | 92.8% | 69.0% | 100.0% |
| src/options/ | 1 | 0.0% | 0.0% | 0.0% |
| src/playback/ | 5 | 81.7% | 72.0% | 71.9% |
| src/pronunciation/ | 2 | 96.3% | 87.9% | 83.3% |
| src/reader/ | 1 | 11.9% | 1.8% | 4.0% |
| src/shared/ | 7 | 66.5% | 71.0% | 51.4% |
| src/sidepanel/ | 5 | 0.0% | 0.0% | 0.0% |
| src/welcome/ | 1 | 0.0% | 0.0% | 0.0% |
| **All** | 94 | 71.1% | 69.7% | 65.4% |

The 0 % rows are the extension's DOM screens (`src/sidepanel`, `src/options`, `src/welcome`, `src/background`), and `mobile/web/ui` and `main.js` are not measured at all; the browser guards (`npm run check`) exercise but V8 coverage of the unit tests does not see. `src/engines` is low because the Piper worker and ONNX engine need a browser.

**Lines of code** (non-blank, non-comment; vendored code and generated files excluded):

| Module | Files | Lines |
|---|---:|---:|
| mobile/web | 80 | 11326 |
| tests: test | 78 | 10284 |
| mobile/android (Java, Gradle) | 29 | 6019 |
| src/documents | 16 | 1799 |
| src/sidepanel | 7 | 1072 |
| scripts | 16 | 1045 |
| src/playback | 5 | 652 |
| src/engines | 9 | 625 |
| .github | 6 | 443 |
| src/shared | 7 | 441 |
| tests: mobile/android (JUnit tests) | 7 | 357 |
| src/options | 3 | 275 |
| mobile/design | 3 | 231 |
| src/constants.js | 1 | 226 |
| src/base.css | 1 | 212 |
| src/welcome | 3 | 209 |
| mobile/scripts | 5 | 199 |
| src/reader | 1 | 195 |
| src/extractor | 2 | 188 |
| src/pronunciation | 2 | 155 |
| src/background | 1 | 97 |
| eslint.security.config.js | 1 | 33 |
| vitest.coverage.config.js | 1 | 16 |
| tests: mobile/android (Java, Gradle) | 1 | 15 |
| vitest.fuzz.config.js | 1 | 9 |
| vitest.mutation.config.js | 1 | 8 |
| vitest.security.config.js | 1 | 8 |
| vitest.config.js | 1 | 7 |

Code 25490 lines, tests 10656 lines (ratio 0.42).

**Cyclomatic complexity** (ESLint `complexity` rule, `src/` and `mobile/web/`):

1542 functions measured. Top 15:

| # | Complexity | Function | Location |
|---:|---:|---|---|
| 1 | 99 | 'layout' | src/documents/pdf-layout.js:142 |
| 2 | 52 | 'startReadingCore' | mobile/web/main.js:561 |
| 3 | 44 | 'finish' | src/documents/pdf-layout.js:454 |
| 4 | 41 | 'continues' | src/documents/pdf-layout.js:395 |
| 5 | 39 | 'ocrToBlocks' | mobile/web/lib/ocr.js:45 |
| 6 | 37 | 'rereadStalePdf' | mobile/web/main.js:652 |
| 7 | 34 | 'openDocument' | src/documents/index.js:182 |
| 8 | 32 | 'openDocumentBytes' | mobile/web/main.js:800 |
| 9 | 31 | 'extractPages' | src/documents/pdf-extract.js:67 |
| 10 | 30 | (anonymous) | src/documents/pdf-blocks.js:54 |
| 11 | 30 | 'buildLines' | src/documents/pdf-order.js:101 |
| 12 | 30 | (anonymous) | src/extractor/blocks.js:52 |
| 13 | 30 | (anonymous) | mobile/web/lib/history.js:197 |
| 14 | 29 | 'readEpub' | src/documents/epub.js:88 |
| 15 | 29 | 'markupDepth' | src/documents/limits.js:65 |

Over 10: 146, over 20: 34, over 40: 4. Median 3.

`layout` (PDF layout engine, 99) is by far the largest; splitting it would make it easier to test but it is covered by the PDF fixtures and the hostile corpus. `startReadingCore`, `rereadStalePdf` and `openDocumentBytes` in `mobile/web/main.js` are the app's state machine; they are in the UI being reworked, so were left alone.

**Mutation testing** (Stryker 10, Vitest runner, per-test coverage, `npm run mutation`): 796 mutants, 633 killed or timed out, **79.5 % score**.

| Module | Score | Killed | Survived | No coverage |
|---|---:|---:|---:|---:|
| `src/shared/url-safety.js` | 86.9 % | 304 | 40 | 6 |
| `src/playback/sentences.js` | 75.8 % | 221 | 70 | 2 |
| `src/playback/chunker.js` | 69.8 % | 94 | 43 | 2 |

The first run, with unit tests only, scored 64.5 % (url-safety 54 %). The survivors showed the reserved IPv4 ranges (documentation, benchmarking, carrier-grade NAT edges), the reason codes and the port rewrite were never asserted; `test/url-safety-ranges.test.js` now covers them, and the fuzz properties are included in the mutation run. Most remaining survivors in `sentences.js` are in the abbreviation table lookups and `continuesSentence`; in `chunker.js` they are equivalent mutants in the cluster-safe cut.

## Continuous integration

- `build.yml`: runs on pushes, pull requests and manual runs. `extension` job runs `npm run verify`. The `android` job `needs: extension`, runs JUnit (`testDebugUnitTest`) and Android Lint (`lintDebug`, informational), builds the APK, uploads it, and publishes a release only for a push to main with the release key (tag `build-N`, asset `lector-N.apk`, unchanged). The pull request trigger builds an unsigned debug APK and publishes nothing.
- `security.yml`: gitleaks over full history, `npm audit` and OSV, the security suite, ESLint security rules (informational) and dependency review on pull requests. Also weekly.
- `codeql.yml`: CodeQL for JavaScript/TypeScript and Java/Kotlin (build mode none), `security-extended` queries, weekly.
- `scorecard.yml`: OpenSSF Scorecard, results to the Security tab and the public API.
- `slow-checks.yml`: weekly and on demand, every job non-blocking: `npm run check`, fuzzing (2,000 runs and Jazzer), benchmarks with the baseline comparison, coverage, complexity and lines of code, and (on demand, or weekly) the mutation sample.
- `dependabot.yml`: npm (root and `mobile/`), Gradle (`mobile/android`) and GitHub Actions, weekly, grouped into one pull request per ecosystem.
- Every action is pinned to a full commit SHA with the version in a comment (`test/security/repo.sec.js` fails the build otherwise), every workflow declares `permissions` at the top, checkouts do not persist the token, and the only job with write access is the Android job (for the release). Validated with actionlint 1.7.

## What needs the repository owner

These are repository settings that files cannot change:

1. Settings, Code security: enable **private vulnerability reporting** (SECURITY.md already asks reporters to use it), **Dependabot alerts and security updates**, **secret scanning and push protection**.
2. Make sure CodeQL "default setup" is off so the advanced workflow in this repository is the one that runs.
3. Branch protection or a ruleset for `main`: require the **Build / Tests and Chrome extension checks** status, a pull request, and no force pushes. This also raises the OpenSSF Scorecard.
4. Decide about the debug keystore (finding 7): either rotate away from it so no installed build trusts a public key, or accept that debug builds are for development only. The comment in `app/build.gradle` still says "private repository".
5. The updater's GitHub token (finding 5) is probably unnecessary now that the repository is public: GitHub's release API and downloads work without one. Removing the token field would delete the whole finding.
6. After the first CodeQL and Scorecard runs, look at the Security tab and triage anything new.
