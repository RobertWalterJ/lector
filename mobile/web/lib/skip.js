// SPDX-License-Identifier: GPL-3.0-or-later
// Skip back and forward by a little time, or a couple of sentences. Pure: the reader asks "where do I land?"
// and the answer is a sentence index. No browser needed, so the tests cover it.
import { PACING } from '../../../src/constants.js';

export const SKIP_SETTINGS = Object.freeze(['5s', '10s', '2s']);
export const DEFAULT_SKIP = '10s';
export const SKIP_SENTENCES = 2;

export const sanitizeSkip = (v) => (SKIP_SETTINGS.includes(v) ? v : DEFAULT_SKIP);

/** Seconds for a time setting, or 0 for the sentence setting. */
export const skipSeconds = (setting) => (setting === '5s' ? 5 : setting === '10s' ? 10 : 0);

/** Words for the buttons: {n, unit: 'seconds'|'sentences', text: 'Back 10 seconds' style pieces}. */
export function skipLabel(setting, direction) {
  const s = sanitizeSkip(setting);
  const way = direction < 0 ? 'Back' : 'Forward';
  return s === '2s' ? `${way} ${SKIP_SENTENCES} sentences` : `${way} ${skipSeconds(s)} seconds`;
}

/** Estimated seconds to speak one sentence at a rate (1 = normal). */
export function sentenceSeconds(sentence, rate = 1) {
  const chars = String(sentence?.text ?? '').length;
  const r = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return chars / (PACING.CHARS_PER_SECOND_AT_1X * r);
}

/**
 * The sentence to land on.
 * @param {{text: string}[]} sentences
 * @param {number} index        the sentence being read
 * @param {-1|1} direction
 * @param {'5s'|'10s'|'2s'} setting   '2s' is two sentences
 * @param {{rate?: number, elapsedMs?: number, durationsMs?: number[] | null}} [o]
 *   elapsedMs: time already spent in the current sentence. durationsMs: real timings, when known (else estimated).
 */
export function skipTarget(sentences, index, direction, setting = DEFAULT_SKIP, { rate = 1, elapsedMs = 0, durationsMs = null } = {}) {
  const n = sentences?.length ?? 0;
  if (!n) return 0;
  const last = n - 1;
  const at = Math.min(last, Math.max(0, Number.isFinite(index) ? Math.trunc(index) : 0));
  const dir = direction < 0 ? -1 : 1;
  const secs = skipSeconds(sanitizeSkip(setting));
  if (!secs) return Math.min(last, Math.max(0, at + dir * SKIP_SENTENCES));
  const dur = (i) => {
    const real = durationsMs?.[i];
    return Number.isFinite(real) && real > 0 ? real / 1000 : sentenceSeconds(sentences[i], rate);
  };
  const spent = Math.max(0, Math.min(Number.isFinite(elapsedMs) ? elapsedMs / 1000 : 0, dur(at)));
  if (dir < 0) {
    let covered = spent;
    if (covered >= secs) return at; // far enough into a long sentence: back restarts it
    let i = at;
    while (i > 0 && covered < secs) {
      i -= 1;
      covered += dur(i);
    }
    return i;
  }
  let skipped = Math.max(0, dur(at) - spent); // what is left of this sentence counts as skipped
  let i = at + 1;
  while (i < last && skipped < secs) {
    skipped += dur(i);
    i += 1;
  }
  return Math.min(last, i);
}
