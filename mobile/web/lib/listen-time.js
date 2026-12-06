// SPDX-License-Identifier: GPL-3.0-or-later
// How long an item takes to hear. Library items keep a sentence count, not the text, so this is an
// estimate: about 16 words a sentence, 165 words a minute at speed 1, divided by the speech rate.

export const WORDS_PER_SENTENCE = 16;
export const WORDS_PER_MINUTE = 165;

const rateOf = (rate) => (Number.isFinite(rate) && rate > 0 ? rate : 1);

/** Minutes (not rounded) to hear `sentences` at `rate`. Null when the count is unknown. */
export function listenMinutes(sentences, rate = 1) {
  const n = Number(sentences);
  if (!Number.isFinite(n) || n <= 0) return null;
  return (n * WORDS_PER_SENTENCE) / WORDS_PER_MINUTE / rateOf(rate);
}

/** Total minutes for library items that have a sentence count. Items without one are left out. Null if none do. */
export function totalMinutes(items, rate = 1) {
  let sum = 0;
  let known = 0;
  for (const it of items) {
    const m = listenMinutes(it?.sentences, rate);
    if (m !== null) { sum += m; known++; }
  }
  return known ? sum : null;
}

/** Whole minutes: under an hour to the nearest minute (at least 1); an hour or more to the nearest 5. */
function rounded(minutes) {
  if (minutes < 59.5) return Math.max(1, Math.round(minutes));
  return Math.round(minutes / 5) * 5;
}

/** "1 min", "12 min", "1 h 40 min", "6 h". Empty when the time is unknown. */
export function formatListen(minutes) {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) return '';
  const m = rounded(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** The same, spoken: "1 hour 40 minutes". For screen reader labels. */
export function formatListenLong(minutes) {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) return '';
  const m = rounded(minutes);
  const unit = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (m < 60) return unit(m, 'minute');
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${unit(h, 'hour')} ${unit(r, 'minute')}` : unit(h, 'hour');
}
