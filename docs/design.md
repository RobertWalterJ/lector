# Design

The tokens below are defined once, in `src/constants.js` (shared) and `mobile/web/lib/theme-tokens.js` (Android screens), and written out as CSS custom properties at build time. Components never hard-code values. `test/theme.test.js` checks the contrast of every pair.

## Principles

1. **One action to start reading.** A shared link, a hotkey or a tap opens the reader and starts speaking. No setup screen stands in the way.
2. **The text is the interface.** The reading surface takes the space; controls stay small and in the same place. Nothing moves or competes with the words while reading.
3. **The highlight is the signature.** The moving sentence band is the one distinctive element. Everything else is calm so the eye can follow it. Colour means something: blue is for actions and the word cursor, the lamp only ever means "being read now".
4. **Plain words.** No technical vocabulary where a reader can see it: "Natural voice", not "model"; "Downloading", not "fetching weights".
5. **Progressive disclosure.** Play, pause and skip first. Speed, voice, sleep timer and Up next are in the pulled-up player; page colour and text size are under Aa. The rest is in Settings, as six short pages.
6. **Never lose the reader's place.** Every interruption has a one-tap way back to the sentence being read, and the place survives the app being killed.
7. **Errors give direction.** Say what happened and offer the next action as a button. No apologies, no dead ends.
8. **Accessible by construction.** WCAG 2.2 AA is the floor. One hero per screen, space as structure (sections are separated by space and a small label, not boxes), and short one-line guidance instead of paragraphs.

## Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `ink-900` | `#1D2433` | `#E6E9F0` | Primary text and icons |
| `ink-600` | `#4A5468` | `#AEB5C2` | Secondary text |
| `ink-300` | `#767E91` | `#737D90` | Control edges, grips (3:1 or more on every ground) |
| `surface` | `#FFFFFF` | `#171B22` | Chrome, sheets |
| `surface-alt` | `#F3F4F7` | `#20252E` | Transport bar, inputs |
| `panel` | `#F6F7FA` | `#1E232B` | Grouped controls |
| `border` | `#D9DDE5` | `#2E3440` | Hairlines between rows |
| `accent` | `#2F4FA3` | `#8FA8F0` | Primary actions, focus ring, progress |
| `danger` | `#B3261E` | `#F2B8B5` | Errors |
| `success` | `#2E7D4F` | `#8FD3A8` | Confirmations |

The dark chrome is used when the page colour shown is Night (chosen, or the device is dark with "Follow the device's dark mode" on).

**Page colours** (the reading area only): White `#FFFFFF`, Paper `#FBF8F1`, Mist `#EAF1F8`, Sage `#EDF3EA`, Grey `#EEEEEE`, Night `#14171C` with text `#DDE2EA`.

**Highlight.** The sentence band (`lamp`) is `#FFD25A` on light pages and `#554614` on Night, with body text on it at 7:1. Because a band cannot reach 3:1 against the page while keeping 7:1 text on it, the place is also shown by a 5 px bar beside the current paragraph (`lamp-bar`, 3:1 or more on every page colour). The current word has a 3 px underline (`lamp-word`).

**Contrast rules.** Body text at least 7:1 on every page colour; interface text at least 4.5:1; icons and control edges at least 3:1; focus ring at least 3:1 against both neighbours.

## Typography

Atkinson Hyperlegible Next (SIL OFL, bundled, variable weight) for the interface and default reading text. Lexend and OpenDyslexic are selectable if their font files are present. Interface scale: 12 caption, 14 body, 16 emphasis, 20 title; weights 400 and 600. Sentence case, no all-caps labels. Reading text uses its own size and spacing preferences, independent of the interface scale.

## Shape, spacing and motion

- **Spacing scale:** 4, 8, 12, 16, 24, 32, 48. Gutters 16 px on a phone.
- **Corners by hierarchy:** controls about 12 px, panels and the top of sheets 20 px, pills and the play button fully round.
- **Elevation** only where something sits above the text: the transport bar, sheets and popovers. The reading area is never boxed.
- **Targets:** at least 48 px for tabs, chips, row buttons and the speed pill on Android (44 to 48 px minimum, 72 px play button); 40 px icon buttons and a 56 px play button in the extension.
- **Motion:** 120 to 200 ms with an ease-out curve; the word underline moves without animation; everything is off under `prefers-reduced-motion`. Nothing animates on its own while the user is reading.
- **Icons:** Lucide (ISC), inline SVG, stroke 1.75, every icon button with an accessible name.
- **Forced colours** (Windows High Contrast): system colours; the highlight becomes an outline and the word marker stays an underline.

## Components

- **Play button:** states idle, preparing (progress ring), playing, paused, error (outline only; the banner explains).
- **Transport bar:** previous and next sentence, speed chip, voice, display, contents.
- **Segmented control** for page colour, skip and pause (it wraps when its labels no longer fit); speed is chips, a slider and steps in the player; **detent scale** (tap or drag across segments, `role="slider"`) for text size and spacing; **switch** for settings; **rows** at least 56 px with a hairline and no box.
- **Progress line:** a slider; arrow keys move by sentence, Page keys by paragraph.
- **Back to reading pill:** appears when the current sentence scrolls out of view; auto-scroll pauses while it is visible.
- **Banners:** inline, one at a time, at most two actions. **Toasts:** four seconds, one action, never for errors.
- **Sheets:** modal; focus moves in and returns to the trigger on close; Escape and Back close the top sheet; the reading area stays visible behind.
- **Highlight:** CSS Custom Highlight API, so no DOM wrapping and screen readers are undisturbed.

## Copy

Plain, calm, brief; active voice; the same action keeps the same name everywhere ("Read this page", "Read selection aloud"). No apologies or exclamation marks in errors. Canadian spelling. Never shown to users: model, engine, TTS, WASM, ONNX, token, chunk, cache (except "Clear all data").
