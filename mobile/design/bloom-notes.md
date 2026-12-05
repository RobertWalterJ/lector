# OpenRead for Android: what to borrow from Bloom

Companion to `OpenRead-Android-Handoff.md`, section 6. Prepared 5 December 2026.

Bloom is Robert's coffee notebook app: `RobertWalterJ/Bloom` on GitHub, live at `robertwalterj.github.io/Bloom/`. Its design rules are in `DESIGN.md` and the live tokens in `css/app.css`. Section 7 of `DESIGN.md` (the "duotone pass") overrides sections 2 and 4, and `app.css` follows section 7.

## Decided with Robert (5 December 2026)

- **Palette: light overall, with real whites.** White page and surfaces, very pale cool greys for panels (for example `#F6F7FA`), OpenRead blue as the one accent, the yellow lamp for the sentence being read. No cream, no dark-first look; Night stays available as a page colour.
- **Corners: soft, not squared.** About 12 px on buttons, chips and inputs, 20 px on panels and the top of sheets, a full circle for the play button. Keeps the brighter, friendlier feel.
- **Everything else in this note is Claude's call;** Robert is fine with it.

## The one tension (now settled)

The handoff asks for **simple and bright, more white, one blue accent, warm yellow lamp**. Bloom is **cream and ink duotone with one signal red**. Do not import Bloom's palette. Borrow its structure, its tactile controls and its restraint; keep OpenRead's own colours.

## Borrow

### Principles (Bloom `DESIGN.md` section 1)

- **One hero per screen.** Reader: the text, with the play button as the single dominant control. Home: the paste box or the most recent item. Voice and look: the live preview sentence.
- **Space is structure.** No boxed cards by default. Separate sections with about 40 px of space and a small section label, not borders. Use a filled panel only for grouped controls (the transport bar, the voice picker).
- **Colour means something.** Chrome stays ink on white. Blue is for actions and the word cursor; the yellow lamp only ever means "being read now". Nothing else is coloured.
- **Explain in one line.** Voice and settings screens get one plain sentence of guidance, not paragraphs.
- **Open straight into the job** (the iA Writer influence). No welcome wall. A shared article lands in the Reader, ready to play.

### Controls (Bloom section 4 and 7)

- **Tactile buttons that press in:** 2 px ink edge, a hard offset shadow (`0 3px 0`) that collapses on press (`translateY(3px)`), 90 ms. Primary button: ink fill with the shadow in the accent colour (OpenRead blue, where Bloom uses red).
- **Segmented control like a transport bar:** one outlined box divided by vertical rules, the active segment inverted. Good fit for speed (0.8x, 1x, 1.2x, 1.5x) and page colour (White, Paper, Mist, Night).
- **Detent scale instead of sliders:** a row of segments you tap or drag across, filled up to the value, `role="slider"`. Use it for text size and line spacing; easier to hit than a thin slider.
- **Physical switch:** 52 by 32, outlined track, filled knob.
- **Rows:** 56 px minimum, hairline divider, no box. For recent items and settings lists.
- **Sheets:** full height on the phone, grab handle, bold title, sticky footer with the primary button.
- **Haptics:** about 6 ms on primary presses (play, pause), 4 ms per detent. Guard for support.
- **Motion:** 120 to 200 ms, `cubic-bezier(.2, .8, .2, 1)`; all off under `prefers-reduced-motion`.

### Layout (Bloom section 6)

- 16 px gutters on the phone, 24 px from 600 px up; maximum column about 560 px for reading comfort.
- Top bar 52 px: small wordmark on the left, icon buttons on the right.
- Small mono uppercase labels for metadata only (source site, reading time, voice name), never for body text.

### Empty states and voice of the copy (Bloom sections 5 and 8)

- Bloom uses one small dithered illustration for quiet moments only. OpenRead could do the same with a single simple drawing (for example an open book or a lamp) on Home with nothing shared yet: "Nothing here yet. Share an article from Chrome, or paste some text."
- Warm, plain, a little dry. Canadian spelling, no em dashes.

## Do not borrow

- **Doto dot-matrix numerals and Space Mono for running text.** Fine for Bloom's dose numbers; hard going for a dyslexic reader. Reading text stays in the face chosen for OpenRead (check Atkinson Hyperlegible against `src/fonts/` and `docs/decisions.md`).
- **The cream background and duotone palette.** Conflicts with "more white". Paper is already one of OpenRead's page colours if Robert wants warmth.
- **1-bit dithered photos, stipple textures, dot-grid backgrounds.** Decoration that competes with text.
- **4 px squared corners everywhere.** Bloom chose squared to look like hardware; OpenRead uses soft corners (see "Decided with Robert").
- **Signal red.** OpenRead's accent is blue, and red near text reads as an error.

## Quick token map

| Role | Bloom | OpenRead (keep) |
|---|---|---|
| Page | `#EEE6D2` cream | White `#FFFFFF` (plus Paper, Mist, Night) |
| Ink | `#1C1A15` | `#1D2433`, secondary `#4A5468` |
| Accent | `#E0301E` red | `#2F4FA3` blue |
| Live state | red | lamp `#FFE2A1` (sentence), blue (word) |
| Hairline | `#CFC5AC` | `#D9DDE5` |
| Press shadow | 3 px, ink or red | 3 px, ink or blue |
| Targets | 52 to 56 px | 44 px minimum, play button 72 px |
