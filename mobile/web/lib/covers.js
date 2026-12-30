// SPDX-License-Identifier: GPL-3.0-or-later
// Small covers for the library: about 300 px JPEG data URLs, stored on the library item. Made on the
// phone from the book's own cover image, or from page 1 of a PDF. Nothing is fetched.
//
//   Books:  const book = await openBook(bytes, opts);  item.cover = await blobToCoverDataUrl(book.cover);
//   PDFs:   const { loadPdf } = await import('./pdf-pages.js');   // the Pages view's chunk
//           item.cover = await pdfCoverDataUrl(bytes, loadPdf);
// Both return '' when no cover can be made; a missing cover is never an error.

import { withTimeout } from './timeout.js';

export const COVER = Object.freeze({ MAX: 300, QUALITY: 0.8, MAX_DATA_URL: 120_000, PDF_LIMIT_MS: 20_000 });

/** Scales (w, h) down so the longer side is at most `max`; never scales up. */
export function fitSize(w, h, max = COVER.MAX) {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 };
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

const makeCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

/** Draws `source` (an ImageBitmap or canvas) on a white JPEG canvas no bigger than `max`. */
function toJpeg(source, sw, sh, { max, quality, canvas = makeCanvas }) {
  const { w, h } = fitSize(sw, sh, max);
  if (!w) return '';
  const c = canvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);
  const url = c.toDataURL('image/jpeg', quality);
  return url.length <= COVER.MAX_DATA_URL ? url : '';
}

/**
 * @param {Blob|null} blob the cover image of an EPUB, MOBI, FB2 or CBZ
 * @param {{max?: number, quality?: number, decode?: (b: Blob) => Promise<{width: number, height: number, close?: () => void}>, canvas?: Function}} [o]
 * @returns {Promise<string>} a data:image/jpeg URL, or ''
 */
export async function blobToCoverDataUrl(blob, { max = COVER.MAX, quality = COVER.QUALITY, decode = (b) => createImageBitmap(b), canvas } = {}) {
  if (!blob || !blob.size) return '';
  let bmp;
  try {
    bmp = await decode(blob);
    return toJpeg(bmp, bmp.width, bmp.height, { max, quality, canvas });
  } catch {
    return '';
  } finally {
    try { bmp?.close?.(); } catch { /* already closed */ }
  }
}

/**
 * First page of a PDF as a cover. `loadPdf` is the one exported by pdf-pages.js (the Pages view's
 * chunk), passed in so this file never loads PDF.js itself.
 * @param {Uint8Array} bytes
 * @param {(bytes: Uint8Array) => Promise<{render: Function, destroy: () => Promise<void>}>} loadPdf
 * @returns {Promise<string>}
 */
export async function pdfCoverDataUrl(bytes, loadPdf, { max = COVER.MAX, quality = COVER.QUALITY, canvas = makeCanvas } = {}) {
  let pdf;
  try {
    // A cover is a courtesy: a renderer that does not answer within the limit means no cover, never a stuck screen.
    pdf = await withTimeout(loadPdf(bytes), COVER.PDF_LIMIT_MS, 'The cover', (late) => late?.destroy?.().catch?.(() => {}));
    const c = canvas(1, 1);
    const job = pdf.render(1, c, max, 1); // width = max css px at 1x; PDF.js sets the canvas size
    try {
      await withTimeout(job.promise, COVER.PDF_LIMIT_MS, 'The cover');
    } catch (e) {
      try { job.cancel?.(); } catch { /* stuck already */ }
      throw e;
    }
    return toJpeg(c, c.width, c.height, { max, quality, canvas });
  } catch {
    return '';
  } finally {
    try { await withTimeout(Promise.resolve(pdf?.destroy()), 5000, 'The renderer'); } catch { /* nothing to free */ }
  }
}
