// SPDX-License-Identifier: GPL-3.0-or-later
// Scanned pages: text recognition on the phone (ML Kit through the native Ocr plugin, Latin model
// bundled in the app). This file is the pure part: it turns what the plugin returns into Lector
// blocks, merges them into a document, and drives the page-by-page loop. The plugin, the camera and
// the PDF page renderer are passed in (see lib/ocr-native.js for the real ones), so all of it is
// tested without a phone.
//
// Blocks from a PDF page carry rects, like text pages do: {page, x, y, w, h, start, end} in PDF
// points with the origin top-left, one per line, where start and end are offsets into the block's
// text. The Pages view highlights from those, so a scanned page lights up just like a typed one.
import { cleanText } from '../../../src/extractor/blocks.js';
import { finishBlocks } from '../../../src/documents/index.js';

export const OCR = Object.freeze({
  DPI: 200, // pages are drawn at about 200 dpi: sharp enough to read, small enough for a phone
  MIN_CONFIDENCE: 0.35, // lines the recognizer is less sure of than this are left out and counted
  HEADING_RATIO: 1.3, // a short line this much taller than the page's usual line is a heading
  MAX_HEADING_WORDS: 9,
  JPEG_QUALITY: 0.92,
});

const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const boxOf = (b) => ({ left: num(b?.left), top: num(b?.top), right: num(b?.right), bottom: num(b?.bottom) });
const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Joins a line onto a paragraph. A word split by a hyphen at the line end is put back together. */
function joinLine(text, line) {
  if (!text) return { text: line, cut: 0, gap: 0 };
  if (/[\p{L}]-$/u.test(text) && /^\p{Ll}/u.test(line)) return { text: text.slice(0, -1) + line, cut: 1, gap: 0 };
  return { text: `${text} ${line}`, cut: 0, gap: 1 };
}

/**
 * ML Kit's result to Lector blocks for one page or photo.
 * @param {{blocks: {text: string, lines: {text: string, box: object, confidence?: number}[]}[]}} result
 * @param {{page?: number, scale?: number, rects?: boolean, minConfidence?: number}} [o]
 *   page: the PDF page number. scale: pixels per PDF point (pixels / scale = points); needed for rects.
 *   rects: false for a photo (no PDF page to highlight on).
 * @returns {{blocks: object[], skipped: number, pageNumber?: string}} skipped = lines left out as unsure
 */
export function ocrToBlocks(result, { page = 0, scale = 0, rects = true, minConfidence = OCR.MIN_CONFIDENCE } = {}) {
  const withRects = rects && page > 0 && scale > 0;
  const pageLines = (result?.blocks ?? []).flatMap((b) => b.lines ?? []);
  const usual = median(pageLines.map((l) => boxOf(l.box).bottom - boxOf(l.box).top).filter((h) => h > 0));
  const pageH = num(result?.height) || Math.max(0, ...pageLines.map((l) => boxOf(l.box).bottom));
  const blocks = [];
  let skipped = 0;
  let pageNumber;

  for (const b of result?.blocks ?? []) {
    let text = '';
    const lineRects = [];
    const heights = [];
    let top = Infinity;
    let bottom = 0;
    for (const l of b.lines ?? []) {
      const raw = cleanText(String(l.text ?? ''));
      if (!raw) continue;
      if (num(l.confidence, 1) < minConfidence) {
        skipped += 1;
        continue;
      }
      const j = joinLine(text, raw);
      const start = j.text.length - raw.length; // the new line is the tail of the joined text
      // The previous rect loses the hyphen it ended with.
      if (j.cut && lineRects.length) lineRects[lineRects.length - 1].end = Math.max(lineRects[lineRects.length - 1].start, lineRects[lineRects.length - 1].end - 1);
      text = j.text;
      const box = boxOf(l.box);
      heights.push(box.bottom - box.top);
      top = Math.min(top, box.top);
      bottom = Math.max(bottom, box.bottom);
      if (withRects) {
        lineRects.push({ page, x: round(box.left / scale), y: round(box.top / scale), w: round((box.right - box.left) / scale), h: round((box.bottom - box.top) / scale), start, end: j.text.length });
      }
    }
    text = cleanText(text);
    if (!text) continue;

    const lineCount = (b.lines ?? []).length;
    const words = text.split(/\s+/).length;
    const tall = usual > 0 && median(heights) >= usual * OCR.HEADING_RATIO;
    const isHeading = lineCount <= 2 && words <= OCR.MAX_HEADING_WORDS && tall && !/[.,;:]$/.test(text);
    const out = { id: blocks.length, type: isHeading ? 'heading' : 'paragraph', text, ...(isHeading ? { level: 2 } : {}), ...(page ? { page } : {}) };
    if (withRects && lineRects.length) out.rects = lineRects.map((r) => ({ ...r, end: Math.min(r.end, text.length) })).filter((r) => r.end > r.start);
    // A bare number alone near the top or bottom edge of the page is its page number: not read.
    if (/^\d{1,4}$/.test(text) && pageH && (bottom < pageH * 0.08 || top > pageH * 0.92)) {
      pageNumber = text;
      continue;
    }
    blocks.push(out);
  }
  return { blocks, skipped, ...(pageNumber ? { pageNumber } : {}) };
}

const round = (n) => Math.round(n * 100) / 100;

/** The page a block sits on: its own `page`, else its first rect's. */
const pageOf = (b) => b.page ?? b.rects?.[0]?.page ?? 0;

/**
 * Puts recognized pages into a document, in page order: a recognized page's blocks go after the last
 * existing block that is on an earlier page (or the same page). The document's own blocks are untouched.
 * @param {{blocks: object[], scanPages?: number[], ocrPages?: number[]}} doc a result of openDocument
 * @param {{page: number, blocks: object[]}[]} pages recognized pages (blocks already carry `page`)
 * @returns {{blocks: object[], scanPages: number[], ocrPages: number[], truncated: boolean}}
 */
export function mergeOcr(doc, pages) {
  const done = new Set(pages.filter((p) => p.blocks.length).map((p) => p.page));
  const out = [...doc.blocks];
  for (const p of [...pages].sort((a, b) => a.page - b.page)) {
    if (!p.blocks.length) continue;
    let at = out.length;
    // The first existing block that sits on a later page marks where this page goes.
    const later = out.findIndex((b) => pageOf(b) > p.page);
    if (later >= 0) at = later;
    out.splice(at, 0, ...p.blocks.map((b) => ({ ...b, page: p.page })));
  }
  const fin = finishBlocks(out);
  return {
    blocks: fin.blocks,
    scanPages: (doc.scanPages ?? []).filter((n) => !done.has(n)),
    ocrPages: [...new Set([...(doc.ocrPages ?? []), ...done])].sort((a, b) => a - b),
    truncated: fin.truncated,
  };
}

/** Pixels per PDF point for a given resolution. */
export const scaleForDpi = (dpi = OCR.DPI) => dpi / 72;

/**
 * Reads scanned PDF pages one at a time.
 * @param {object} p
 * @param {Uint8Array} p.bytes the PDF
 * @param {number[]} p.pages 1-based page numbers (a document's `scanPages`)
 * @param {(bytes: Uint8Array) => Promise<{size: Function, render: Function, destroy: Function}>} p.loadPdf from pdf-pages.js
 * @param {(o: {base64: string}) => Promise<object>} p.recognize the Ocr plugin's recognize
 * @param {(done: number, total: number, page: number) => void} [p.onProgress]
 * @param {{aborted: boolean}} [p.signal]
 * @param {(w: number, h: number) => HTMLCanvasElement} [p.canvas]
 * @returns {Promise<{pages: {page: number, blocks: object[], skipped: number}[], failed: number[], cancelled: boolean}>}
 */
export async function ocrPdfPages({ bytes, pages, loadPdf, recognize, onProgress, signal, dpi = OCR.DPI, canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }) }) {
  const pdf = await loadPdf(bytes);
  const out = [];
  const failed = [];
  let cancelled = false;
  try {
    for (let i = 0; i < pages.length; i++) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const n = pages[i];
      onProgress?.(i, pages.length, n);
      try {
        const size = await pdf.size(n);
        const c = canvas(1, 1);
        await pdf.render(n, c, size.w * scaleForDpi(dpi), 1).promise; // PDF.js may draw smaller to stay under its pixel cap
        const scale = c.width / size.w;
        const url = c.toDataURL('image/jpeg', OCR.JPEG_QUALITY);
        const result = await recognize({ base64: url.slice(url.indexOf(',') + 1) });
        const { blocks, skipped } = ocrToBlocks(result, { page: n, scale });
        out.push({ page: n, blocks, skipped });
        c.width = c.height = 1; // let the pixels go before the next page
      } catch {
        failed.push(n); // one page that cannot be read should not lose the rest
      }
    }
    onProgress?.(pages.length, pages.length, 0);
  } finally {
    try { await pdf.destroy(); } catch { /* nothing to free */ }
  }
  return { pages: out, failed, cancelled };
}

/**
 * "Scan a page": take a photo and read it. Pages from several photos join with joinScans.
 * @param {{camera: {takePhoto: Function}, recognize: Function, readFile?: (webPath: string) => Promise<string>}} deps
 *   `readFile` turns a webPath into base64, used only when the camera gave no file path.
 * @returns {Promise<{blocks: object[], skipped: number, width: number, height: number} | null>} null when the user cancels
 */
export async function scanPhoto({ camera, recognize, readFile }) {
  let photo;
  try {
    photo = await camera.takePhoto({ quality: 90, correctOrientation: true, saveToGallery: false });
  } catch (e) {
    if (/cancel/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
  const arg = photo.uri ? { path: photo.uri } : photo.webPath && readFile ? { base64: await readFile(photo.webPath) } : null;
  if (!arg) throw new Error('no-image');
  const result = await recognize(arg);
  const { blocks, skipped } = ocrToBlocks(result, { rects: false });
  return { blocks, skipped, width: num(result?.width), height: num(result?.height) };
}

/** Several scanned photos as one document's blocks, in order. Ids renumbered; limits applied. */
export function joinScans(scans) {
  return finishBlocks(scans.flatMap((s) => s.blocks));
}
