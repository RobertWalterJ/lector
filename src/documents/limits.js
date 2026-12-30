// SPDX-License-Identifier: GPL-3.0-or-later
// Every size, count and depth limit for opening a document, in one place. SECURITY.md has the
// same table in words. Each value is enforced in code and tested in test/hostile.test.js.
// Text and block limits that also apply to web pages (MAX_TEXT_CHARS and the rest) stay in
// src/constants.js (LIMITS); this file holds what is specific to files.

export const DOC_LIMITS = Object.freeze({
  /** A file handed to Lector: refused above this, before anything reads it. */
  MAX_FILE_BYTES: 60 * 1024 * 1024,
  /** A book (EPUB, MOBI, FB2, CBZ). Comics and illustrated books are large. */
  MAX_BOOK_BYTES: 120 * 1024 * 1024,

  /** Entries in a zip (EPUB, DOCX, CBZ, FBZ). A real book has a few thousand at most. */
  ZIP_MAX_ENTRIES: 20_000,
  /** One expanded text part (a chapter, the document body). */
  ZIP_MAX_PART_BYTES: 40 * 1024 * 1024,
  /** All the text parts of one file, expanded. */
  ZIP_MAX_TOTAL_BYTES: 200 * 1024 * 1024,
  /** Declared size of every entry added up, pictures included. Nothing is expanded for the count. */
  ZIP_MAX_DECLARED_BYTES: 2 * 1024 * 1024 * 1024,
  /** An entry that expands more than this many times over (and is over ZIP_RATIO_FLOOR) is a bomb. */
  ZIP_MAX_RATIO: 1000,
  ZIP_RATIO_FLOOR: 1024 * 1024,
  /** A path inside a zip longer than this is refused. */
  ZIP_MAX_NAME: 512,

  /** Element nesting in an XML part. Real books stay under 50. */
  HTML_MAX_DEPTH: 3000,
  XML_MAX_DEPTH: 256,
  /** An XML part longer than this is not parsed (the text parts are already capped at ZIP_MAX_PART_BYTES). */
  XML_MAX_CHARS: 40 * 1024 * 1024,

  /** Pages in a PDF. Past this, the file is refused rather than read for minutes. */
  PDF_MAX_PAGES: 5_000,
  /** A page edge, in PDF points (72 per inch). 14,400 is 200 inches, the PDF specification's own limit. */
  PDF_MAX_PAGE_POINTS: 14_400,
  /** Text read from a PDF: stop collecting once this many characters are in hand (twice the text cap). */
  PDF_MAX_CHARS: 4_000_000,
  /** Reading a PDF in the worker: after this long the worker is stopped. */
  PDF_TIMEOUT_MS: 10 * 60 * 1000,

  /** Characters in one line of plain text before it is cut into several paragraphs. */
  TEXT_LINE_CHARS: 20_000,
  /** The longest run of letters with no space that is kept whole; longer runs are broken up. */
  WORD_CHARS: 200,

  /** A web page: HTML characters, PDF bytes, redirects, address length. */
  ARTICLE_MAX_HTML_CHARS: 8_000_000,
  ARTICLE_MAX_PDF_BYTES: 60 * 1024 * 1024,
  ARTICLE_MAX_REDIRECTS: 5,
  ARTICLE_MAX_URL_CHARS: 2048,
});

/**
 * Throws if the text is long enough to be suspicious or nests deeper than allowed. A single pass over
 * the characters; it counts element starts and ends, and does not need the text to be well formed.
 * Used before an XML or XHTML part goes to DOMParser, because a parser can be made to recurse.
 * @param {string} text
 * @param {number} [maxDepth]
 * @returns {number} the deepest nesting seen
 */
const HTML_VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'li', 'p', 'td', 'th', 'tr', 'dt', 'dd', 'option']);

// html: true ignores void and implied-end elements (HTML does not close them), for the lenient parser.
export function markupDepth(text, maxDepth = DOC_LIMITS.XML_MAX_DEPTH, html = false) {
  let depth = 0;
  let deepest = 0;
  const n = text.length;
  let i = text.indexOf('<');
  while (i !== -1 && i < n - 1) {
    const c = text.charCodeAt(i + 1);
    if (c === 33 /* ! */) {
      // <!-- ... --> and <![CDATA[ ... ]]> hide angle brackets; other declarations end at '>'.
      if (text.startsWith('<!--', i)) {
        const e = text.indexOf('-->', i + 4);
        i = e === -1 ? -1 : text.indexOf('<', e + 3);
        continue;
      }
      if (text.startsWith('<![CDATA[', i)) {
        const e = text.indexOf(']]>', i + 9);
        i = e === -1 ? -1 : text.indexOf('<', e + 3);
        continue;
      }
    } else if (c === 63 /* ? */) {
      const e = text.indexOf('?>', i + 2);
      i = e === -1 ? -1 : text.indexOf('<', e + 2);
      continue;
    } else if (c === 47 /* / */) {
      if (depth > 0) depth -= 1;
    } else if (c !== 33) {
      // A start tag. Find its end, ignoring '>' inside quoted attribute values.
      let j = i + 1;
      let q = 0;
      for (; j < n; j++) {
        const d = text.charCodeAt(j);
        if (q) {
          if (d === q) q = 0;
        } else if (d === 34 || d === 39) q = d;
        else if (d === 62) break;
      }
      let selfClosing = text.charCodeAt(j - 1) === 47;
      if (html && !selfClosing) {
        const m = /^[A-Za-z][A-Za-z0-9]*/.exec(text.slice(i + 1, i + 12));
        if (!m || HTML_VOID.has(m[0].toLowerCase())) selfClosing = true;
      }
      if (!selfClosing) {
        depth += 1;
        if (depth > deepest) deepest = depth;
        if (deepest > maxDepth) throw new RangeError('too-deep');
      }
      i = j >= n ? -1 : text.indexOf('<', j + 1);
      continue;
    }
    i = text.indexOf('<', i + 1);
  }
  return deepest;
}

/**
 * True when an XML or HTML part declares an entity that could expand into something large or reach
 * outside the file: an external entity (SYSTEM or PUBLIC), or an entity whose value refers to
 * another entity (the "billion laughs" shape). Plain character entities such as nbsp are fine.
 * @param {string} text
 */
export function hasDangerousEntities(text) {
  if (!/<!ENTITY/i.test(text)) return false;
  const start = /<!ENTITY/gi;
  let m;
  while ((m = start.exec(text))) {
    // Read one declaration by hand, at most ENTITY_SCAN_CHARS long: a regular expression over the whole part is
    // quadratic on "<!ENTITY" followed by megabytes of spaces. A declaration that does not close within the cap is refused.
    const head = text.slice(m.index + 8, m.index + 8 + ENTITY_SCAN_CHARS + 1);
    const gt = head.indexOf('>');
    if (gt === -1) {
      if (head.length > ENTITY_SCAN_CHARS) return true;
      continue;
    }
    const rest = entityValue(head.slice(0, gt));
    if (rest === null) continue;
    if (/^\s*(SYSTEM|PUBLIC)\b/i.test(rest)) return true;
    const value = /^\s*(["'])([\s\S]*?)\1/.exec(rest);
    if (value && /&#?[\w.-]+;|%[\w.-]+;/.test(value[2]) && !/^&#x?[0-9a-f]+;$/i.test(value[2].trim())) return true;
    if (value && value[2].length > 1000) return true;
    start.lastIndex = Math.max(start.lastIndex, m.index + 8 + gt + 1); // as a global match would: carry on after this declaration
  }
  // A parameter entity declaration ("<!ENTITY % x ...") is only ever used for tricks.
  return /<!ENTITY\s+%/i.test(text);
}

const ENTITY_SCAN_CHARS = 2000;
const isSpace = (c) => c !== undefined && /\s/.test(c);

/** What follows "<!ENTITY", up to its ">": the text after the name (and optional "%"), or null if the shape is not a declaration. Linear. */
function entityValue(body) {
  let i = 0;
  while (isSpace(body[i])) i++;
  if (i === 0) return null;
  let nameAt = i;
  if (body[i] === '%' && isSpace(body[i + 1])) {
    let k = i + 1;
    while (isSpace(body[k])) k++;
    if (k < body.length) nameAt = k; // "% name"; otherwise the "%" itself is the name
  }
  let j = nameAt;
  while (j < body.length && !isSpace(body[j])) j++;
  if (j === nameAt || j === body.length) return null; // no name, or nothing after it (the declaration needs a space after the name)
  while (isSpace(body[j])) j++;
  return body.slice(j);
}

/** Breaks any run of non-space characters longer than max with a space, so one huge "word" is many. */
export function breakLongWords(text, max = DOC_LIMITS.WORD_CHARS) {
  if (text.length <= max) return text;
  return text.replace(new RegExp(`[^\\s]{${max + 1},}`, 'gu'), (run) => run.replace(new RegExp(`(.{${max}})`, 'gus'), '$1 ').trimEnd());
}
