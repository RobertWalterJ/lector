// SPDX-License-Identifier: GPL-3.0-or-later
// Reads a PDF with PDF.js and returns the raw layout. PDF.js itself is passed in, so this file
// runs in the Web Worker (built bundle) and in Node tests (legacy build) alike, and the main
// bundle never carries PDF.js.
import { extractPages, readMeta, readOutline } from './pdf-extract.js';
import { layout } from './pdf-layout.js';
import { DocumentError } from './errors.js';

/**
 * @param {Uint8Array} bytes
 * @param {{getDocument: Function, OPS: object}} pdfjs
 * @param {(page: number, total: number) => void} [onProgress]
 */
export async function readPdf(bytes, { getDocument, OPS }, onProgress) {
  let task;
  try {
    task = getDocument({ data: bytes, isEvalSupported: false, verbosity: 0 });
    const doc = await task.promise;
    const meta = await readMeta(doc);
    const pages = await extractPages(doc, { OPS, onPage: (p, n) => onProgress?.(p, n) });
    const out = layout(pages);
    const outline = await readOutline(doc);
    return { meta, ...out, ...(outline.length ? { outline } : {}) };
  } catch (err) {
    if (/password/i.test(`${err?.name ?? ''} ${err?.message ?? ''}`)) throw new DocumentError('password');
    if (err instanceof DocumentError) throw err;
    // Rights-managed PDFs (Adobe ADEPT and similar) use a security handler PDF.js cannot open.
    if (/encrypt|security handler|EBX|ADEPT/i.test(`${err?.name ?? ''} ${err?.message ?? ''}`)) throw new DocumentError('drm');
    throw new DocumentError('unreadable', err?.message);
  } finally {
    try {
      await task?.destroy();
    } catch {
      /* already gone */
    }
  }
}
