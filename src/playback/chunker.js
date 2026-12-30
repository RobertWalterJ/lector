// SPDX-License-Identifier: GPL-3.0-or-later
// Length-safe chunking. A chunk over an engine's limit is split at semicolons,
// then colons, then commas, then hard-split. Nothing is dropped: the pieces always join
// back into the original text.

const SEPARATORS = [';', ':', ','];

/**
 * @param {string} text
 * @param {number} limit        engine.maxInputUnits
 * @param {(s: string) => number} count   engine.countUnits
 * @returns {string[]} pieces whose concatenation equals `text`
 */
export function splitToLimit(text, limit, count = (s) => s.length) {
  if (count(text) <= limit) return [text];
  return splitAt(text, limit, count, 0);
}

function splitAt(text, limit, count, level) {
  if (count(text) <= limit) return [text];
  if (level >= SEPARATORS.length) return hardSplit(text, limit, count);

  const sep = SEPARATORS[level];
  const parts = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === sep) {
      parts.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) parts.push(text.slice(start));
  if (parts.length === 1) return splitAt(text, limit, count, level + 1);

  // Pack greedily so sentences stay whole where they fit and pauses are not added needlessly.
  const out = [];
  let acc = '';
  for (const part of parts) {
    const pieces = count(part) > limit ? splitAt(part, limit, count, level + 1) : [part];
    for (const piece of pieces) {
      if (acc && count(acc + piece) > limit) {
        out.push(acc);
        acc = '';
      }
      acc += piece;
    }
  }
  if (acc) out.push(acc);
  return out;
}

const GLUE = /^[\p{M}\u200d\ufe0f\u{1f3fb}-\u{1f3ff}]/u;

/** Moves a hard cut back so it never lands inside a surrogate pair, an emoji sequence or before a combining mark. */
function clusterSafeCut(text, cut) {
  let c = cut;
  const floor = Math.max(1, Math.floor(cut * 0.5));
  while (c > floor) {
    const code = text.charCodeAt(c - 1);
    const splitsPair = code >= 0xd800 && code <= 0xdbff;
    const prevJoiner = code === 0x200d;
    if (splitsPair || prevJoiner || GLUE.test(text.slice(c, c + 2))) c--;
    else break;
  }
  // Nothing safe within the window: at least do not split a surrogate pair.
  if (c <= floor) {
    const code = text.charCodeAt(cut - 1);
    return code >= 0xd800 && code <= 0xdbff && cut > 1 ? cut - 1 : cut;
  }
  return c;
}

function hardSplit(text, limit, count) {
  const out = [];
  let rest = text;
  while (count(rest) > limit) {
    let cut = Math.min(limit, rest.length);
    while (cut > 1 && count(rest.slice(0, cut)) > limit) cut = Math.floor(cut * 0.9);
    const space = rest.lastIndexOf(' ', cut - 1); // cut - 1: the piece keeps its space, so it must still fit the limit
    if (space > cut * 0.5) cut = space + 1;
    else cut = clusterSafeCut(rest, cut);
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out;
}
