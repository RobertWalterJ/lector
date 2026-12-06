// SPDX-License-Identifier: GPL-3.0-or-later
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
