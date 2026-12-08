// SPDX-License-Identifier: GPL-3.0-or-later
// Pure logic for the Now playing sheet: speed stepping and wording, and the short list of voices that
// are already on the phone. No DOM here, so it is tested on its own.
import { SPEED } from '../../../src/constants.js';

/** The plus and minus buttons move by this much. */
export const SPEED_STEP = 0.1;
/** The quick chips under the slider. */
export const SPEED_CHIPS = Object.freeze([...SPEED.PRESETS]);

const round2 = (n) => Math.round(n * 100) / 100;

/** Keeps a speed inside the allowed range, to two decimals. Anything that is not a number reads as 1.0. */
export function clampSpeed(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return round2(Math.min(SPEED.MAX, Math.max(SPEED.MIN, n)));
}

/** One step up (direction 1) or down (-1), clamped. 0.8 down gives 0.75, the slowest speed. */
export function stepSpeed(v, direction) {
  const dir = direction < 0 ? -1 : 1;
  return clampSpeed(clampSpeed(v) + dir * SPEED_STEP);
}

/** True when another step in that direction would change nothing. */
export function atLimit(v, direction) {
  return stepSpeed(v, direction) === clampSpeed(v);
}

/** "1.2", "1.0", "0.75": one decimal at least, two when they are needed. */
export function speedNumber(v) {
  const s = clampSpeed(v).toFixed(2);
  return s.endsWith('0') ? s.slice(0, -1) : s;
}

/** "1.2×" */
export function speedLabel(v) {
  return `${speedNumber(v)}×`;
}

/** "1.2 times", for screen readers. */
export function speedWords(v) {
  return `${speedNumber(v)} times`;
}

/** The name of the button that opens the sheet. */
export function speedButtonLabel(v) {
  return `Reading speed, ${speedWords(v)}. Change.`;
}

/** The chip that matches the speed (to within a hair), or null. */
export function matchingChip(v) {
  const n = clampSpeed(v);
  return SPEED_CHIPS.find((c) => Math.abs(c - n) < 0.001) ?? null;
}

const looksLikeCode = (name) => /^[a-z]{2,3}([-_][A-Za-z0-9]+)+$/.test(String(name ?? '').trim());

/**
 * The voices to offer in the Now playing sheet: natural voices that are already installed, the phone's
 * default voice, and the phone voice in use if it is a particular one. Nothing that needs a download.
 * @param {object[]} voices  the reader's list: [{id, name, engine, installed}]
 * @param {string} selectedId  the voice id in use ('' counts as the phone default)
 * @returns {{id: string, label: string, type: 'Natural' | 'Phone', selected: boolean}[]}
 */
export function installedVoices(voices, selectedId = '') {
  const list = Array.isArray(voices) ? voices : [];
  const current = selectedId || 'system:default';
  const out = [];
  const seen = new Set();
  const add = (id, label, type) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, label, type, selected: id === current });
  };
  for (const v of list) if (v?.engine === 'neural' && v.installed) add(v.id, String(v.name || 'Natural voice'), 'Natural');
  add('system:default', 'Default voice', 'Phone');
  if (current !== 'system:default' && String(current).startsWith('system:')) {
    const v = list.find((x) => x?.id === current);
    add(current, v && !looksLikeCode(v.name) ? String(v.name) : 'Chosen phone voice', 'Phone');
  }
  return out;
}

/** The line on the voice that is being loaded: "Loading Emma…". */
export function voiceLoadingText(label) {
  return `Loading ${String(label ?? '').trim() || 'voice'}\u2026`;
}
