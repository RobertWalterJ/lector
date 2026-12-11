# Decisions and findings

Evidence log required by spec v6 (section 9). Phase 0 and Phase 1, built 2026-10-16.

## Status of [VERIFY] items

| Item | Status |
|---|---|
| `sidePanel.onClosed` needs Chrome 142 | **Not yet verified.** The manifest and code assume it (guarded with `?.`, so older Chrome degrades rather than crashes). Confirm against Chrome's release notes and on a real Chrome 142+ before Phase 4. |
| Hotkey-opened panel can start speech with no extra click (SPIKE A) | **Not tested.** The UX fallback is built: if no audio starts within 2 s of an auto-start, the play button shows "Press play to start". Unit-tested; real behaviour unknown. |
| `selectionText` in Chrome's PDF viewer / Google Docs | **Not tested.** The code path exists (selection text from the menu is used when nothing can be injected). |
| Atkinson Hyperlegible Next licence and variable font | **Not done.** Font files are not bundled yet; see "Fonts" below. |
| Permission warnings at install | **Not tested** in real Chrome. The manifest asks for exactly the five permissions; a test enforces it. |
| Everything else (CORS, Supertonic licence, trader status, IT policy) | Phase 2 and later, unchanged. |

## What was verified, and how

- **Automated (Vitest, jsdom):** message validator fuzzing, sentence splitting with one fixture per abbreviation entry, length-safe chunking, pronunciation matching and import, extractor (hostile markup, 50,000 paragraphs, deep nesting), playback controller against a scripted fake engine, banned-API and i18n-coverage rules, manifest permissions, WCAG contrast of every colour pair in the UX spec.
- **Built pages in a browser tab, with a stubbed `chrome` API and a fake voice** (`scripts/dev`): rendering, auto-start, sentence band and word underline moving, pause/resume, Space / H / Shift+H, outline jump, Display / Voice sheets (presets, live values, Escape returns focus), More menu, Fix pronunciation (save and store), scroll-away pill and Back to reading, error and empty states, selection mode, Welcome, Settings (add / import preview / export, packs, privacy clear, About, diagnostic report).
- **Not verified:** anything that needs real Chrome: `sidePanel.open()` from a gesture, the four hotkeys, the right-click menu, the toolbar badge, injection into a real page, real system voices and their word-boundary events, screen readers. Screenshots could not be taken (the browser pane was hidden), so visual polish is unchecked.

## Design decisions

- **Dev dependencies:** esbuild (bundler), Vitest and jsdom (tests). Runtime dependency: `@mozilla/readability` only. Spec 7.3 lists no dev tools; these are build-time only and not shipped.
- **Pull model for page text.** The service worker never pushes page text to the panel at the moment of a gesture. It sends a small request (mode, tab id); the panel then asks for extraction and receives the blocks as the reply. Selected text from the right-click menu is held in memory for at most 10 seconds.
- **No persistent content script.** The extractor is injected on demand, returns its result, and removes its own entry point from the page.
- **Rendering budget (spec 5.1).** Instead of list virtualisation, blocks are rendered in slices of 400 (first screen appears at once) with `content-visibility: auto` so off-screen blocks cost no layout, and highlights use the CSS Custom Highlight API. This was not measured on a 50,000-paragraph document in a real browser; the extraction half is tested at that size. If it is slow, add virtualisation.
- **Lamp colour follows the reading background, not the browser's dark mode.** Otherwise dark ink lands on the dark lamp band when a light reading background is used in a dark browser. Contrast tests encode this.
- **Pronunciation packs use a `next: "digit"` rule** (the abbreviation is replaced only when a number follows), so "s." becomes "section" in "s. 34" but not in "the letter s.".

## Deviations from the spec (all small, none touch the invariants)

1. **"Read selected text" in the empty state cannot be disabled** when nothing is selected: that needs reading the page before the user asks. It stays enabled and a hint is always shown.
2. **"Read this page" from the empty state can fail** on a tab the user has not invoked the extension on, because `activeTab` is only granted by the toolbar button, a hotkey or the right-click menu. The error says to click the toolbar button or use the shortcut.
3. **Open PDF is omitted** from the menu until Phase 3.
4. **Fix pronunciation opens as a sheet**, not a floating popover.
5. **"Saved" appears once per page** (top right of Settings), not beside each changed control.
6. **Display sheet height** is capped at 70% of the viewport height, not of the panel.
7. **Welcome page** uses text for the pin instructions; the puzzle-piece illustration is not drawn.

## Fonts

Atkinson Hyperlegible Next, Lexend and OpenDyslexic must be packaged locally (never loaded from the web). Drop these into `src/fonts/` with their licence files and rebuild; `build.mjs` declares only the fonts that exist:

- `AtkinsonHyperlegibleNext.woff2` (variable)
- `Lexend.woff2` (variable)
- `OpenDyslexic-Regular.woff2`, `OpenDyslexic-Bold.woff2`

Until then the reader falls back to Segoe UI / system-ui, which is a fine reading face but not the intended default.

## Placeholders to replace before publishing

- `OWNER` in `src/constants.js` (`URLS`): the GitHub account or organisation.
- `NATURAL_VOICE_SIZE_MB` is a placeholder until SPIKE B fixes the real figure.
- Final product name (currently "OpenRead", a working name) in `constants.js` and `_locales/en/strings.json` only.
- `docs/accessibility.md` is a stub.


---

# Phase 2: Natural voice (built 2026-10-17)

## Spike results (evidence)

**SPIKE A: engine host, threads, autoplay**
- Host: a packaged Web Worker spawned by the side panel (the default in spec 2.2). The model unloads when the panel closes. An offscreen document was not needed.
- Threads: **no gain.** The processor path took 17.5 s for a 2.65 s sentence with one thread and 17.5 s with four threads and cross-origin isolation enabled. Cross-origin isolation is therefore **not** enabled in the manifest.
- Speed (real browser, real model, processor path "wasm", q8): model load 5.8 to 6.7 s; **2.65 s of speech took 17.5 s to make (6.6x slower than real time)**; 3.33 s took 24.2 s (7.3x). The same model in Node on the processor: 1.15x for a short sentence. In plain terms, **the processor-only path cannot read live.**
- **WebGPU (measured 2026-10-17, same browser, full-precision fp32 model, 326 MB, approved download):** model load 3.2 s. The first synthesis includes one-off setup (8.3 s for 2.6 s of speech; 9.0 s for 3.4 s in the reader). After that, **0.5 to 0.7x real time** (1.3 to 1.9 s to make 2.6 s of speech; 3.5 to 4.0 s for 6 to 8 s sentences; a 1.85 s sentence took 1.6 s because of a fixed cost of roughly 1 s per piece). That is about **10 times faster than the processor path**, and it keeps ahead of the voice when reading a real document (sentences advanced at speaking pace, with look-ahead).
  - Headroom is modest on this computer: synthesis time does not shrink when speech is sped up, so at about 1.5x speed and above the real-time factor approaches or passes 1. The slow-computer notice offers the Basic voice then. A later improvement is to synthesize at 1.0x and time-stretch the audio for higher speeds.
  - First audio is slow the first time (about 17 s from pressing play: 3 s load plus about 9 s one-off setup). Not yet measured whether the browser keeps the compiled GPU programs between sessions.
- Autoplay: in the test browser, audio started after an automatic start with no extra click (state went to "playing"). Real Chrome with a hotkey-opened panel is still untested; the "Press play to start" fallback exists and is tested.

**SPIKE B: packaging and network**
- CORS: verified with requests carrying a chrome-extension origin. huggingface.co answers with that exact origin, and its CDN answers "*". An extension with **no host permissions** can download. Confirmed again in a real browser: all 10 files downloaded and verified.
- Hosts: files redirect from huggingface.co to us.aws.cdn.hf.co. The allowlist is huggingface.co and *.hf.co over https, and the **final** address after redirects is checked too.
- Pinned commit 1939ad2a8e416c0acfeecc08a694d14ef25f2231 (Apache-2.0). SHA-256 and byte length of every file are in constants.js. The repository listing's hash for the q8 model matched our own measurement, so the listing is used for the larger models.
- Voice data: 6 voices (Heart A, Bella A-, Nicole B-, Emma B-, Michael C+, George C), 0.52 MB each, downloaded and verified with the model, not fetched at runtime by the library. Grades are Kokoro's own.
- Storage persistence: navigator.storage.persist() is requested after a download. unlimitedStorage is **not** declared, so there is no extra install warning. Space is checked before downloading.
- dtype per backend: q8 for the processor (92 MB), fp32 for the graphics processor (326 MB). fp16 (163 MB) is a candidate to halve the graphics download once it has been listened to and measured.
- Package size: 26.8 MB, of which 21.6 MB is the speech runtime (WebAssembly), shipped inside the extension and never loaded from a CDN. A processor-only runtime would save about 10 MB.

**SPIKE D: engine and word timings**
- Only Kokoro was evaluated. **Supertonic 3 was not**, and remains the candidate if the graphics path disappoints: it is described as much faster, but its weights are OpenRAIL-M and its repository is archived.
- Word timings: the standard Kokoro model exports none, so the Natural voice highlights the **sentence only** (spec 2.9: no guessed word timings). The timestamped export is not built.
- Voice quality: audio samples of planning text are in docs/samples (made through the extension's own pronunciation packs). Judging them is the user's call, as the spec says.

## The truncation hazard, demonstrated
kokoro-js accepts text of any length and silently drops what is over about 510 tokens. A 3,812-token test text produced only 24.4 s of audio. The extension counts the real tokens first (kokoro-pipeline.js), refuses over-long text, and the engine splits it and speaks every part. Its text front-end is a port of kokoro-js's (Apache-2.0, credited in the file and in THIRD_PARTY_NOTICES) and was verified to produce **identical audio, sample for sample**, on number, money, year and title text (scripts/dev/verify-pipeline.mjs).
Split size: planning prose runs 1.0 to 1.5 model tokens per character (scripts/dev/calibrate-chunks.mjs), so sentences are split at 360 characters; number-heavy text can exceed that and is caught by the real count.

## Safety properties of the Natural voice (all tested)
- Downloads: only https, only huggingface.co or *.hf.co, final address re-checked, no cookies, no referrer, size capped, SHA-256 verified, nothing stored on mismatch.
- Store: a verification record is kept per file and checked on every load; re-hashed if missing or inconsistent; a tampered file is deleted and never served.
- The speech worker imports a network guard first. Inside the worker, fetch to any address but the extension itself is refused, and XMLHttpRequest, WebSocket and EventSource are removed. The library's own remote loading is switched off and it can only read the verified store.
- The build stubs out Node-only packages and removes the library's default CDN address. The bundle check fails on any new remote URL, and requires the guard and the packaged runtime files.
- npm audit reports advisories in sharp, onnxruntime-node and their dependencies. None ships: those are Node-only packages that the build replaces with an empty module (checked by check-bundle).

## Playback
- Audio engines are synthesized a few sentences ahead and played through Web Audio; pause suspends the audio clock. Switching engine happens at a sentence boundary. If the Natural voice fails mid-document, reading continues with the Basic voice from the same sentence, and the person is told.
- If the Natural voice cannot keep up (real-time factor above 1.15 over two readings), a one-time notice offers the Basic voice.

## Pronunciation packs (research by a delegated agent, reviewed here)
- Six packs: General (24), Ontario planning and legal (143, with patterns for statute citations, section references, PPS policy numbers, by-law numbers, Bill C-5, OLT case numbers and areas), Housing and development finance (37), Environment and heritage (67), Transportation and transit (41), Academic citations (23). Sources and the entries deliberately left out are in docs/pack-sources.md.
- Rule engine: added case-sensitive rules, regular-expression rules with named groups, and "next: capital". Found and fixed a bug: "next: capital" was case-insensitive.
- Decision: ZBA, ZBAs and ZBL are spoken "zed B A" (Canadian), not "Z B A".
- Splitter table: added "c." (chapter, only before a statute chapter), Sched., para., subs., sec., cl., reg., v. (before a capital), et al., et seq., vol., ch., Figs., cf., viz., esp., ibid., n.d., Ont., Co., Corp., Dept., Govt., Blvd., Hwy., Pkwy., Cres., each with a fixture. A calibration run found that "R.S.O. 1990, c. P.13" was being cut into two sentences, which would have stopped the citation rules from ever matching.
- The academic pack turns a DOI link into "D O I link" (drops the link text from the audio).
- Unverified: "clause a" and "chapter P 13" depend on the voice reading a single letter as a letter name.

## Still open
- fp16 (163 MB) for the graphics path: would halve the download; needs a listen and a measurement.
- Irish and Scottish voices: see "Phase 2b: Piper voices" below. Alba (Scottish) is built; Jenny (Dioco, Irish) is built too.
- First-audio delay on the graphics path (see above); possible warm-up or caching.
- Real Chrome: side panel, hotkeys, autoplay, the extension origin for downloads, the voice under the extension's own security policy (tested here only on localhost).
- Supertonic comparison (SPIKE D).
- Fonts still not bundled.

## Bugs found by testing in a real browser (all fixed, all now covered by tests)
- **The Cache API refuses one 325 MB entry** ("Unexpected internal error") though it took 92 MB. Large files are now stored in 32 MB parts, with the record entry written last so an interrupted write counts as missing.
- **The Cache API drops #fragments from its keys**, so parts keyed with "#part-N" collapsed into one entry and the download wrongly reported ready. Parts now use a query string, and the test fake behaves like the real browser. The next check on opening the panel detected and repaired the bad entry.
- A browser storage error (a DOMException with a numeric code) was shown as "offline". It now says the voice could not be saved, or that there is not enough space.
- The "reading slowly" notice fired falsely because the one-off setup reading dragged the average up. It now ignores the first reading and uses the median.
- Found earlier, and fixed: the sentence splitter cut "R.S.O. 1990, c. P.13" in two, which would have stopped the citation rules from ever matching.

## Decision: ZBA
The voice is asked for the right sounds ("zed B A" becomes zed, bee, ay) but the model clips the final stressed "A", and a listener heard "zed bee eh". Four spellings were rendered (docs/samples/zba) and the user chose sample 4, "zed B A," with a comma. The planning pack now adds that pause after ZBA and ZBAs, unless punctuation already follows (so there is never a double comma). Other acronyms ending in a spelled "A" (OPA, SPA, GFA) may be clipped the same way; they have not been judged, so they are unchanged.


---

# Phase 2b: Piper voices, for Scottish and Irish accents (built 2026-10-17)

Kokoro has American and British voices only. The user likes Irish and Scottish English, so a second Natural-style engine runs Piper voices from the rhasspy/piper-voices collection (MIT, tagged on the repository). Same interface (`kind: 'pcm'`), same safeguards, separate worker.

## Evidence

- **Speed on the processor alone (the point of the exercise).** Alba, medium, real browser pane, 16-core PC, onnxruntime-web on the processor ("wasm"), using the runtime files the extension already ships: model load 3.0 s; **real-time factor 0.42 to 0.73** on 3 to 5.5 s sentences, one thread. With 4 threads (cross-origin isolated) 0.35 to 0.6. Through the finished extension code (download, verified store, worker, reader), a sentence of 2.35 s took 0.99 s (0.42), and a document was read sentence by sentence at speaking pace with no pauses. Kokoro on this same path measured 6.6 to 7.3. **Piper is about ten times faster and needs no graphics card.** In Node the same model runs at 0.08.
- **Why:** Alba is a 63 MB VITS model at 22,050 Hz, against Kokoro's 82 million parameters at 24,000 Hz. The cost is naturalness: these are plainer voices than Kokoro. Judging that is the user's call by ear (docs/samples/alba.wav).
- Not measured: a slower computer than this 16-core machine; the finished extension in real Chrome.

## Voices and licences (each checked)

| Voice | Accent | Size | Licence | Status |
|---|---|---|---|---|
| Alba (en_GB-alba-medium) | Scottish | 63,201,294 bytes | CC BY 4.0 (University of Edinburgh dataset). Credit shown in the voice card and in THIRD_PARTY_NOTICES.txt. | Built |
| Jenny (Dioco) (en_GB-jenny_dioco-medium) | Irish | 63,201,294 bytes | Dioco dataset terms, read from github.com/dioco-group/jenny-tts-dataset (README; there is no LICENSE file): use allowed, commercial use allowed, no restriction on distributing generated audio, **attribution required in software that generates audio from the dataset, and the voice must be called "Jenny (Dioco)"**. No further restrictions. Treated as permitted for this GPL project provided the credit is shown. | Built |
| VCTK, 109 speakers (en_GB-vctk-medium) | Mixed UK and Irish regional | 76,952,753 bytes | CC BY 4.0 | Not built |

VCTK is multi-speaker (ids p225 to p376 and s5). The corpus records speakers with English, Scottish, Irish, Northern Irish and Welsh accents, but the table that says which id has which accent ships inside the corpus archive, which was not downloaded, so no accent-to-id mapping was made. Its shipped settings (length scale 1.4, noise 0.333) are slow and steady. The pipeline already sends a speaker id for multi-speaker voices (always 0 so far). Adding VCTK means getting the accent table, auditioning candidate speakers, and choosing a few.

Pinned commit c10ece1aade47bb51c153c893d14e5bf8e5b7117 of rhasspy/piper-voices. Alba's model hash comes from the repository listing and matched our own hashing of the download; its configuration file (4,888 bytes) was hashed from the download. The rhasspy/piper code repository is archived (MIT); its successor is GPL. Only the voices are used here, with the id layout of Piper's voice.py re-implemented in `piper-frontend.js`.

## How it works

1. Text is tidied (quotes, dashes, titles), split at punctuation, and turned into sounds by espeak-ng, voice `en-gb-x-rp`, through the `phonemizer` package that the Kokoro path already uses. Punctuation is kept, as Piper does.
2. Sounds become the voice's numbers by its `phoneme_id_map`: start mark, each sound then a blank, end mark. Sounds with no number are skipped (Piper skips them too); no words are dropped.
3. onnxruntime-web runs the model: `input`, `input_lengths`, `scales` (noise, length, noise width). Speed sets the length scale to `length_scale / speed`.
4. The number count is checked first. Over 600 raises "too long" and the engine splits and joins the parts, as with Kokoro. Nothing is truncated. The reader also splits sentences at 300 characters.

## Decisions

- **A separate engine and card, not a Kokoro voice.** Piper voices are separate models with separate downloads. Engine `piper`, preference `piperVoice`, its own card "Scottish and Irish voices" in the voice controls, one 63 MB download per voice.
- **Same runtime files.** The Piper worker uses the packaged `ort-wasm-simd-threaded.jsep` files that the Kokoro worker uses (byte-identical to onnxruntime-web's). The package grew from 26.8 MB to 30.3 MB, all of it the new worker bundle (the onnxruntime JavaScript plus the espeak data carried by the phonemizer package).
- **onnxruntime-web is now a direct dependency** (exact version 1.22.0-dev.20250409-89f8206ba4, the one transformers.js already pulled in).
- **Same network rules.** `piper-worker.js` imports the network guard first; downloads go through the one network module (the host allowlist already covers huggingface.co and *.hf.co); files are kept by `createModelStore` (32 MB parts, query-string part keys) in their own cache; hashes are verified; `check-bundle` now requires the guard in both workers. The manifest is unchanged: no new permissions.
- **Threads:** one (cross-origin isolation is still off, as for Kokoro). Four would be 20 to 40% faster; not needed.
- **No word timings.** Like Kokoro, the Piper voices highlight the sentence only.

## Verified, and how

Tests (test/piper.test.js, 17 cases): pinned values, id layout, skipped sounds, real espeak output, speed to length scale, silence for empty text, over-long text refused not cut, parts joined, speaker id, store hash check and pinned address. In a real browser through the built Settings page and reader (dev harness; the network was replaced by a local copy of the same file, with the real hash check running): download and verification of both files (the 63 MB model in two stored parts), the card states, sample playback, and reading a document sentence by sentence. **Not verified:** real Chrome, listening quality (sample at docs/samples/alba.wav, made in Node through the pronunciation packs), a computer slower than this one.

## Open

- Jenny (Dioco) was added the same day (config 4,895 bytes, SHA-256 a9a7a93a...); sample at docs/samples/jenny_dioco.wav. Not yet timed in a browser; same model size and architecture as Alba.
- VCTK accents (see above).
- Piper sounds plainer than Kokoro. Both can stay; the choice is per card.


---

# Decision: Natural voice is Piper only (2026-10-17)

**What the user said** (relayed): they do not want Scottish and Irish voices separate; they want the lightweight voices to be the only Natural voices, and the graphics card requirement gone. They then tested the Piper voice in real Chrome: it spoke.

**What changed.** The Kokoro path was removed completely, and the Piper voices became the one "Natural voice":

- Engines are now `system` (Basic voice) and `piper` (shown to the person simply as "Natural voice"). One card in the voice controls (reader options and Settings), with a voice chooser (Alba, Scottish; Jenny (Dioco), Irish), per-voice size (63 MB), download, progress, cancel, try again, sample, and "Use Natural voice", plus the licence credit for the chosen voice. Nothing in the interface mentions graphics cards, processors or how the voice runs; the "Advanced: how the Natural voice runs" disclosure is gone.
- Removed: `kokoro-engine.js`, `kokoro-frontend.js`, `kokoro-pipeline.js`, `natural-voice.js`, `tts-worker.js`, the `NATURAL` constants block, `naturalFiles`, `naturalSizeMb`, the Transformers cache adapter in the model store, the build hardening that only existed for transformers.js, the Kokoro dev scripts (`make-samples`, `verify-pipeline`, `calibrate-chunks`, `bench-voice`, `make-variants`), their strings, and their tests. `PiperEngine` is now a standalone class (it used to extend the Kokoro engine); the Piper text front-end carries its own punctuation splitter.
- Dependencies: removed `kokoro-js` and `@huggingface/transformers`. Runtime dependencies are now `@mozilla/readability`, `onnxruntime-web` (exact 1.22.0-dev.20250409-89f8206ba4) and `phonemizer`. `npm audit` reports 0 vulnerabilities; the advisories in sharp and onnxruntime-node are gone because those packages are no longer installed.
- Runtime files: the worker imports `onnxruntime-web/wasm` (processor only), so the build ships `ort-wasm-simd-threaded.mjs` and `.wasm` (about 11 MB) instead of the graphics-capable `.jsep.` pair (about 21 MB). `check-bundle` requires the first pair, forbids the second, and now has one allowed documentation host (web.dev) instead of eight.
- Package size: 30.3 MB before, 14.5 MB after (26.8 MB before Piper was added).
- Saved settings: an engine of `natural` becomes `piper`; `naturalVoice` and `naturalBackend` are ignored and dropped (`sanitizePrefs`). `piperVoice` is the chosen Natural voice. A leftover store of the first Natural voice (cache names starting `voice-`, 329 MB) is deleted the first time the Natural voice card checks what is stored.
- The "reading slowly" notice and the first-reading warm-up logic use the Piper engine's real-time factor, unchanged (median of three readings after the first). The fallback to the Basic voice when the Natural voice fails is unchanged.
- Fixed on the way: the Basic voice card kept saying "In use" after the Natural voice finished its check, because it was only updated when preferences changed. It now follows the Natural voice's state.

**Speed after the change (same computer, same hour, one thread, processor only, A/B in a browser tab).** Plain wasm runtime 0.59 to 0.80 times real time; graphics-capable runtime 0.63 to 0.83. Equal within noise. This computer was busier than in the first measurement (0.42 to 0.73), so the range is a little higher than recorded in Phase 2b. In the extension itself, a 2.3 s sample took 1.7 to 2.1 s once warm (0.72 to 0.86; the first one after loading took 1.14, which the slow-notice logic ignores). Still faster than real time, with less headroom than the first numbers suggested, and a computer slower than this 16-core one has not been tried.

**Kokoro, kept as history.** The findings above stay as recorded: a 329 MB download, a graphics card required, 12 to 17 s to the first sound, and the processor-only path about 7 times slower than real time (6.6 to 7.3). Those were the reasons for this decision. The Kokoro samples (`docs/samples/af_heart.wav`, `bf_emma.wav`, `zba/`) are kept as a record; nothing builds them any more.

**Superseded by this decision.** In "Phase 2b" above: the separate card, the engine id `natural` versus `piper`, the claim that the Piper worker shares the Kokoro runtime files, and the dependency note. The "Spike" and "Safety properties" sections describe the removed Kokoro engine; the safety properties still hold, now for the Piper worker only.

**Tests.** 300 pass (was 287 before Piper, 305 with both engines): the Kokoro tests were removed or rewritten for Piper, and new ones cover the migration of saved settings and the two-engine set.

**Still open.** More voices (an American or an English male voice would be sensible): see the list given to the user. Real Chrome beyond the user's single test; a slower computer; VCTK accents.

---

# Two more Natural voices: Cori (English) and Joe (American) (2026-10-17)

The user chose "one English, one American". The choice of which voices was made by the assistant from the Piper list, on licence cleanliness (public domain or CC0, nothing non-commercial): Cori and Joe. Judging how they sound is the user's call by ear (docs/samples/cori.wav, docs/samples/joe.wav).

| Voice | Files at commit c10ece1a | Bytes | SHA-256 | Licence | Gender |
|---|---|---|---|---|---|
| Cori, English | en/en_GB/cori/medium/en_GB-cori-medium.onnx | 63,531,379 | 1899f98e5fb8310154f3c2973f4b8a929ba7245e722b3d3a85680b833d95f10d | Public domain (LibriVox recordings; model card and the author's page, brycebeattie.com/files/tts/) | Female, stated by the author ("UK English female voice") |
| | …onnx.json | 4,966 | e262c16d7f192f69d4edd6b4ef8a5915379e67495fcc402f1ab15eeb33da3d36 | | |
| Joe, American | en/en_US/joe/medium/en_US-joe-medium.onnx | 63,201,294 | 58afce0321b8d9c46d7cdf9c16500cc55a793b4220212dba6b70fb788b3baf06 | CC0 (model card; Nabu Casa voice-datasets README says all its datasets are CC0 and asks to be cited) | Not stated in the documentation, so none is shown |
| | …onnx.json | 4,794 | 3d6d5410b3795cb1950595247ef8f06190719e6fdbfa3a2356d8ec368e1aad33 | | |

Both model hashes matched the repository listing's; the small files were hashed from the downloads. Sizes shown to the person: Cori 64 MB, Joe 63 MB.

- **A voice-specific detail that mattered:** each voice names its own espeak-ng voice in its configuration (Alba `en-gb-x-rp`, Cori `en`, Joe `en-us`). The first version of the front-end hard-coded the Alba one, which would have given Joe British sounds. The pipeline now reads `espeak.voice` from each voice's configuration (test: "speaks each voice with the espeak voice its own configuration names"). The sound tables differ in size too (Alba 154 entries, Cori 157, Joe 151).
- **Labels:** the chooser reads "Alba (Scottish, female)", "Jenny (Dioco) (Irish, female)", "Cori (English, female)" and "Joe (American)". A voice with no verified gender has none in its label.
- **Credit:** neither needs one; both are listed in THIRD_PARTY_NOTICES.txt, with the Nabu Casa repository cited for Joe as its owners ask. The card shows a short plain line about each voice's source.
- **No Canadian voices exist** in rhasspy/piper-voices (the en/ folder has only en_GB and en_US).

**Speed, in a browser, one thread, processor only.** When the computer was quiet, all three voices measured the same within noise: Joe 0.30 to 0.32 times real time, Cori 0.29 to 0.30, Alba 0.30 to 0.31 (model load 1.2 to 1.7 s). When other programs were busy on this computer (the user's own background applications) the same voices measured 0.6 to 0.9, with single readings of 1.0 to 1.8 (Alba and Cori). So these voices keep ahead of speech on an idle computer with plenty to spare, but a busy one can fall behind, which is what the slow-reading notice is for. The earlier ranges in this file (0.42 to 0.86) were taken in that busy state. In Node (a different, slower build of the runtime), Cori 0.32, Joe 0.48, Alba 0.61.

---

# Name: Lector (2026-12-05)

Robert chose **Lector** over the working name OpenRead, to match his other app names (one word for what the app does). A lector is the person who reads aloud to others. Changed: `APP_NAME` and `appName` (the only two places the interface name lives), the package name, the README title and the project addresses (`github.com/RobertWalterJ/lector`, a private repository). The spec files keep their OpenRead file names as a record. The Chrome extension's id is set by Chrome from its install path, so an unpacked copy keeps working; reload it once to see the new name.

# Tests need Node 24 or newer (2026-12-05)

Node 22 fails 21 pronunciation-pack tests: it does not support regular-expression modifiers such as `(?-i:...)`, which the case-sensitive rules use. Chrome (125 and later) and the Android WebView support them, so the extension and the app are unaffected. Run the checks with Node 24 (`npx -p node@24 -- npm run verify` if the installed Node is older).

---

# Android app, phase 1 (2026-12-05)

Built per `mobile/design/android-handoff.md`, with the look in `mobile/design/bloom-notes.md`.

- **Shape: one shared core, a Capacitor shell.** `src/` stays where it is and is the shared core; the Android web layer in `mobile/web/` imports from it (document model, sentence splitter, controller, reading surface, pronunciation, extractor, prefs validator). No files were moved, so every extension test and build path is unchanged.
- **Way in:** Android's Share menu ("Read in Lector", `ACTION_SEND text/plain`) through a small native plugin (`ShareInPlugin.java`, in memory only), and a paste box. A shared link is fetched natively (CapacitorHttp, no proxy), parsed with DOMParser (no scripts run), neutralised and read with Readability, the same pipeline as the extension's extractor.
- **Basic voice:** the phone's own text-to-speech through `@capacitor-community/text-to-speech`, offline voices only. Android reports word ranges (onRangeStart), so the word underline works. Android has no pause, so pause stops and resume starts again from the last word reached.
- **Recent items (Robert's call):** up to 30, each kept 30 days after it was last opened, with a clear button. Unlike the extension, the text is stored with the item (IndexedDB, on the phone) so it reopens without fetching again. Android cloud backup and device transfer are switched off, so none of it leaves the phone.
- **Not yet:** Natural voices (phase 2), screen-off listening and lock-screen controls (phase 2; CitySteps Reader measured on the S23 FE that one long audio file survives the lock screen and a chain of short ones does not), a Content Security Policy for the WebView (needs testing on the phone).
- **Build:** GitHub Actions builds a debug APK on every push, signed with a fixed debug key kept in the private repository so each build installs over the last.

# Documents: PDF, EPUB, Word, text (2026-12-05)

Robert: "I need a way to parse and read documents and web pages", then "academic PDFs and PDFs with tables as well as PDFs that are formatted into columns".

- **PDF** uses the layout parser from Robert's CitySteps Reader (tuned on his own papers and staff reports), ported to `src/documents/` with PDF.js 6.3.289 (the version CitySteps measured on the S23 FE) in a Web Worker. Added here: up to two gutters (three-column pages), superscript footnote markers stripped, and tables read aloud row by row with the first row as column headers when it looks like one. References, footnotes, figures, captions and contents are set aside and counted in one quiet line.
- **EPUB** (DRM-free; font obfuscation allowed, real DRM refused with an explanation), **DOCX**, **text and Markdown**.
- **Ways in:** "Open a document" on Home, Share or "Open with" from other apps (`FileInPlugin`, private cache copy deleted after reading), and PDF links shared from Chrome.
- **Not yet:** scanned PDFs (CitySteps has on-phone OCR that can be ported), tuning on Robert's real PDFs, PDF.js in the WebView worker untested on the phone.

---

# Android tie-ins (2026-12-05, version 0.4)

## Google Play Books connection: removed (6 December 2026)

- Robert tested the Google Play Books connection and "Find free books" (the Project Gutenberg and Standard Ebooks catalogues) on his phone and took both out in version 0.7.2. They did not work for him.
- Gone with them: the Google sign-in plugin, the Google Books API calls, and the catalogue downloads. The network is now used only for a page or PDF link the user sends, the hash-verified voice downloads, and GitHub update checks.
- Kept: protected-book detection and its friendly message, `.acsm` detection, and the notice that explains a share from Play Books is only a short quote. The old code sits in `_obsolete/` folders.

## Android tie-ins

- **Selection menu:** "Read aloud" appears when text is selected in any app (`ACTION_PROCESS_TEXT`, through an activity alias). It arrives as shared text with `source: 'selection'`, held in memory until the app takes it.
- **Launcher shortcuts:** Continue reading, Read what I copied, Open a document (static shortcuts).
- **Quick Settings tile:** "Read what I copied". The tile only opens Lector with an action. Android blocks clipboard reads from the background, so the app reads the clipboard itself once it is in front (`@capacitor/clipboard`).
- **Releases for Obtainium:** each push to `main` publishes a GitHub Release (`build-<run number>`) with the APK attached, so Obtainium can follow the repository. The repository is private, so Obtainium needs a GitHub token.

## Rights-managed books: look, never touch (December 2026)

Robert asked that Lector never disturb a protected book or lock him out of one that opens elsewhere. The rules:

- **Read a copy, never the original.** A shared or opened file is copied into the app's private cache, read, then the copy is deleted. Lector never writes to, moves or renames the user's file.
- **No rights servers, no decryption.** Lector never fetches an Adobe rights token (`acsTokenLink`), an `.acsm` file, a Readium LCP licence or anything like them, and never tries to decrypt. Fetching a token can use up a publisher's device or download allowance.
- **Detect protection precisely.** EPUB: encrypted content in `encryption.xml` other than font obfuscation, or a rights file (`rights.xml`, `license.lcpl`, `sinf.xml`) or chapters that decode as noise with no readable text. A DRM-free book that merely carries a rights file still opens. PDF: a security handler PDF.js cannot open (Adobe ADEPT and similar) is reported as protected, not broken; a PDF with only an owner password (print or copy limits) still reads.
- **Say so kindly.** The message explains the book is protected by its publisher and still opens in the app it came from.
- **Never the default.** Lector offers itself in Android's "Open with" list; it never asks to become the default app for EPUB or PDF.

## Release signing (December 2026)

Releases are signed with Robert's own key, kept only as the GitHub secrets `LECTOR_KEYSTORE_BASE64` and `LECTOR_KEYSTORE_PASSWORD` (alias `lector`), with his backup copy kept privately. The debug key in the repository stays for local test builds only. CI publishes a GitHub Release (which Obtainium follows) only when the release key is present, so a debug-signed build can never reach the phone as an update.

## Self-update from GitHub (December 2026)

Lector can update itself from its private repository, so new builds reach the phone without a separate app.

- **One new network host.** `api.github.com`, plus the file storage host GitHub redirects downloads to, used only to check for a newer release and to download it. Nothing about the user or their library is sent.
- **The pass stays native.** The read-only GitHub token is saved in the app's private storage (`lector-updater` preferences) by a native plugin. The web layer hands it over once and never reads it back. The redirect to file storage is followed without the token.
- **Checks are quiet.** At most one automatic check a day when the app opens, switchable in Settings. A failed automatic check shows nothing.
- **Signature first.** Before the installer is shown, the downloaded file must have Lector's package name, the same signing key as the installed app and a higher version code. Otherwise it is deleted and nothing is installed.
- **Android has the final say.** Lector only hands the file to the system installer, which asks the user and can refuse. The user must allow "install unknown apps" for Lector once.

## 7 December 2026: natural voices stay on sherpa-onnx 1.x

sherpa-onnx 2.0 removed espeak-ng. The Kokoro v0.19 and Piper voice packs Lector downloads depend on it, so on 2.0.3 every natural voice produced no audio. Tested on a computer with the same packs: 1.13.8 speaks with both, 2.0.3 with neither. Lector is pinned to 1.13.8 (mobile/scripts/fetch-sherpa-onnx.sh). Moving to 2.x would need voice packs that come with a lexicon. Synth.java now treats an empty result as an error, so a silent engine shows a message instead of nothing.

## 8 December 2026: natural voices are made in short chunks (0.8.4)

Benchmark with the exact packs on sherpa-onnx 1.13.8 (4-core x86; a phone is 2 to 4 times slower), real-time factor = synthesis time / audio length:

- **Kokoro int8** (Bella, Michael, Emma): about 0.9 to 1.05, with a model load of 1 to 5 s.
- **Piper medium** (Alba, Cori, Joe): about 0.06, roughly 15 times faster.

A 10 second sentence therefore took 10 s or more for Kokoro on a computer and 20 to 40 s on a phone, and nothing played until the whole sentence was made. Sentences were also made at speed 1.0 and stretched by the audio track, which left Kokoro further behind above 1.0.

What changed:

- **Chunks.** Each sentence is cut at clause marks (comma, semicolon, colon, dash) or at spaces, never inside a word (`Chunker.java`). The first chunk of a run is at most 6 words so sound starts quickly after play or a voice switch; later chunks are at most 20 words. Chunks are made a few ahead (up to 6, within 3 sentences) and written to the track as each is ready. The sentence's pause follows its last chunk only. The sentence event fires when a sentence's first chunk is heard; word events keep offsets into the whole sentence.
- **Speed in the audio.** New audio is made at the reading speed. A speed change is still heard at once (the track stretches what was already made), and after the slider has been still for 600 ms the run restarts from the current sentence so new audio is made at the new speed and the track returns to 1.0.
- **Honest about slow voices.** If the track runs dry twice for 0.7 s or more in the first two minutes of a run, the service sends the `voice` event with `slow: true`, and the app shows one toast per voice per session pointing to the Piper voices. The voice lists say "Natural, slower" (Kokoro) and "Natural, quick" (Piper).
- **Panel scrolling.** The voice list inside the expanded player panel no longer scrolls on its own; it caught swipes and trapped the panel. The Settings voice list is unchanged.

## 9 December 2026: PDF reading order is tags first, then a block-based engine (0.8.5)

Magazine and newsletter pages read across rows (each line ran straight across all four columns) because the old engine looked for at most two global vertical gutters between 30% and 70% of the page width. Four narrow columns, a photo spanning three of them and a boxed sidebar have no such gutter. `pdf-layout.js` (LAYOUT_VERSION 8) now reads each page in this order of preference:

- **Tagged order.** If a page has a structure tree (`page.getStructTree()`, matched to `getTextContent({includeMarkedContent: true})` ids in `pdf-extract.js`) and the tags cover at least 90% of its text, text is read in the author's order, one tagged paragraph, heading or caption at a time (`pdf-tagged.js`). H1 to H6, Title, Caption and Note roles set the block type; Figure content is set aside; a generic P still gets its heading level from font size. A tree that jumps back up a column (over 30% of same-column neighbours) is not trusted. Untagged items (running heads, page numbers) are placed by geometry.
- **Geometric engine** for untagged pages and as the fallback (`pdf-order.js`):
  1. Lines from local evidence. Items on a baseline join when the gap is under 0.55 em, and split when it is over 3 em; in between, a split needs a whitespace corridor on the rows above and below. A line never crosses an image.
  2. Text blocks: lines that overlap horizontally, share a font size, keep a left edge or a centre and sit within 1.75 line heights.
  3. Masking, as in XY-Cut++ (arXiv 2504.10258): a full-width block or table, or a large full-width vertical gap (a new article), starts a new band, so a headline or a second article is not read among the columns of the first.
  4. Inside a band, Breuel's topological sort (Breuel 2003, "High performance document layout analysis"): A before B when they overlap horizontally and A is higher, or when A is wholly left of B and no box spans the space between them. Images and tables are boxes too, so text under a photo is read after the text above it.
- **Text in images** (map labels) lies inside an image rectangle by centre, and is set aside with the figure. An image carrying six or more sentence-length strings is a backdrop and its text stays prose.
- **Repairs.** Drop caps are joined to their paragraph ("T" + "he City" becomes "The City"; "A" + "number" keeps its space). Display type with a space inside a word ("L AYING", "APPRO VALS", "W A STE") is mended from a 32,000-word list (`wordlist.js`, licence in THIRD_PARTY_NOTICES.txt) by merging neighbouring tokens only when the merged word is known and at least one part is not, so two real words are never joined. PDF.js bakes those spaces into `item.str` (its combine option no longer exists), so geometry cannot recover them. A date line is not split at its comma. "CONTINUED PAGE 7" jump lines are set aside.
- **Boxed contents lists** ("Inside this issue": entries each with a page number) are detected and set aside as one block per entry, counted with the other set-aside items. Chosen over reading them because they repeat headlines the reader meets anyway.
- **Known limits.** Letter-spaced text with no word gaps at all ("c o n c e r n s a b o u t") is joined into one run. Text on a rotated baseline is still skipped at extraction. An untagged page can still split a paragraph that continues from the bottom of one column to a capitalised word at the top of the next.

## 10 December 2026: Supertonic voices added (0.8.7)

Kokoro is the only voice that sounds clearly better than Piper medium, and it is too slow on a phone. We looked for something between the two. Real-time factor (synthesis time / audio length) with the exact packs on sherpa-onnx 1.13.8, 4 threads on a 4-core x86 computer. A phone is 2 to 4 times slower, so the bar for a voice that keeps up is about 0.25 on the computer.

| Voice | RTF | Verdict |
|---|---|---|
| Kokoro int8 | 1.27 | too slow (kept, labelled "Natural, slower") |
| Piper Cori medium | 0.06 | quick |
| Piper Cori high | 0.26 | just over the bar |
| Piper Lessac high | 0.19 | under the bar, but left out: its voice data is under the Lessac Blizzard 2013 licence, not an open licence |
| Kitten nano | 0.245 | at the bar, but sounds worse than Piper |
| Kitten mini | 0.58 | too slow |
| Supertonic | 0.05 | fastest of all and the best sounding of the quick ones: added |
| Pocket | 0.49 to 0.69 | too slow |

- **Supertonic 2** (`sherpa-onnx-supertonic-tts-int8-2026-03-06`, 81 MB, 44100 Hz, 10 voices: Ava, Clara, Nora, Hazel, Iris are female; Owen, Felix, Silas, Theo, Arlo are male). Code is MIT; the model weights are OpenRAIL-M, which allows free redistribution and commercial use with use restrictions, so the licence is in THIRD_PARTY_NOTICES.txt. Quality value "studio", labelled "Natural, quick", listed first in the Voices screen.
- **Piper Lessac high** was fast enough but is left out: its MODEL_CARD names only the Lessac Blizzard 2013 dataset licence, which is not an open licence, and the app only ships openly licensed voices.
- **Why not the others.** Kitten mini and Pocket are too slow. Kitten nano is fast enough but sounds worse than Piper. Cori high is just over the bar.
- **Numbers.** Supertonic has no espeak-ng front end and reads the characters it is given. Measured by comparing audio lengths: "215 units" took as long as "two one five units" (1.78 s against 1.79 s, and 2.16 s for "two hundred fifteen units"), and "12%" came out shorter than "twelve". `SpeechText.java` therefore turns numbers, years, ordinals, money, percent, clock times and a few abbreviations (Mr., Dr., St., Ave. and similar) into words before text goes to a Supertonic voice. Kokoro and Piper are unchanged because espeak-ng does this for them.
- **Order and labels.** The Voices screen lists Supertonic, then Piper, then Kokoro. Only Kokoro says "Natural, slower".
- **Sample rate.** The audio track is built from the sample rate the engine reports, and the exporter resamples to its own 44100 Hz, so 44100 needed no change there.

## 11 December 2026: security round for hostile files and links (0.9.0)

Modelled on the round done for Folio. Every file, address and link Lector reads is treated as hostile. The full defence list, the limits table and how to run the tests are in `SECURITY.md`.

- **Book scripts could run in the app.** Foliate's frames were `sandbox="allow-same-origin allow-scripts"`, so a script inside an EPUB ran with the app's origin and could reach the Capacitor bridge. The frames now carry `allow-same-origin` only, and chapter documents are cleaned before they are shown (scripts, frames, objects, base tags, meta refresh, `on*` attributes and `javascript:` addresses removed; a per-chapter CSP that allows only blob and data resources). Patches in `mobile/web/vendor/foliate-js` are marked `LECTOR PATCH (security)`; re-apply them when updating foliate-js.
- **Limits live in one file**, `src/documents/limits.js`, and are checked before bytes are inflated or parsed: zip entry count, declared and actual sizes, compression ratio, unsafe names, XML nesting and entity tricks (external and recursive entities refused), HTML nesting, PDF page count, page size and text size, plus time budgets for opening a book and for the PDF worker.
- **Links never move the WebView.** A capture-phase guard stops every navigation, the Java WebView client drops any address that is not the app's own, and a tap on a link in a book goes to the system browser through `ShareIn.openLink` (http and https only, after the tap).
- **Article fetching** (`src/shared/url-safety.js`, `getWithRedirects`): http and https only, no credentials, ports 80, 443, 8080 and 8443 only, no private, loopback, link-local or single-label hosts, http upgraded to https, at most 5 redirects and each hop checked again. The phone cannot see what a name resolves to, so a public name that points at a private address is not caught; this is listed in `SECURITY.md`.
- **Native downloads.** The updater only accepts the asset it checked, follows redirects only to GitHub hosts, checks size and the SHA-256 digest GitHub publishes, and leaves Android's signature check as the last gate. Voice packs follow the same redirect rule, are capped at their pinned size, and the unpacker refuses traversal, absolute names, links and devices and caps entries and unpacked bytes. The rules are plain Java (`NetRules`, `TarRules`) with JUnit tests.
- **Android.** Cleartext traffic off with a network security config, WebView file access off, debugging only in debuggable builds, `file:` intents refused, shared files from our own providers refused, inbox files purged after an hour, FileProvider paths narrowed.
- **Backups** are validated field by field on import (kinds, block types, counts, lengths, numbers, addresses), not just parsed.
- **Mobile CSP** added (no `unsafe-eval`, no remote hosts, no inline script); the extension CSP now sets `object-src 'none'`, `base-uri 'none'` and limits `connect-src` to the voice host.
- **Tests.** `npm run hostile` builds a synthetic corpus (121 files, 134 with `--big`) into `test/hostile/out/` and opens each in its own capped process, asserting no hang, no network call, no script run and a plain error code. `test/safety.test.js` and `test/hostile.test.js` run in `npm test`; `npm run verify` now includes the hostile run.
- **Needs a device check:** the new CSP and the script-free book frames (Capacitor injects its bridge in a way a strict CSP can block), and the narrowed FileProvider paths with the camera plugin.

## 11 December 2026: faster reading without garbling (0.9.0)

Robert heard Supertonic mispronounce, skip words and breathe at 1.5x and above. The cause: Lector passed the reading speed straight to the model, and Supertonic's speed control squeezes its predicted sound lengths until whole syllables vanish. Measured with a speech recogniser (Moonshine tiny) on five test sentences, share of words wrong:

| Reading speed | Supertonic, model sped up | Supertonic, made at 1.0 then stretched | Piper Cori, model sped up |
|---|---|---|---|
| 1.25 | 15 to 18% | 1 to 4% | 3% |
| 1.5 | 45 to 63% | 9% | 9 to 11% |
| 2.0 | 76% | 35% | 10 to 26% |

- **Supertonic is always made at its normal pace** (reading speed 1.0, model speed 1.4). Anything faster is done by time-stretching the finished audio: on the audio track (`PlaybackParams`, which Android builds on Sonic) while reading, and with Sonic itself (vendored, Apache 2.0, `Sonic.java`) for exports and on phones that refuse `PlaybackParams`. Pitch stays put.
- **Piper and Kokoro are unchanged**: their own speed control holds up as well as stretching does.
- The cap lives in `Synth.maxModelRate`; `ReaderService` makes audio at `Synth.modelRate` and the track supplies the rest.

## 11 December 2026: crash, hang and soft-lock hardening (0.9.1)

Modelled on the Folio round. The goal: nothing stuck, nothing lost, nothing that needs the app to be force-stopped. Found by reading the code, then guarded by tests.

- **Opens could be hijacked.** `openRecent` took its place in line only after its first wait, so opening A then B quickly could let A finish last and take the screen, and a stale-PDF re-read carried on after Back. It now takes its place first and aborts the older parse.
- **Hangs.** The PDF worker had only a 10 minute limit; it now also ends after 60 s of silence, on `onmessageerror`, and when superseded. Pages view and covers had unbounded waits and a render that never settled held its slot for ever; each wait now has a limit and the renderer restarts after three failures. A 90 s ceiling shows "That is taking too long" for any open.
- **Lost places and a vanishing Library.** Position, view and save writes were separate read then write steps and could overwrite each other; they are one transaction now, and a localStorage journal covers a kill before the write lands. One damaged row used to make the whole Library list throw; rows are cleaned on read. Five IndexedDB modules remembered a failed open for ever; they retry. A row with a missing size made cache eviction delete everything.
- **Soft-locks.** A sheet whose close handler threw left its overlay on the page; Escape only worked with focus inside a sheet; lower stacked sheets could be tapped; "Try again" on a file did nothing. A global fault handler now answers any stray error with one plain toast.
- **Android service.** One symbol-only sentence ended a whole reading; a dead writer thread or failed audio track left "playing" over silence; neural synthesis and the system voice had no timeout; a user pause could be undone by audio focus coming back; a service that was killed or never bound left the screen preparing for ever. Each now ends in a message or a restart (twice for the audio track). The web side also asks the service what it is doing after 60 s (preparing) or 120 s (playing) without an event, and treats a plugin call that does not return in 30 s as stalled.
- **Two gates.** `npm run verify` stays Node only for CI. `npm run check` (renamed from the old bundle check, now `check:bundle`) runs verify plus the Playwright guards in `test/robust/`: regress, recovery, torture, perf and a seeded monkey. Documents for them are built in code and never committed.
- **Needs a device check:** every `ReaderService.java` and `ReaderPlugin.java` change (they were syntax-checked and the decision rules unit-tested, but not run against the Android SDK): the audio track restart, the system voice watchdog, the stopped event when the service disconnects, pause and audio focus with headphones pulled and a call coming in, the sleep timer at the end of a document, and killing the app from recents mid-reading then reopening.
- **Not done:** the shared `PlaybackController` (browser fallback) was not hardened; OCR progress still relies on its own Cancel.

