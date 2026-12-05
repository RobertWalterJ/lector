// SPDX-License-Identifier: GPL-3.0-or-later
// Word (.docx): word/document.xml read with DOMParser. One block per paragraph; Heading1..6 and
// Title become headings, numbered paragraphs list items, table rows one line with cells joined
// by commas. Nothing is executed and no linked or embedded part is loaded.
import { cleanText } from '../extractor/blocks.js';
import { DocumentError } from './errors.js';
import { all, first, kids, parseXml, utf8 } from './zip.js';
import { tableLines } from './tables.js';

function paragraphText(p) {
  let out = '';
  const walk = (el) => {
    for (const c of el.children) {
      switch (c.localName) {
        case 't': out += c.textContent; break;
        case 'tab': case 'br': case 'cr': case 'noBreakHyphen': out += c.localName === 'noBreakHyphen' ? '-' : ' '; break;
        case 'instrText': case 'delText': case 'pPr': case 'rPr': break;
        default: walk(c); // runs, hyperlinks, smart tags, inserted text
      }
    }
  };
  walk(p);
  return cleanText(out);
}

function headingLevel(p) {
  const pPr = first(p, 'pPr');
  const ps = pPr && first(pPr, 'pStyle');
  const style = ps && [...ps.attributes].find((a) => a.localName === 'val')?.value;
  if (!style) return 0;
  if (/^title$/i.test(style)) return 1;
  const m = /^heading\s*([1-6])$/i.exec(style);
  return m ? Number(m[1]) : 0;
}
const isListItem = (p) => {
  const pPr = first(p, 'pPr');
  return Boolean(pPr && first(pPr, 'numPr'));
};

/** @param {Record<string, Uint8Array>} files from unzipText */
export function readDocx(files) {
  const raw = files['word/document.xml'];
  if (!raw) throw new DocumentError('unreadable', 'no document.xml');
  const body = all(parseXml(utf8(raw)).documentElement, 'body')[0];
  if (!body) throw new DocumentError('unreadable', 'no body');
  const blocks = [];
  const add = (type, text, level) => {
    if (text) blocks.push(level ? { id: blocks.length, type, text, level } : { id: blocks.length, type, text });
  };
  const para = (p) => {
    const text = paragraphText(p);
    const level = headingLevel(p);
    if (level) add('heading', text, level);
    else add(isListItem(p) ? 'listItem' : 'paragraph', text);
  };
  const walk = (el) => {
    for (const c of el.children) {
      if (c.localName === 'p') para(c);
      else if (c.localName === 'tbl') {
        const rows = kids(c, 'tr').map((tr) => kids(tr, 'tc').map((tc) => cleanText(kids(tc, 'p').map(paragraphText).join(' '))));
        for (const line of tableLines(rows)) add('tableRow', line);
      } else if (c.localName === 'sdt' || c.localName === 'sdtContent') walk(c);
    }
  };
  walk(body);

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
  return { title, author, blocks };
}
