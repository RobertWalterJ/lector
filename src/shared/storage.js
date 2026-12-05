// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences and the user's pronunciation entries (chrome.storage.sync), plus recent error
// codes (chrome.storage.local, codes only). Page text is never stored (spec 7.2).
import { PREF_DEFAULTS, READER, SPEED, STORAGE_KEYS, LIMITS, ENGINES, PRESETS, PIPER } from '../constants.js';
import { packForStorage } from '../pronunciation/dictionary.js';

const clamp = (v, min, max, fallback) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);

/** Returns a complete, valid prefs object from anything that was stored. */
export function sanitizePrefs(input) {
  const p = input && typeof input === 'object' ? input : {};
  const d = PREF_DEFAULTS;
  const r = READER.RANGES;
  const speeds = {};
  if (p.speeds && typeof p.speeds === 'object') {
    for (const [k, v] of Object.entries(p.speeds).slice(0, 100)) {
      if (k.length < 300) speeds[k] = clamp(v, SPEED.MIN, SPEED.MAX, 1);
    }
  }
  return {
    size: clamp(p.size, r.size.min, r.size.max, d.size),
    spacing: clamp(p.spacing, r.spacing.min, r.spacing.max, d.spacing),
    lineHeight: clamp(p.lineHeight, r.lineHeight.min, r.lineHeight.max, d.lineHeight),
    lineLength: clamp(p.lineLength, r.lineLength.min, r.lineLength.max, d.lineLength),
    background: Object.hasOwn(READER.BACKGROUNDS, p.background) ? p.background : d.background,
    font: Object.hasOwn(READER.FONTS, p.font) ? p.font : d.font,
    preset: Object.hasOwn(PRESETS, p.preset) || p.preset === 'custom' ? p.preset : d.preset,
    lineFocus: bool(p.lineFocus, d.lineFocus),
    wordHighlight: bool(p.wordHighlight, d.wordHighlight),
    autoStart: bool(p.autoStart, d.autoStart),
    autoScroll: bool(p.autoScroll, d.autoScroll),
    paragraphPauseMs: clamp(p.paragraphPauseMs, 0, 2000, d.paragraphPauseMs),
    // Settings saved by the first Natural voice said 'natural'; that is now this one.
    engine: p.engine === 'natural' ? ENGINES.PIPER : Object.values(ENGINES).includes(p.engine) ? p.engine : d.engine,
    voiceURI: typeof p.voiceURI === 'string' && p.voiceURI.length < 300 ? p.voiceURI : d.voiceURI,
    piperVoice: PIPER.VOICES.some((v) => v.id === p.piperVoice) ? p.piperVoice : d.piperVoice,
    speed: clamp(p.speed, SPEED.MIN, SPEED.MAX, d.speed),
    speeds,
    packs: Object.fromEntries(Object.entries(d.packs).map(([id, on]) => [id, bool(p.packs?.[id], on)])),
  };
}

export async function loadPrefs() {
  const got = await chrome.storage.sync.get(STORAGE_KEYS.PREFS);
  return sanitizePrefs(got[STORAGE_KEYS.PREFS]);
}

export async function savePrefs(prefs) {
  const clean = sanitizePrefs(prefs);
  await chrome.storage.sync.set({ [STORAGE_KEYS.PREFS]: clean });
  return clean;
}

export async function updatePrefs(patch) {
  return savePrefs({ ...(await loadPrefs()), ...patch });
}

/** Calls back with fresh prefs whenever they change anywhere (panel, settings, other computer). */
export function onPrefsChanged(callback) {
  const listener = (changes, area) => {
    if (area === 'sync' && changes[STORAGE_KEYS.PREFS]) callback(sanitizePrefs(changes[STORAGE_KEYS.PREFS].newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

// ---- User pronunciation entries ------------------------------------------------------------

function cleanEntries(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((e) => e && typeof e.from === 'string' && typeof e.to === 'string' && e.from && e.to)
    .map((e) => ({ from: e.from.slice(0, LIMITS.DICT_ENTRY_CHARS), to: e.to.slice(0, LIMITS.DICT_ENTRY_CHARS) }));
}

export async function loadUserEntries() {
  const meta = (await chrome.storage.sync.get(STORAGE_KEYS.DICT_META))[STORAGE_KEYS.DICT_META];
  const count = Number.isInteger(meta?.items) ? Math.min(meta.items, 20) : 0;
  const keys = Array.from({ length: count }, (_, i) => STORAGE_KEYS.DICT_PREFIX + i);
  const got = keys.length ? await chrome.storage.sync.get(keys) : {};
  return keys.flatMap((k) => cleanEntries(got[k]));
}

/**
 * Saves entries, split across items. Never drops entries silently: if the total would exceed
 * the budget, nothing is written and the result says so.
 * @returns {Promise<{ok: boolean, total: number, nearLimit: boolean}>}
 */
export async function saveUserEntries(entries) {
  const clean = cleanEntries(entries);
  const { items, total } = packForStorage(clean);
  if (total > LIMITS.DICT_TOTAL_BYTES || items.length > 20) return { ok: false, total, nearLimit: true };
  const old = (await chrome.storage.sync.get(STORAGE_KEYS.DICT_META))[STORAGE_KEYS.DICT_META];
  const set = { [STORAGE_KEYS.DICT_META]: { items: items.length } };
  items.forEach((it, i) => (set[STORAGE_KEYS.DICT_PREFIX + i] = it));
  await chrome.storage.sync.set(set);
  const stale = [];
  for (let i = items.length; i < (old?.items ?? 0); i++) stale.push(STORAGE_KEYS.DICT_PREFIX + i);
  if (stale.length) await chrome.storage.sync.remove(stale);
  return { ok: true, total, nearLimit: total > LIMITS.DICT_WARN_BYTES };
}

// ---- Error codes for the diagnostic report (codes only, never text) -------------------------

export async function recordErrorCode(code) {
  if (typeof code !== 'string' || code.length > 60) return;
  const got = (await chrome.storage.local.get(STORAGE_KEYS.ERRORS))[STORAGE_KEYS.ERRORS];
  const list = Array.isArray(got) ? got : [];
  list.push({ code, at: new Date().toISOString().slice(0, 10) });
  await chrome.storage.local.set({ [STORAGE_KEYS.ERRORS]: list.slice(-20) });
}

export async function loadErrorCodes() {
  const got = (await chrome.storage.local.get(STORAGE_KEYS.ERRORS))[STORAGE_KEYS.ERRORS];
  return Array.isArray(got) ? got.filter((e) => typeof e?.code === 'string') : [];
}

export async function clearAllData() {
  await chrome.storage.sync.clear();
  await chrome.storage.local.clear();
  await chrome.storage.session?.clear();
  if (globalThis.caches) for (const k of await caches.keys()) await caches.delete(k);
}
