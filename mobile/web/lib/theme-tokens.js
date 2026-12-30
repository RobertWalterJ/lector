// SPDX-License-Identifier: GPL-3.0-or-later
// Colour tokens for the Android app's own screens (library, settings, sheets, player). tokens.css is written from
// these at build time (mobile/scripts/build-web.mjs), on top of the shared tokens in src/constants.js, which the
// extension also uses and which stay as they are.
//
// Two palettes. Light is the default. Dark is used whenever the page colour shown is Night: chosen in Reading
// settings, or because "Follow the phone's dark mode" is on and the phone is dark (main.js sets
// <html data-theme="dark">). The reading page itself always follows its own page colour (READER.BACKGROUNDS).
//
// Contrast (checked in test/theme.test.js): text 4.5:1 on every surface it sits on, control edges and icons 3:1.

export const THEME = Object.freeze({
  light: {
    'ink-900': '#1D2433',
    'ink-600': '#4A5468',
    'ink-300': '#767E91', // control edges, checkbox ring, grip icons: 3:1 and up (was #A9B1C0, 2.16:1)
    surface: '#FFFFFF',
    'surface-alt': '#F3F4F7',
    panel: '#F6F7FA',
    border: '#D9DDE5', // a hairline between rows, never the only sign of a control
    accent: '#2F4FA3',
    'on-accent': '#FFFFFF',
    'on-ink': '#FFFFFF', // text on an ink-900 fill
    danger: '#B3261E',
    'on-danger': '#FFFFFF',
    success: '#2E7D4F',
    'toast-bg': '#1D2433',
    'toast-ink': '#FFFFFF',
    'toast-action': '#BFD0FF',
    scrim: 'rgba(29, 36, 51, 0.42)',
    'disabled-bg': '#D9DDE5',
    'disabled-ink': '#545C70',
    'press-shadow': '#1B2F63',
    shadow: '0 8px 24px rgba(29, 36, 51, 0.18)',
  },
  dark: {
    'ink-900': '#E6E9F0',
    'ink-600': '#AEB5C2',
    'ink-300': '#737D90',
    surface: '#171B22',
    'surface-alt': '#20252E',
    panel: '#1E232B',
    border: '#2E3440',
    accent: '#8FA8F0',
    'on-accent': '#10131A',
    'on-ink': '#14171C',
    danger: '#F2B8B5',
    'on-danger': '#3B0A07',
    success: '#8FD3A8',
    'toast-bg': '#2A303B',
    'toast-ink': '#E6E9F0',
    'toast-action': '#BFD0FF',
    scrim: 'rgba(0, 0, 0, 0.6)',
    'disabled-bg': '#2A303B',
    'disabled-ink': '#9BA3B2',
    'press-shadow': '#4B5E9E',
    shadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
  },
});

// The sentence being read. A band (--lamp) AND a bar beside its paragraph (--lamp-bar), so the place is never shown
// by colour alone. The band is as strong as it can be while body text on it stays at 7:1; the bar carries the 3:1.
// --lamp-word is the underline under the word being spoken. Light backgrounds use the light set, Night the night set.
export const LAMP = Object.freeze({
  light: { lamp: '#FFD25A', 'lamp-bar': '#A66A00', 'lamp-word': '#2F4FA3' },
  night: { lamp: '#554614', 'lamp-bar': '#F2C95C', 'lamp-word': '#F2C95C' },
});
