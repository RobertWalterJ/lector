// SPDX-License-Identifier: GPL-3.0-or-later
// Search in text: finds a word or phrase in a built document (src/playback/document-model.js),
// ignoring case and accents ("cafe" finds "Café"), and returns where it is with a short snippet.

/** Lower-cased, accent-free, whitespace-collapsed text, with each character's index in the original. */
function fold(text) {
  let out = '';
  const map = [];
  let space = false;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const at = i;
    i += ch.length;
    if (/\s/u.test(ch)) {
      if (!space && out) {
        out += ' ';
        map.push(at);
      }
      space = true;
      continue;
    }
    space = false;
    for (const c of ch.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()) {
      out += c;
      for (let k = 0; k < c.length; k++) map.push(at);
    }
  }
  return { out, map };
}

function snippetOf(text, start, end, width = 60) {
  const hit = end - start;
  const room = Math.max(0, width - hit);
  let from = Math.max(0, start - Math.floor(room / 2));
  let to = Math.min(text.length, end + Math.ceil(room / 2));
  if (from === 0) to = Math.min(text.length, Math.max(to, width));
  if (to === text.length) from = Math.max(0, Math.min(from, text.length - Math.max(width, hit)));
  const clean = (s) => s.replace(/\s+/g, ' ');
  return `${from > 0 ? '…' : ''}${clean(text.slice(from, to)).trim()}${to < text.length ? '…' : ''}`;
}

/**
 * @param {{sentences: {blockIndex: number, start: number, text: string}[]}} doc  from buildDocument
 * @param {string} query
 * @param {{limit?: number}} [opts]
 * @returns {{sentenceIndex: number, start: number, end: number, snippet: string, blockIndex: number, blockStart: number, blockEnd: number}[]}
 *   start and end are character offsets within the sentence's own text; blockStart and blockEnd
 *   are the same range in the block's text. Matches in a sentence are in reading order.
 */
export function findInDocument(doc, query, { limit = 500 } = {}) {
  const q = fold(String(query ?? '')).out.trim();
  if (!q || !doc?.sentences) return [];
  const results = [];
  for (let i = 0; i < doc.sentences.length && results.length < limit; i++) {
    const s = doc.sentences[i];
    const { out, map } = fold(s.text);
    for (let at = out.indexOf(q); at !== -1 && results.length < limit; at = out.indexOf(q, at + q.length)) {
      const start = map[at];
      const last = map[at + q.length - 1];
      // End of the last matched character in the original (it may be a multi-unit letter).
      let end = Math.min(s.text.length, last + String.fromCodePoint(s.text.codePointAt(last)).length);
      while (end < s.text.length && /\p{M}/u.test(s.text[end])) end++; // keep a following accent with its letter
      results.push({ sentenceIndex: i, start, end, snippet: snippetOf(s.text, start, end), blockIndex: s.blockIndex, blockStart: s.start + start, blockEnd: s.start + end });
    }
  }
  return results;
}
