# Decisions

A record of the main technical decisions: what was decided, why, and what follows from it. Measurements are kept because they are the reason for the choice. Entries are in date order. Items marked **Device check** were reviewed and unit tested but need confirmation on a real device or browser.

## 2026-10-16: Extension architecture

- **Decision.** The service worker never pushes page text to the panel. It sends a small request (mode, tab id); the panel asks for extraction and receives blocks as the reply. Selected text from the context menu is held in memory for at most 10 seconds. The extractor is injected on demand and has no persistent content script.
- **Decision.** Render in slices of 400 blocks with `content-visibility: auto` instead of list virtualisation, and highlight with the CSS Custom Highlight API. Extraction was tested at 50,000 paragraphs; rendering at that size was not measured in a real browser. Add virtualisation if it proves slow.
- **Decision.** The lamp colour follows the reading background, not the browser's dark mode, so dark text never lands on a dark band.
- **Decision.** Pronunciation packs support a `next: "digit"` rule (replace only when a number follows), so "s." becomes "section" in "s. 34" but not in "the letter s.". Rule types: plain, case-sensitive, regular expression with named groups, and "next: capital".
- **Consequence.** "Read selected text" cannot be disabled when nothing is selected (that needs reading the page before the user asks), and "Read this page" from the empty state can fail on a tab the extension was not invoked on, because `activeTab` is only granted by the toolbar button, a hotkey or the context menu. The error says what to do.
- **Not verified in real Chrome:** `sidePanel.open()` from a gesture, the four hotkeys, the context menu, injection into a real page, screen readers, and whether a hotkey-opened panel can start audio without a click. A "Press play to start" fallback exists and is tested.

## 2026-10-17: Natural voice on the processor, Piper rather than Kokoro

- **Context.** The first Natural voice (Kokoro through kokoro-js) was measured in a real browser. On the processor path (onnxruntime-web, q8) 2.65 s of speech took 17.5 s to make (6.6x slower than real time; 3.33 s took 24.2 s, 7.3x). Four threads with cross-origin isolation gave no gain. On WebGPU with the 326 MB fp32 model it ran at 0.5 to 0.7x real time, but needed a graphics card, a 329 MB download and 12 to 17 s to first sound.
- **Decision.** Remove Kokoro from the extension and make small Piper voices (VITS, 63 MB, 22,050 Hz) the only Natural voice. Engines are `system` and `piper`. The worker imports `onnxruntime-web/wasm` (processor only), so the build ships the roughly 11 MB plain runtime and forbids the 21 MB graphics pair.
- **Evidence.** Piper (Alba) on the processor, one thread: real-time factor 0.30 to 0.31 on a quiet 16-core computer (0.42 to 0.86 when other programs were busy; single readings up to 1.8). Cori and Joe measured the same within noise. Model load 1.2 to 1.7 s. Package size fell from 30.3 MB to 14.5 MB, and `npm audit` went to zero advisories because the Node-only packages (sharp, onnxruntime-node) are no longer installed.
- **Consequence.** Piper voices sound plainer than Kokoro. A busy or slow computer can fall behind, so a one-time notice offers the Basic voice when the median real-time factor of three readings (ignoring the first, which includes one-off setup) is above 1.15. If the Natural voice fails mid-document, reading continues with the Basic voice from the same sentence and the person is told. The Natural voice highlights the sentence only; Piper reports no word timings and word positions are never guessed.
- **Fixed on the way.** Sentence splitting cut "R.S.O. 1990, c. P.13" in two, which stopped the citation rules matching; the splitter table gained "c." (before a statute chapter), Sched., para., subs., sec., cl., reg., v., et al., Blvd., Hwy. and others, each with a fixture.

## 2026-10-17: Safety rules for downloaded voices (extension)

- **Decision.** One network module. https only; hosts huggingface.co and `*.hf.co`, checked again after redirects; no cookies or referrer; size cap; SHA-256 and exact size checked before a file is kept; nothing stored on a mismatch. A verification record is checked on every load and a tampered file is deleted. The speech worker imports a network guard first (the bundle check fails if it is missing): inside the worker, requests to any address but the extension itself are refused and XMLHttpRequest, WebSocket and EventSource are removed.
- **Finding.** The Cache API refuses a single 325 MB entry although it accepted 92 MB, so files are stored in 32 MB parts with the record written last (an interrupted write counts as missing).
- **Finding.** The Cache API drops `#fragments` from keys, so parts keyed `#part-N` collapsed into one entry. Parts use a query string.
- **Finding.** A browser storage error (a DOMException with a numeric code) was shown as "offline". It now says the voice could not be saved, or that there is not enough space.
- **Consequence.** An extension with no host permissions can download: Hugging Face answers with the exact `chrome-extension://` origin and its CDN answers `*`. `unlimitedStorage` is not declared, so there is no extra install warning. Pinned commit `c10ece1aade47bb51c153c893d14e5bf8e5b7117` of `rhasspy/piper-voices` (MIT).

## 2026-10-17: Piper voices and licences

| Voice | Accent | Size | Licence |
|---|---|---|---|
| Alba (`en_GB-alba-medium`) | Scottish | 63,201,294 bytes | CC BY 4.0 (University of Edinburgh dataset); credit shown in the voice card |
| Jenny (Dioco) (`en_GB-jenny_dioco-medium`) | Irish | 63,201,294 bytes | Dioco dataset terms: use and commercial use allowed; attribution required and the voice must be called "Jenny (Dioco)" |
| Cori (`en_GB-cori-medium`) | English | 63,531,379 bytes | Public domain (LibriVox recordings) |
| Joe (`en_US-joe-medium`) | American | 63,201,294 bytes | CC0 (Nabu Casa voice datasets, which ask to be cited) |

- **Decision.** Only openly licensed voices are shipped. Voices chosen on licence cleanliness (public domain or CC0, nothing non-commercial). A voice with no verified gender has none in its label. The VCTK multi-speaker voice was not added: its accent-to-speaker table ships inside the corpus archive and was not mapped. There are no Canadian English voices in the collection.
- **Detail that mattered.** Each voice names its own espeak-ng voice in its configuration (Alba `en-gb-x-rp`, Cori `en`, Joe `en-us`). The pipeline reads `espeak.voice` from each configuration; hard-coding Alba's would have given Joe British sounds.
- **Piper pipeline.** Text is tidied and split at punctuation, phonemized by espeak-ng through `phonemizer`, mapped through the voice's `phoneme_id_map` (unknown sounds skipped, as Piper does), and run through onnxruntime-web. Speed sets the length scale to `length_scale / speed`. Over 600 ids raises "too long" and the engine splits and joins parts; nothing is truncated.
- **ZBA.** "ZBA" is spoken "zed B A" (Canadian), but the model clips the final stressed "A". Four spellings were compared by ear; the planning pack adds a comma after ZBA and ZBAs unless punctuation already follows. Other acronyms ending in a spelled "A" may clip the same way and are unchanged.

## 2026-12-05: Name, and Node 24

- **Decision.** The product is named **Lector** (one word for what it does; a lector reads aloud to others). The name lives only in `APP_NAME` and `appName`. Specifications from the working-name period are not part of this repository.
- **Decision.** Tests require Node 24 or newer. Node 22 fails 21 pronunciation-pack tests because it lacks regular-expression modifiers such as `(?-i:...)`. Chrome 125 and later and the Android WebView support them, so the shipped code is unaffected. Use `npx -y -p node@24 -- npm run verify` if the installed Node is older.

## 2026-12-05: Android app as a shared core in a Capacitor shell

- **Decision.** `src/` stays where it is and is the shared core. `mobile/web/` imports from it (document model, sentence splitter, controller, reading surface, pronunciation, extractor, prefs validator), so extension tests and build paths are unchanged.
- **Rejected: a PWA alone.** A shared link has to be fetched, and from a web page that hits CORS on most sites; the only way round is a proxy, which breaks "nothing leaves the device". A browser tab is also unreliable for screen-off listening. **Rejected: fully native.** It would discard the tested reading core.
- **Way in.** The Android share menu ("Read in Lector"), a paste box, the selection menu, shortcuts and a Quick Settings tile. A shared link is fetched natively (CapacitorHttp, no proxy), parsed with `DOMParser` (no scripts run), neutralised and read with Readability.
- **Basic voice.** The device's text-to-speech through `@capacitor-community/text-to-speech`, offline voices only. Android reports word ranges, so the word underline works. Android has no pause, so pause stops and resume restarts from the last word reached.
- **Quick Settings tile.** The tile only opens Lector with an action. Android blocks background clipboard reads, so the app reads the clipboard itself once it is in front.

## 2026-12-05: Documents (PDF, EPUB, Word, text)

- **Decision.** PDF uses a layout parser ported from an earlier PDF reading app by the same author and PDF.js 6.3.289 in a Web Worker. Added: up to two gutters (three-column pages), superscript footnote markers stripped, tables read row by row with the first row as headers when it looks like one, and references, footnotes, figures, captions and contents set aside and counted in one quiet line. EPUB (DRM-free; font obfuscation allowed), DOCX, and text and Markdown are supported; MOBI, FB2 and CBZ were added later through foliate-js.
- **Ways in.** "Open a document", "Open with" and Share from other apps (`FileInPlugin`, a private cache copy deleted after reading), and PDF links.
- **Device check.** PDF.js in the WebView worker.

## 2026-12-06: Protected books, and removing the Play Books and catalogue connections

- **Decision.** Lector never disturbs a protected book. A shared or opened file is copied into the app's private cache, read, then the copy is deleted; the original is never written to, moved or renamed. Lector never fetches a rights token (`acsTokenLink`, `.acsm`, Readium LCP) or tries to decrypt, because fetching a token can use up a publisher's device allowance. Protection is detected precisely: EPUB encrypted content other than font obfuscation, rights files (`rights.xml`, `license.lcpl`, `sinf.xml`), or chapters that decode as noise. A DRM-free book that merely carries a rights file still opens. A PDF with a security handler PDF.js cannot open is reported as protected, not broken; an owner-password-only PDF still reads. The message explains the book still opens in the app it came from. Lector never asks to become the default app for EPUB or PDF.
- **Decision.** The Google Play Books connection and the "Find free books" catalogues (Project Gutenberg, Standard Ebooks) were removed in 0.7.2 because they did not work well in use. Gone with them: the Google sign-in plugin, the Google Books calls and the catalogue downloads. The old code is under `_obsolete/` folders. Kept: protected-book detection, `.acsm` detection, and the notice that a Play Books share is only a short quote.
- **Consequence.** Network use is now only: a page or PDF link the user sends, hash-verified voice downloads, and GitHub update checks.

## 2026-12: Release signing and self-update

- **Decision.** Releases are signed with a key held only as the repository secrets `LECTOR_KEYSTORE_BASE64` and `LECTOR_KEYSTORE_PASSWORD` (alias `lector`). The debug key in the repository is for local test builds only. CI publishes a GitHub Release (`build-<run number>`, which Obtainium can follow) only when the release key is present, so a debug-signed build can never reach a device as an update.
- **Decision.** The updater uses `api.github.com` and the file host GitHub redirects to, only to check for and download a release. The read-only token is saved by a native plugin in private app storage; the web layer hands it over once and never reads it back; the redirect to file storage is followed without it. Checks are at most one a day and switchable, and a failed automatic check shows nothing. Before the installer is shown, the file must have Lector's package name, the same signing key as the installed app and a higher version code. Android has the final say.
- **Consequence.** The token was designed for a private repository, and the current updater requires one. Anonymous checks of public releases are not implemented.

## 2026-12-07: sherpa-onnx stays on 1.x

- **Finding.** sherpa-onnx 2.0 removed espeak-ng, which the Kokoro v0.19 and Piper packs depend on. With the same packs, 1.13.8 speaks with both and 2.0.3 with neither.
- **Decision.** Pin 1.13.8 (`mobile/scripts/fetch-sherpa-onnx.sh`, SHA-256 checked). Moving to 2.x needs packs that carry a lexicon. `Synth.java` treats an empty result as an error, so a silent engine shows a message instead of nothing.

## 2026-12-08: Neural voices are made in short chunks

- **Measured** (sherpa-onnx 1.13.8, 4-core x86; a phone is 2 to 4 times slower), real-time factor (RTF) = synthesis time / audio length: Kokoro int8 about 0.9 to 1.05 with a 1 to 5 s load; Piper medium about 0.06. A 10 s Kokoro sentence took 10 s or more on a computer and 20 to 40 s on a phone, with nothing playing until the whole sentence was made.
- **Decision.** Each sentence is cut at clause marks or spaces, never inside a word (`Chunker.java`). The first chunk of a run is at most 6 words so sound starts quickly; later chunks at most 20. Up to 6 chunks (within 3 sentences) are made ahead and written to the audio track as they finish. The sentence event fires when a sentence's first chunk is heard; word events keep offsets into the whole sentence.
- **Decision.** New audio is made at the reading speed. A speed change is heard at once (the track stretches what was already made); after the slider has been still for 600 ms the run restarts from the current sentence so audio is made at the new speed.
- **Decision.** If the track runs dry twice for 0.7 s or more in the first two minutes of a run, the service reports `slow: true` and the app shows one toast per voice per session pointing to the quicker voices. Lists say "Natural, slower" (Kokoro) and "Natural, quick" (the others).

## 2026-12-09: PDF reading order is tags first, then a block-based engine

- **Problem.** Magazine and newsletter pages read straight across rows because the old engine looked for at most two global gutters between 30% and 70% of page width. Four narrow columns, a photo spanning three of them and a boxed sidebar have no such gutter.
- **Decision.** `pdf-layout.js` (`LAYOUT_VERSION` 8) reads each page in order of preference:
  - **Tagged order.** If a page has a structure tree that covers at least 90% of its text, read in the author's order (`pdf-tagged.js`). H1 to H6, Title, Caption and Note set the block type; Figure content is set aside. A tree that jumps back up a column (over 30% of same-column neighbours) is not trusted. Untagged items (running heads, page numbers) are placed by geometry.
  - **Geometric engine** (`pdf-order.js`) for untagged pages and as the fallback: (1) lines from local evidence (items on a baseline join under 0.55 em, split over 3 em, in between a split needs a whitespace corridor); (2) text blocks from overlapping lines of one font size and a shared edge, within 1.75 line heights; (3) masking as in XY-Cut++ (arXiv 2504.10258), so a full-width block or a new article starts a new band; (4) inside a band, Breuel's topological sort (2003, "High performance document layout analysis"), with images and tables as boxes.
- **Repairs.** Drop caps are joined to their paragraph. Display type with spaces inside words ("L AYING", "APPRO VALS") is mended from a 32,000-word list (`wordlist.js`, licence in `THIRD_PARTY_NOTICES.txt`) by merging neighbours only when the merged word is known and at least one part is not. PDF.js bakes those spaces into `item.str`, so geometry cannot recover them. "CONTINUED PAGE 7" lines and boxed contents lists are set aside. Text inside an image (map labels) is set aside with the figure, unless the image carries six or more sentence-length strings (a backdrop).
- **Known limits.** Letter-spaced text with no word gaps is joined into one run; text on a rotated baseline is skipped at extraction; an untagged page can split a paragraph that continues from the bottom of one column to a capitalised word at the top of the next.

## 2026-12-10: Supertonic voices added

- **Measured** (same setup; a phone is 2 to 4 times slower, so the bar for keeping up is about 0.25 on the computer):

| Voice | RTF | Verdict |
|---|---|---|
| Kokoro int8 | 1.27 | too slow (kept, labelled "Natural, slower") |
| Piper Cori medium | 0.06 | quick |
| Piper Cori high | 0.26 | just over the bar |
| Piper Lessac high | 0.19 | fast enough but left out: its data is under the Lessac Blizzard 2013 licence, not an open licence |
| Kitten nano | 0.245 | at the bar, but sounds worse than Piper |
| Kitten mini | 0.58 | too slow |
| Supertonic | 0.05 | fastest, and the best sounding of the quick ones: added |
| Pocket | 0.49 to 0.69 | too slow |

- **Decision.** Add Supertonic 2 (`sherpa-onnx-supertonic-tts-int8-2026-03-06`, 81 MB, 44,100 Hz, ten voices: Ava, Clara, Nora, Hazel, Iris, Owen, Felix, Silas, Theo, Arlo). Code is MIT; the model weights are OpenRAIL-M (free redistribution and commercial use, with use restrictions), noted in `THIRD_PARTY_NOTICES.txt`. Listed first in the Voices screen.
- **Numbers.** Supertonic has no espeak-ng front end and reads the characters it is given ("215 units" took as long as "two one five units"; "12%" came out shorter than "twelve"). `SpeechText.java` therefore turns numbers, years, ordinals, money, percent, clock times and common abbreviations into words before text goes to a Supertonic voice. Kokoro and Piper are unchanged because espeak-ng handles this.

## 2026-12-11: Security round for hostile files and links (0.9.0)

Every file, address and link is treated as hostile. The defence list, limits table and test commands are in [SECURITY.md](../SECURITY.md).

- **Book scripts could run in the app.** Foliate's frames were sandboxed with `allow-same-origin allow-scripts`, so a script in an EPUB ran with the app's origin and could reach the Capacitor bridge. Frames now carry `allow-same-origin` only, chapter documents are cleaned (scripts, frames, objects, base tags, meta refresh, `on*` attributes and `javascript:` addresses removed) and each gets a CSP allowing only blob and data resources. Patches in `mobile/web/vendor/foliate-js` are marked `LECTOR PATCH (security)` and must be re-applied when foliate-js is updated.
- **Limits live in one file** (`src/documents/limits.js`) and are checked before bytes are inflated or parsed.
- **Links never move the WebView.** A capture-phase guard stops navigation, the Java WebView client drops any address that is not the app's own, and a tapped link in a book opens in the system browser (http and https only, after the tap).
- **Article fetching** (`src/shared/url-safety.js`): http and https only, no credentials, ports 80, 443, 8080 and 8443, no private, loopback, link-local or single-label hosts, at most 5 redirects with each hop rechecked. A public name that resolves to a private address cannot be detected from the web layer.
- **Native downloads and Android settings.** Updater and voice packs follow redirects only to GitHub hosts, check size and SHA-256, and the unpacker refuses traversal, absolute names, links and devices. Cleartext traffic off, WebView file access off, debugging only in debuggable builds, `file:` intents refused, our own providers refused as inputs, inbox files purged after an hour, narrowed FileProvider paths. A mobile CSP (no `unsafe-eval`, no remote hosts, no inline script) was added.
- **Tests.** `npm run hostile` builds a synthetic corpus (121 files, 134 with `--big`) and opens each in its own capped process, asserting no hang, no network call, no script run and a plain error code.
- **Device check.** The CSP and script-free book frames (Capacitor injects its bridge in a way a strict CSP can block) and the narrowed FileProvider paths with the camera plugin.

## 2026-12-11: Faster reading without garbling (0.9.0)

- **Problem.** Supertonic mispronounced, skipped words and breathed at 1.5x and above, because the reading speed was passed straight to the model, whose speed control squeezes predicted sound lengths until syllables vanish.
- **Measured** with a speech recogniser (Moonshine tiny) on five sentences, share of words wrong:

| Reading speed | Supertonic, model sped up | Supertonic, made at 1.0 then stretched | Piper Cori, model sped up |
|---|---|---|---|
| 1.25 | 15 to 18% | 1 to 4% | 3% |
| 1.5 | 45 to 63% | 9% | 9 to 11% |
| 2.0 | 76% | 35% | 10 to 26% |

- **Decision.** Supertonic is always made at its normal pace (reading speed 1.0, model speed 1.4). Anything faster is done by time-stretching the finished audio: `PlaybackParams` on the audio track while reading, and vendored Sonic (`Sonic.java`, Apache 2.0) for exports and phones that refuse `PlaybackParams`. Pitch stays put. Piper and Kokoro are unchanged. The cap is `Synth.maxModelRate`.

## 2026-12-11: Crash, hang and soft-lock hardening (0.9.1)

A crash, hang or soft-lock is a safety problem for a reading app: a person who cannot leave a screen, or loses their place, stops trusting it.

- **Opens could be hijacked.** `openRecent` took its place in line only after its first wait, so opening A then B quickly could let A finish last. It now takes its place first and aborts the older parse.
- **Nothing waits for ever.** The PDF worker ends after 60 s of silence (10 minutes overall), on `onmessageerror`, and when superseded. The Pages view and cover maker time their renderer and restart it after three failures. Every open has a 90 s ceiling with a plain message. The web side asks the Android service what it is doing after 60 s (preparing) or 120 s (playing) without an event, and treats a plugin call that does not return in 30 s as stalled.
- **Uncaught errors are caught.** One handler (`lib/faults.js`) turns a stray error or rejection into one plain toast and a record in `window.__lectorFaults`.
- **Saved data is mended or left out.** Rows are checked on read, so one bad row never hides the rest. Position, view and save writes are one transaction. The reading place is journalled to one small localStorage entry and replayed at the next start. Five IndexedDB modules retry a failed open instead of remembering it. A row with a missing size no longer makes cache eviction delete everything.
- **Soft-locks.** A sheet whose close handler threw left its overlay; Escape only worked with focus inside a sheet; lower stacked sheets could be tapped; "Try again" on a file did nothing. All fixed.
- **Android service.** One symbol-only sentence ended a whole reading; a dead writer thread or failed audio track left "playing" over silence; neural and system synthesis had no timeout; a user pause could be undone by audio focus returning. Each now ends in a message or a restart (the audio track is restarted twice first).
- **Two gates.** `npm run verify` stays Node-only for CI. `npm run check` adds the Playwright guards in `test/robust/`. Their documents are built in code and never committed.
- **Device check.** Every `ReaderService.java` and `ReaderPlugin.java` change: audio track restart, system-voice watchdog, the stopped event when the service disconnects, pause with audio focus (headphones unplugged, an incoming call), the sleep timer at the end of a document, and killing the app from recents mid-reading.
- **Not done.** The shared `PlaybackController` (browser fallback) was not hardened; OCR progress still relies on its own Cancel.

## 2026-12-30: The library never deletes by itself (0.9.2)

- **Problem.** The library pruned on every read to the newest 30 items and 30 days, deleting unfinished books and items on shelves, in Up next or with notes, and leaving their notes behind.
- **Decision.** `history.list()` deletes nothing and there is no count cap. The only automatic removal (`lib/tidy.js`, at start-up and when the setting changes) takes an item only if it is finished, on no shelf, not in Up next, has no notes, highlights or bookmarks, and was last opened more than 30 days ago. The setting is "Tidy finished items after 30 days" (stored key `keepThirtyDays`). Whenever an item leaves (tidying, Remove or Clear) its notes, shelf record, Up next place, original file and cached text go with it (`forgetItem`). Backup import restores every readable item.
- **Backup export on Android.** The WebView ignores `<a download>`, so `Exporter.saveFile` writes into Downloads through MediaStore on Android 10 and later, otherwise into the exports cache and opens the share sheet. The toast says "saved" only after the plugin reports it. **Device check.**
- **Stray "null".** `Element.append()` prints a null child as "null"; two call sites passed one. Fixed, with a test that fails on any native append of a possibly-null child, and the browser guards fail on any "null" or "undefined" text on screen.
- **Dark chrome and contrast.** Screens follow the page colour: when Night is shown, `data-theme="dark"` switches every token (see [design.md](design.md)). `--ink-300` was raised to 4.1:1 (from 2.16:1), small controls are 48 px, the lamp band was strengthened, and the place is also shown by a bar beside the current paragraph, since a band cannot reach 3:1 and keep 7:1 text. `test/theme.test.js` checks all of it. **Device check:** status and navigation bar icon colours in the dark chrome.

## 2026-12-30: First run, Settings pages, the More menu and layout that holds (0.9.3)

A review of 0.9.1 on screens at 412 px, 360 px, 206 px (200% display zoom), 160% text and in landscape found a first run with nothing to learn from, a 3,100 px Settings scroll, a 15-row reader menu, controls with more than one home, bare error screens, and a player that broke at large sizes. This is the rest of its High and Medium findings.

- **First run.** An empty Library teaches the one loop (share from Chrome, paste, open a file), offers "Hear how Lector reads" (a built-in text of about 90 words, `lib/first-run.js`, opened like any pasted text so it can be removed), and on the phone points to natural voices. It is drawn only while the Library has no items, and its markup is dropped as soon as one arrives.
- **Settings is six pages** (Reading, Voices, Look, Library and backup, Sounds, About) behind a short list that shows each page's current value. System Back and Escape go up a page before they leave Settings (`settings.up()`). The Sound lab is a sheet behind one row on Sounds, and the room-tone choice appears only while the room tone is on.
- **One home for each control.** Speed lives on the player's speed button; the Aa sheet is only for how the page looks (view, text size, page colour). Settings links to both rather than repeating them: a Reading speed row opens the same speed controls, and Look opens the Aa sheet.
- **The More menu** (`lib/more-menu.js`) has labelled groups, one icon per row, one Up next row that toggles, Go to page and Go to location as one row, and Remove last and set apart. Voice, Sleep timer and Up next are in the expanded player. Play next stays in the Library's multi-select.
- **Errors** (`lib/error-copy.js`) have an icon, a title, a plain cause and next steps (Try again only where there is something to retry, Open another file, Paste the text instead). The header no longer says "Opening" and the transport is hidden, not faded.
- **Library rows** show the source and "42 min left", "Not started" or "Finished". A time left is an estimate from the sentence count (`lib/listen-time.js`). The reading state is derived from the place: In progress means started and not finished, so opening an item and leaving no longer counts. "Mark as not started" and "Finished" still win.
- **Layout.** Segmented controls wrap instead of overflowing. The player bar uses a container query on its own width: below 304 px the 10-second skips step aside, below 260 px the info line goes too, and the play button is a fixed circle. In landscape on a phone the player is one row (buttons, scrubber, time left, speed). The browser guard measures these at 206 px, in landscape and at 160% text.
- **Voices.** The download button uses a down arrow and secondary weight, and a note says it can be heard after the download and how big it is. **Not done:** a sample before download. That needs a short pre-rendered clip per natural voice shipped in the app; none exist, and the app does not synthesise them without the model.
- **Not done from the review:** a heading style and font choice in the reader (F13), select-mode action bar (F14), toast and mini-player placement (F15), notification icons and predictive back (F17, F18), the Shelves chip clip (F19).
- **Device check.** Container queries and the landscape player in the Android WebView, and Settings Back with the system gesture.
