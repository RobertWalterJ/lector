// SPDX-License-Identifier: GPL-3.0-or-later
// Word (.docx): read with mammoth.js (BSD-2-Clause), which turns the file into clean HTML (headings,
// lists, tables, footnotes). That HTML goes straight through DOMParser and is walked here into the
// same blocks as before: headings with level, list items, one line per table row. Footnotes are not
// read in the middle of a sentence; they are set aside (counted, like PDF footnotes). Mammoth loads
// only on demand, runs on the phone, and never fetches linked or embedded parts: images are dropped.
import { cleanText } from '../extractor/blocks.js';
import { DocumentError } from './errors.js';
import { all, assertSafeMarkup, first, parseXml, utf8 } from './zip.js';
import { tableLines } from './tables.js';

const STYLE_MAP = ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"];

const isFootnoteItem = (el) => el.localName === 'li' && /^(footnote|endnote)-\d+$/.test(el.getAttribute('id') ?? '');

/**
 * Walks mammoth's HTML. Exported for tests.
 * @param {string} html
 * @returns {{blocks: object[], footnotes: number}}
 */
export function htmlToBlocks(html) {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
  const body = doc.body;
  // Footnote and endnote bodies: mammoth puts them in one trailing list. Take them out first.
  let footnotes = 0;
  for (const li of [...body.querySelectorAll('li')].filter(isFootnoteItem)) {
    footnotes += 1;
    const list = li.parentElement;
    li.remove();
    if (list && !list.children.length) list.remove();
  }
  for (const br of body.querySelectorAll('br')) br.replaceWith(' ');
  // The in-text markers ("[1]") would be read as part of the sentence.
  for (const a of body.querySelectorAll('a[id^="footnote-ref-"], a[id^="endnote-ref-"]')) (a.closest('sup') ?? a).remove();

  const blocks = [];
  const add = (type, text, level) => {
    const t = cleanText(text);
    if (t) blocks.push(level ? { id: blocks.length, type, text: t, level } : { id: blocks.length, type, text: t });
  };
  const cellText = (c) => cleanText(c.textContent ?? '');
  const walk = (el, inList) => {
    for (const c of el.children) {
      const tag = c.localName;
      if (/^h[1-6]$/.test(tag)) add('heading', c.textContent ?? '', Number(tag[1]));
      else if (tag === 'p') add(inList ? 'listItem' : 'paragraph', c.textContent ?? '');
      else if (tag === 'ul' || tag === 'ol') walk(c, true);
      else if (tag === 'li') {
        // A list item's own text first, then any nested list.
        const own = [...c.childNodes].filter((n) => !(n.nodeType === 1 && /^(ul|ol)$/.test(n.localName))).map((n) => n.textContent ?? '').join(' ');
        add('listItem', own);
        for (const sub of c.children) if (/^(ul|ol)$/.test(sub.localName)) walk(sub, true);
      } else if (tag === 'table') {
        const rows = [...c.querySelectorAll('tr')].map((tr) => [...tr.children].filter((x) => /^t[dh]$/.test(x.localName)).map(cellText));
        for (const line of tableLines(rows)) add('tableRow', line);
      } else if (tag === 'blockquote') add('quote', c.textContent ?? '');
      else if (tag === 'img' || tag === 'script' || tag === 'style') continue;
      else walk(c, inList);
    }
  };
  walk(body, false);
  return { blocks, footnotes };
}

/**
 * @param {Record<string, Uint8Array>} files text parts from unzipText
 * @param {Uint8Array} bytes the whole file (mammoth reads it itself)
 */
export async function readDocx(files, bytes) {
  if (!files['word/document.xml']) throw new DocumentError('unreadable', 'no document.xml');
  // Mammoth reads more parts than the body (styles, numbering, notes). None may carry entity tricks or absurd nesting.
  for (const [name, part] of Object.entries(files)) if (/\.(xml|rels)$/i.test(name)) assertSafeMarkup(utf8(part));
  try {
    const body = all(parseXml(utf8(files['word/document.xml'])).documentElement, 'body')[0];
    if (!body) throw new DocumentError('unreadable', 'no body');
  } catch (e) {
    throw e instanceof DocumentError ? e : new DocumentError('unreadable', e?.message);
  }
  let html;
  try {
    const mammoth = (await import('mammoth')).default ?? (await import('mammoth'));
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    // `buffer` is what Node reads, `arrayBuffer` what the browser build reads.
    const res = await mammoth.convertToHtml({ arrayBuffer: ab, buffer: ab }, { styleMap: STYLE_MAP, convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: '' })) });
    html = res.value;
  } catch (e) {
    throw new DocumentError('unreadable', e?.message);
  }
  const { blocks, footnotes } = htmlToBlocks(html);

  let title = '';
  let author = '';
  try {
    const core = files['docProps/core.xml'] && parseXml(utf8(files['docProps/core.xml'])).documentElement;
    if (core) {
      title = cleanText(all(core, 'title')[0]?.textContent ?? '');
      author = cleanText(all(core, 'creator')[0]?.textContent ?? '');
    }
  } catch {
    /* metadata is optional */
  }
  const out = { title, author, blocks };
  if (footnotes) out.setAside = { references: 0, footnotes, tables: 0, figures: 0, captions: 0, other: 0, unreadable: 0 };
  return out;
}
