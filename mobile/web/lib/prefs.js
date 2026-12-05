// SPDX-License-Identifier: GPL-3.0-or-later
// Settings on the phone. Same shape and the same validator as the extension (sanitizePrefs), kept
// in the app's own localStorage under the lector- prefix, never synced or backed up.
import { sanitizePrefs } from '../../../src/shared/storage.js';
import { PREF_DEFAULTS } from '../../../src/constants.js';

export const PREFS_KEY = 'lector-prefs';

/** Android starts brighter than the extension: white page, slightly larger text. */
export const ANDROID_DEFAULTS = Object.freeze({ ...PREF_DEFAULTS, background: 'white', size: 20, preset: 'custom' });

export function loadPrefs(storage = globalThis.localStorage) {
  let raw = null;
  try {
    raw = JSON.parse(storage.getItem(PREFS_KEY) ?? 'null');
  } catch {
    raw = null;
  }
  return sanitizePrefs(raw ?? ANDROID_DEFAULTS);
}

export function savePrefs(prefs, storage = globalThis.localStorage) {
  const clean = sanitizePrefs(prefs);
  storage.setItem(PREFS_KEY, JSON.stringify(clean));
  return clean;
}

export function updatePrefs(patch, storage = globalThis.localStorage) {
  return savePrefs({ ...loadPrefs(storage), ...patch }, storage);
}
