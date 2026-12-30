// SPDX-License-Identifier: GPL-3.0-or-later
// The line under a library title: where it came from and where you are in it ("toronto.ca · 42 min left").
// Library items keep a sentence count and a position, not the text, so the time is an estimate (lib/listen-time.js).
import { formatListen, formatListenLong, listenMinutes } from './listen-time.js';

/** Minutes left in an item at `rate`, or null when its length is not known. */
export function minutesLeft(item, rate = 1) {
  const total = Number(item?.sentences) || 0;
  if (total < 1) return null;
  const done = Math.min(1, Math.max(0, Number(item?.progress) || 0));
  return listenMinutes(Math.max(1, total * (1 - done)), rate);
}

/**
 * Where the reader is, in words: "Finished", "Not started" or "42 min left" (or "60% read" when the length is unknown).
 * @param {object} item  a library item with `progress` (0 to 1) and `sentences`
 * @param {'unread'|'reading'|'finished'} state  the item's reading state
 */
export function progressText(item, state, rate = 1) {
  if (state === 'finished') return 'Finished';
  const p = Number(item?.progress) || 0;
  if (state === 'unread' || p <= 0) return 'Not started';
  const left = formatListen(minutesLeft(item, rate));
  return left ? `${left} left` : `${Math.round(p * 100)}% read`;
}

/** The same for a screen reader: "42 minutes left". */
export function progressSpoken(item, state, rate = 1) {
  if (state === 'finished') return 'Finished';
  const p = Number(item?.progress) || 0;
  if (state === 'unread' || p <= 0) return 'Not started';
  const left = formatListenLong(minutesLeft(item, rate));
  return left ? `${left} left` : `${Math.round(p * 100)} percent read`;
}

/** The whole line: the source, then the progress. */
export function itemMeta(item, state, rate = 1) {
  const source = item?.kind === 'text' ? 'Pasted text' : item?.source;
  return [source, progressText(item, state, rate)].filter(Boolean).join(' \u00b7 ');
}
