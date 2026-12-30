// SPDX-License-Identifier: GPL-3.0-or-later
// Sentence splitting: Intl.Segmenter, then a merge pass for abbreviations that must not end
// a sentence. Boundaries are computed once, from the displayed text.

/**
 * Merge modes decide whether a sentence break after the abbreviation is cancelled:
 *   always       never a sentence end ("Dr. Smith")
 *   digit        only when a number or "(" follows ("s. 34", "No. 5")
 *   lowerOrDigit when a lower-case letter or number follows ("etc. and", "approx. 40")
 *   street       like lowerOrDigit, or a compass direction ("Queen St. W.")
 *   capital      only when a capital letter follows ("Smith v. Jones")
 *   citation     only when a statute chapter follows: "c. 21", "c. P.13", "c. C-5"
 * One test fixture per entry lives in test/sentences.test.js.
 */
export const ABBREVIATIONS = Object.freeze([
  { abbr: 's.', mode: 'digit' },
  { abbr: 'ss.', mode: 'digit' },
  { abbr: 'o. reg.', mode: 'always' },
  { abbr: 'no.', mode: 'digit' },
  { abbr: 'nos.', mode: 'digit' },
  { abbr: 'e.g.', mode: 'always' },
  { abbr: 'i.e.', mode: 'always' },
  { abbr: 'etc.', mode: 'lowerOrDigit' },
  { abbr: 'approx.', mode: 'lowerOrDigit' },
  { abbr: 'st.', mode: 'always' },
  { abbr: 'ave.', mode: 'street' },
  { abbr: 'rd.', mode: 'street' },
  { abbr: 'dr.', mode: 'always' },
  { abbr: 'mr.', mode: 'always' },
  { abbr: 'ms.', mode: 'always' },
  { abbr: 'inc.', mode: 'lowerOrDigit' },
  { abbr: 'ltd.', mode: 'lowerOrDigit' },
  { abbr: 'fig.', mode: 'always' },
  { abbr: 'p.', mode: 'digit' },
  { abbr: 'pp.', mode: 'digit' },
  // Legal and planning citations
  { abbr: 'c.', mode: 'citation' },
  { abbr: 'sched.', mode: 'digit' },
  { abbr: 'para.', mode: 'digit' },
  { abbr: 'paras.', mode: 'digit' },
  { abbr: 'subs.', mode: 'digit' },
  { abbr: 'sec.', mode: 'digit' },
  { abbr: 'cl.', mode: 'digit' },
  { abbr: 'reg.', mode: 'digit' },
  { abbr: 'v.', mode: 'capital' },
  { abbr: 'et al.', mode: 'lowerOrDigit' },
  { abbr: 'et seq.', mode: 'lowerOrDigit' },
  // Academic citations
  { abbr: 'vol.', mode: 'digit' },
  { abbr: 'vols.', mode: 'digit' },
  { abbr: 'ch.', mode: 'digit' },
  { abbr: 'chs.', mode: 'digit' },
  { abbr: 'figs.', mode: 'always' },
  { abbr: 'cf.', mode: 'always' },
  { abbr: 'viz.', mode: 'always' },
  { abbr: 'esp.', mode: 'always' },
  { abbr: 'ibid.', mode: 'lowerOrDigit' },
  { abbr: 'n.d.', mode: 'lowerOrDigit' },
  // Organisations and places
  { abbr: 'ont.', mode: 'lowerOrDigit' },
  { abbr: 'co.', mode: 'lowerOrDigit' },
  { abbr: 'corp.', mode: 'lowerOrDigit' },
  { abbr: 'dept.', mode: 'lowerOrDigit' },
  { abbr: 'govt.', mode: 'lowerOrDigit' },
  { abbr: 'blvd.', mode: 'street' },
  { abbr: 'hwy.', mode: 'street' },
  { abbr: 'pkwy.', mode: 'street' },
  { abbr: 'cres.', mode: 'street' },
]);

const DIRECTION = /^(?:[NSEW]\.|(?:North|South|East|West)\b)/;
const LETTER = /[\p{L}\p{N}]/u;

function shouldMerge(mode, nextText) {
  const c = nextText[0];
  if (!c) return false;
  switch (mode) {
    case 'always':
      return true;
    case 'digit':
      return /[\d(]/.test(c);
    case 'lowerOrDigit':
      return /[\p{Ll}\d]/u.test(c);
    case 'citation':
      return /^(?:\d|[A-Z][.-]\d)/.test(nextText);
    case 'capital':
      return /\p{Lu}/u.test(c);
    case 'street':
      return /[\p{Ll}\d]/u.test(c) || DIRECTION.test(nextText);
    default:
      return false;
  }
}

function endsWithAbbreviation(segment, abbreviations) {
  const lower = segment.trimEnd().toLowerCase();
  for (const a of abbreviations) {
    if (!lower.endsWith(a.abbr)) continue;
    const before = lower[lower.length - a.abbr.length - 1];
    if (before === undefined || !LETTER.test(before)) return a;
  }
  return null;
}

/**
 * A question mark, exclamation mark or full stop glued to what follows (a web address such as "page?x=1")
 * is not a sentence end: a real one is followed by a space. A speech tag after a quote ("Stop!" she said.) is
 * deliberately still split: merging it would move every saved reading place in a novel.
 */
function continuesSentence(segment, next) {
  if (!next) return false;
  return /[.?!]$/.test(segment) && /^[A-Za-z0-9=&%#_~/-]/.test(next);
}

const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const wordSegmenter = new Intl.Segmenter('en', { granularity: 'word' });

/**
 * @param {string} text
 * @returns {{start: number, end: number}[]} offsets into `text`, whitespace trimmed
 */
export function splitSentences(text, abbreviations = ABBREVIATIONS) {
  const raw = [];
  for (const s of segmenter.segment(text)) raw.push({ start: s.index, end: s.index + s.segment.length });

  const merged = [];
  for (let i = 0; i < raw.length; i++) {
    let cur = raw[i];
    while (i + 1 < raw.length) {
      const next = text.slice(raw[i + 1].start, raw[i + 1].end).trimStart();
      if (continuesSentence(text.slice(cur.start, cur.end), next)) {
        cur = { start: cur.start, end: raw[i + 1].end };
        i++;
        continue;
      }
      // "O. Reg." is split by the segmenter between its two halves, so join them first.
      const abbr = /(^|[^\p{L}\p{N}])o\.$/iu.test(text.slice(cur.start, cur.end).trimEnd()) && /^reg\./i.test(next)
        ? { mode: 'always' }
        : endsWithAbbreviation(text.slice(cur.start, cur.end), abbreviations);
      if (!abbr || !shouldMerge(abbr.mode, next)) break;
      cur = { start: cur.start, end: raw[i + 1].end };
      i++;
    }
    merged.push(cur);
  }

  const out = [];
  for (const { start, end } of merged) {
    const piece = text.slice(start, end);
    const lead = piece.length - piece.trimStart().length;
    const trimmed = piece.trim();
    if (trimmed) out.push({ start: start + lead, end: start + lead + trimmed.length });
  }
  return out;
}

/** Word range (offsets into `text`) containing `index`, or null. */
export function wordAt(text, index) {
  for (const w of wordSegmenter.segment(text)) {
    const end = w.index + w.segment.length;
    if (index >= w.index && index < end) return w.isWordLike ? { start: w.index, end } : null;
  }
  return null;
}
