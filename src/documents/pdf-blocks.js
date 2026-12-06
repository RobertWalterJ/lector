// SPDX-License-Identifier: GPL-3.0-or-later
// Maps the PDF layout (pdf-layout.js) to Lector blocks. What is read: headings, body paragraphs
// and the abstract. Everything else is set aside: counted so the reader can say so, never read.
import { cleanText } from '../extractor/blocks.js';
import { DocumentError } from './errors.js';
import { tableLinesWithRows } from './tables.js';

// Tables are read (row by row). Set to false to set them aside instead; a setting can use this later.
export const READ_TABLES = true;

const SET_ASIDE_KEY = {
  reference: 'references',
  footnote: 'footnotes',
  table: 'tables',
  figure: 'figures',
  caption: 'captions',
  contents: 'other',
  numbers: 'other',
  other: 'other',
  unreadable: 'unreadable',
  formula: 'other',
};

/**
 * cleanText on a block's text, with each line rect's start/end moved to the cleaned text. The
 * offset of a cut is the cleaned length of everything before it (a sentinel keeps trailing spaces).
 */
export function cleanWithRects(raw, rects) {
  const text = cleanText(raw);
  if (!rects?.length) return { text };
  if (text === raw) return { text, rects: rects.map((r) => ({ ...r })) };
  const at = (k) => Math.min(text.length, Math.max(0, cleanText(`${raw.slice(0, k)}x`).length - 1));
  let prev = 0;
  const out = [];
  for (const r of rects) {
    const start = Math.max(prev, at(r.start));
    const end = Math.max(start, at(r.end));
    if (end > start) out.push({ ...r, start, end });
    prev = start;
  }
  return { text, rects: out };
}

/**
 * @param {{meta?: object, blocks: object[], stats: {pages: number, scanPages: number[]}}} out  readPdf() result
 * @param {{fileName?: string}} [o]
 */
export function pdfToBlocks(out, { fileName = '' } = {}) {
  const setAside = { references: 0, footnotes: 0, tables: 0, figures: 0, captions: 0, other: 0, unreadable: out.stats?.unreadable ?? 0 };
  const blocks = [];
  let firstHeading = '';
  const consumed = new Set(); // table captions read as the table's introduction
  const isTableCaption = (b, page) => b?.kind === 'caption' && b.page === page && /^table\b/i.test(b.text ?? '');
  out.blocks.forEach((b, k) => {
    if (consumed.has(b) || b.kind === 'scan') return;
    if (b.kind === 'heading' || b.kind === 'para' || b.kind === 'abstract') {
      const { text, rects } = cleanWithRects(b.text ?? '', b.rects);
      if (!text) return;
      const geo = rects?.length ? { rects } : {};
      if (b.kind === 'heading') {
        firstHeading ||= text;
        blocks.push({ id: blocks.length, type: 'heading', text, level: Math.min(6, Math.max(1, b.level || 2)), ...(b.page ? { page: b.page } : {}), ...geo });
      } else {
        blocks.push({ id: blocks.length, type: 'paragraph', text, ...(b.page ? { page: b.page } : {}), ...geo });
      }
    } else if (b.kind === 'table' && READ_TABLES) {
      const rows = String(b.text ?? '').split('\n').map((r) => r.split(' | '));
      const lines = tableLinesWithRows(rows);
      if (!lines.length) return;
      // A "Table 3. ..." caption directly above (already counted, so it is taken back) or below.
      const above = out.blocks[k - 1];
      const below = out.blocks[k + 1];
      let intro = '';
      if (isTableCaption(above, b.page) && !consumed.has(above)) {
        intro = cleanText(above.text);
        consumed.add(above);
        setAside.captions = Math.max(0, setAside.captions - 1);
      } else if (isTableCaption(below, b.page)) {
        intro = cleanText(below.text);
        consumed.add(below);
      }
      blocks.push({ id: blocks.length, type: 'paragraph', text: intro || `Table, ${lines.length} ${lines.length === 1 ? 'row' : 'rows'}.`, ...(b.page ? { page: b.page } : {}) });
      for (const line of lines) {
        const rr = b.rowRects?.[line.row];
        blocks.push({ id: blocks.length, type: 'tableRow', text: line.text, ...(b.page ? { page: b.page } : {}), ...(rr ? { rects: [{ ...rr, start: 0, end: line.text.length }] } : {}) });
      }
    } else {
      setAside[SET_ASIDE_KEY[b.kind] ?? 'other']++;
    }
  });
  const pages = out.stats?.pages ?? 0;
  const scanPages = [...(out.stats?.scanPages ?? [])];
  if (!blocks.length && pages > 0 && scanPages.length >= pages) throw new DocumentError('scanned');
  const base = fileName.replace(/\.[^.]+$/, '');
  const title = cleanText(out.meta?.title || '') || firstHeading || cleanText(base) || 'PDF document';
  const author = cleanText(out.meta?.author || '');
  return {
    title, ...(author ? { author } : {}), blocks, setAside, scanPages, pages,
    ...(out.pageSizes ? { pageSizes: out.pageSizes } : {}),
    ...(out.outline?.length ? { outline: out.outline } : {}),
  };
}
