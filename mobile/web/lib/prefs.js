// SPDX-License-Identifier: GPL-3.0-or-later
// Settings on the phone. Same shape and the same validator as the extension (sanitizePrefs), kept
// in the app's own localStorage under the lector- prefix, never synced or backed up by the app.
// The shared validator drops keys it does not know, so the phone's own extras (letter spacing in
// em, follow the phone's dark mode, academic mode for PDFs, keep for 30 days, library sort) are
// validated here and saved beside it in the same record.
import { sanitizePrefs } from '../../../src/shared/storage.js';
import { PREF_DEFAULTS } from '../../../src/constants.js';
import { DEFAULT_SKIP, sanitizeSkip } from './skip.js';

export const PREFS_KEY = 'lector-prefs';

/** Letter spacing in em. The shared multiplier (0.12 em at 1) was too wide for a phone screen. */
export const LETTER_SPACING = Object.freeze({ MIN: 0, MAX: 0.12, STEP: 0.01, DEFAULT: 0.02 });

export const EXTRA_DEFAULTS = Object.freeze({
  letterSpacing: LETTER_SPACING.DEFAULT,
  followDark: false,
  academicPdf: true,
  keepThirtyDays: true,
  upNextAuto: true,
  librarySort: 'recent',
  pdfView: 'text',
  skipBy: DEFAULT_SKIP,
  keepScreenOn: true,
});

/** Android starts brighter than the extension: white page, slightly larger text. */
export const ANDROID_DEFAULTS = Object.freeze({ ...PREF_DEFAULTS, background: 'white', size: 20, preset: 'custom', ...EXTRA_DEFAULTS });

export function sanitizeExtras(input) {
  const p = input && typeof input === 'object' ? input : {};
  const d = EXTRA_DEFAULTS;
  const ls = typeof p.letterSpacing === 'number' && Number.isFinite(p.letterSpacing) ? Math.min(LETTER_SPACING.MAX, Math.max(LETTER_SPACING.MIN, p.letterSpacing)) : d.letterSpacing;
  const bool = (v, f) => (typeof v === 'boolean' ? v : f);
  return {
    letterSpacing: Math.round(ls * 100) / 100,
    followDark: bool(p.followDark, d.followDark),
    academicPdf: bool(p.academicPdf, d.academicPdf),
    keepThirtyDays: bool(p.keepThirtyDays, d.keepThirtyDays),
    upNextAuto: bool(p.upNextAuto, d.upNextAuto),
    librarySort: p.librarySort === 'title' ? 'title' : 'recent',
    pdfView: p.pdfView === 'pages' ? 'pages' : 'text',
    skipBy: sanitizeSkip(p.skipBy),
    keepScreenOn: bool(p.keepScreenOn, d.keepScreenOn),
  };
}

/** The page's storage, or null when the browser refuses it (blocked, or a private mode that throws). */
const defaultStorage = () => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};

let unsaved = null; // the latest settings a failed write could not keep, so they still hold until the app restarts

/** Whatever is stored, made safe. Damaged or partial text, or no storage at all, gives the defaults; valid keys are kept. */
export function loadPrefs(storage = defaultStorage()) {
  let raw = null;
  try {
    raw = JSON.parse(storage?.getItem(PREFS_KEY) ?? 'null');
  } catch {
    raw = null;
  }
  // A stored value that is not an object (a number, a list) is not settings.
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : unsaved ?? ANDROID_DEFAULTS;
  return { ...sanitizePrefs(src), ...sanitizeExtras(src) };
}

/** Saves, and hands back what it saved. A full or missing store is not an error: the settings hold for this session. */
export function savePrefs(prefs, storage = defaultStorage()) {
  const clean = { ...sanitizePrefs(prefs), ...sanitizeExtras(prefs) };
  try {
    if (!storage) throw new Error('no storage');
    storage.setItem(PREFS_KEY, JSON.stringify(clean));
    unsaved = null;
  } catch {
    unsaved = clean; // quota or privacy mode: not remembered after a restart, but kept for this session
  }
  return clean;
}

export function updatePrefs(patch, storage = defaultStorage()) {
  return savePrefs({ ...loadPrefs(storage), ...patch }, storage);
}

/**
 * What the reading surface should use right now: with "follow the phone's dark mode" on and the
 * phone dark, the page colour is Night. The saved choice is untouched.
 */
export function effectivePrefs(prefs, phoneIsDark) {
  return prefs.followDark && phoneIsDark ? { ...prefs, background: 'night' } : prefs;
}

/** Word spacing in em for a letter spacing in em (the extension's 3 to 1 ratio, from a lower base). */
export function wordSpacingFor(letterEm) {
  return Math.round((0.04 + 3 * letterEm) * 1000) / 1000;
}
