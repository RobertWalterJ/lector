// SPDX-License-Identifier: GPL-3.0-or-later
// Academic mode: skips what a paper puts in the way of listening (in-text citations, bracketed
// reference numbers, bare links and DOIs, "(see Figure 3)") and leaves the words on the page alone.
// Built as pronunciation rules with an empty spoken form, so the engine's own span bookkeeping keeps
// highlighting aligned with the displayed text, and the spaces around a removal are tidied
// (src/pronunciation/dictionary.js) so nothing is left doubled.
//
// The abbreviation entries (et al., ibid., cf., ed., DOI ...) come from the academic-citations pack,
// which the UI loads as before; academicRules() only adds the removals on top of whatever layers
// are passed in `layers`.
import { compileRules } from '../../../src/pronunciation/dictionary.js';

const NAME = "\\p{Lu}[\\p{L}'’\\-]+";
const AUTHORS = `${NAME}(?:(?:,\\s*|\\s+)(?:(?:and|&)\\s+)?${NAME})*(?:,?\\s+et al\\.?)?`;
const YEAR = '(?:1[5-9]|20)\\d{2}[a-z]?';
const PAGES = '(?:,\\s*(?:pp?\\.\\s*)?\\d+(?:\\s*[-–]\\s*\\d+)?)?';
const CITE = `${AUTHORS},?\\s+(?:${YEAR}|n\\.d\\.|in press)${PAGES}`;
const LEAD = '(?:(?:[Ss]ee(?: also)?|[Ee]\\.g\\.,?|[Cc]f\\.|[Ii]\\.e\\.,?|[Ss]ee, for example,)\\s+)?';
const REF = '(?:Figures?|Figs?\\.|Tables?|Appendix|Appendices|Sections?|Equations?|Eqs?\\.|Panels?)\\s+[A-Z]?\\d+(?:\\.\\d+)?[a-z]?';
const MORE_REF = `(?:\\s*(?:,|;|and|&|-|–|to)\\s*(?:${REF}|[A-Z]?\\d+(?:\\.\\d+)?[a-z]?))*`;

/** Each removal: a regular expression and a name for the tests. All are case-sensitive and loose-edged. */
const REMOVALS = {
  citations: [
    // (Smith, 2020)  (Smith and Lee, 2020, p. 4)  (Smith et al., 2020; Other, 2019)  (see Smith, 2020)
    `\\(${LEAD}${CITE}(?:\\s*;\\s*${CITE})*\\)`,
    // Smith (2020) and Smith et al. (2020): the name stays, the year in brackets goes
    `\\(${YEAR}(?:\\s*,\\s*${YEAR})*\\)`,
  ],
  brackets: [
    // [12]  [3-5]  [1, 4]  [1,4-6]  [12][13]
    '\\[\\s*\\d+(?:\\s*[-–,]\\s*\\d+)*\\s*\\]',
  ],
  figures: [
    // (see Figure 3)  (Table 2)  (Figures 2 and 3)  (see Section 4.1)
    `\\(${LEAD}${REF}${MORE_REF}\\)`,
  ],
};

/** Links and DOIs are whole-word bounded, so they use the standard edge check. */
const BOUNDED = {
  urls: [
    'https?://[^\\s)\\]>]*[^\\s)\\]>,;.!?:]',
    'www\\.[^\\s)\\]>]*[^\\s)\\]>,;.!?:]',
  ],
  dois: ['(?:doi:?\\s*)?10\\.\\d{4,9}/[^\\s)\\]>,;]*[^\\s)\\]>,;.]'],
};

/**
 * The academic removals as pronunciation entries (spoken form is empty), for use as one more
 * layer in compileRules after the packs.
 * @param {{citations?: boolean, brackets?: boolean, figures?: boolean, urls?: boolean, dois?: boolean}} [options]
 */
export function academicEntries(options = {}) {
  const on = (k) => options[k] !== false;
  const entries = [];
  for (const [k, list] of Object.entries(REMOVALS)) if (on(k)) for (const pattern of list) entries.push({ pattern, to: '', caseSensitive: true, loose: true });
  for (const [k, list] of Object.entries(BOUNDED)) if (on(k)) for (const pattern of list) entries.push({ pattern, to: '', ...(k === 'dois' ? {} : { caseSensitive: true }) });
  return entries;
}

/**
 * Compiled rules, same shape as compileRules(). `layers` are the entry arrays already in use (general
 * pack, chosen packs, the user's own entries), lowest priority first; the academic removals are added
 * as the top layer. Patterns are tried before plain words, and the earliest match in the text wins.
 * @param {{layers?: object[][], citations?: boolean, brackets?: boolean, figures?: boolean, urls?: boolean, dois?: boolean}} [options]
 */
export function academicRules(options = {}) {
  const { layers = [], ...flags } = options;
  return compileRules([...layers, academicEntries(flags)]);
}
