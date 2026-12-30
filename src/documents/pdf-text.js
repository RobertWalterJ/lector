// SPDX-License-Identifier: GPL-3.0-or-later
import { WORDS } from './wordlist.js';

// Small text helpers for PDF extraction: glyphs with no Unicode mapping, letter-spaced text, and
// the PDF's own outline. Pure functions, no PDF.js.

// Control characters (except tab, newline and carriage return), the replacement character and
// Private Use Area code points. A font with no Unicode mapping leaves these behind.
const BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F�-]/g;

export const countBad = (s) => (s.match(BAD) || []).length;
export const stripBad = (s) => s.replace(BAD, '');

/**
 * Letter-spaced text ("P a p e r s", set that way in running heads) joined back into words.
 * Words are separated by two or more spaces inside one item; separate items are separate words,
 * which the caller handles. Needs at least `min` single characters in all, else null.
 * @returns {string|null}
 */
export function despace(s, min = 4) {
  const t = s.trim();
  if (!t || !t.includes(' ')) return null;
  let singles = 0;
  const words = t.split(/ {2,}/).map((w) => {
    if (/^\S( \S)+$/u.test(w)) {
      singles += [...w].filter((c) => c !== ' ').length;
      return w.replace(/ /g, '');
    }
    return w;
  });
  return singles >= min ? words.join(' ') : null;
}

/** A short run of single characters ("o n") that is letter-spaced only if its neighbours are. */
export const isSpacedRun = (s) => /^\S( \S)+$/u.test(s.trim());

/**
 * The PDF's own table of contents as a flat list in reading order.
 * @param {{title?: string, dest?: any, items?: object[]}[]|null} raw  PDF.js getOutline() result
 * @param {(dest: any) => Promise<number|null>} resolve  destination to 1-based page number
 * @returns {Promise<{title: string, page: number, level: number}[]>}
 */
export async function mapOutline(raw, resolve, { maxItems = 2000, maxDepth = 6 } = {}) {
  const out = [];
  const walk = async (items, level) => {
    for (const it of items || []) {
      if (out.length >= maxItems) return;
      const title = stripBad(String(it?.title ?? '')).replace(/\s+/g, ' ').trim();
      let page = null;
      try {
        page = it?.dest != null ? await resolve(it.dest) : null;
      } catch {
        page = null;
      }
      if (title && page) out.push({ title, page, level });
      if (level < maxDepth) await walk(it?.items, level + 1);
    }
  };
  await walk(raw, 1);
  return out;
}

// ---------- spaces inside display words ----------

// Words of one to three letters that count as real words when judging a split. A single letter
// other than A and I is not a word.
const SHORT = new Set(('a i am an as at be by do go he if in is it me my no of oh on or so to up us we ad air all and any are art bad bar bay bed big bit box boy bus but buy can car day did dry due end eye far fee few fit fly for fun gas get got had has her hip his hit hot how its job key kid law lay led leg let lie lot low map may mid new nor not now off oil old one our out own pay per put red rid run say sea see set she sit six the tax ten too top try two use via war was way who why win yes yet you zoo').split(' '));
let wordSet = null;
const words = () => (wordSet ||= new Set(WORDS.split(' ')));

export const isKnownWord = (w) => isWordIn(words(), w);
const isWordIn = (set, w) => {
  const s = w.toLowerCase();
  if (s.length <= 3) return SHORT.has(s);
  if (set.has(s)) return true;
  for (const suf of ['s', 'es', 'ed', 'd', 'ing', 'ly']) if (s.endsWith(suf) && s.length - suf.length >= 4 && set.has(s.slice(0, -suf.length))) return true;
  return s.endsWith('ies') && set.has(`${s.slice(0, -3)}y`);
};

/** Does this text look like display type: mostly capitals, or set larger than the body? */
export const looksDisplay = (text, size, body) => {
  const letters = text.replace(/[^A-Za-z]/g, '');
  return (letters.length >= 6 && letters.replace(/[^A-Z]/g, '').length / letters.length >= 0.7) || size >= body * 1.3;
};

/**
 * Display type is often tracked and kerned so that a space lands inside a word: "APPRO VALS",
 * "W A STE", "L AYING". Joins neighbouring tokens when the joined word is a known word and at
 * least one part is not (so two real words are never merged).
 */
export function repairDisplaySpaces(text, set) {
  if (!text.includes(' ')) return text;
  set ||= words();
  const toks = text.split(' ');
  const plain = (t) => /^[A-Za-z]+$/.test(t);
  const out = [];
  for (let i = 0; i < toks.length;) {
    let merged = null;
    for (let n = Math.min(6, toks.length - i); n >= 2 && !merged; n--) {
      const parts = toks.slice(i, i + n);
      // Punctuation may only close the last part ("WASTE,").
      const lastCore = parts[n - 1].replace(/[.,;:!?'"’”)]+$/, '');
      const cores = [...parts.slice(0, -1), lastCore];
      if (!cores.every(plain)) continue;
      const word = cores.join('');
      // Three-letter words only from pieces that are all non-words with a lone letter among them ("HO W").
      const shortOk = word.length === 3 && cores.some((c) => c.length === 1) && cores.every((c) => !isWordIn(set, c));
      if (word.length < 3 || (word.length === 3 && !shortOk) || word.length > 14 || !isWordIn(set, word)) continue;
      if (cores.every((c) => isWordIn(set, c))) continue;
      // "HOW L ANDFILLS": a lone letter belongs with the word after it when that makes a word.
      const lastPart = cores[n - 1];
      const after = toks[i + n]?.replace(/[.,;:!?'"\u2019\u201d)]+$/, '');
      if (lastPart.length === 1 && after && plain(after) && isWordIn(set, lastPart + after) && !isWordIn(set, lastPart)) continue;
      merged = { text: word + parts[n - 1].slice(lastCore.length), n };
    }
    if (merged) { out.push(merged.text); i += merged.n; } else out.push(toks[i++]);
  }
  return out.join(' ');
}
