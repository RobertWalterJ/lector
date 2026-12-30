// SPDX-License-Identifier: GPL-3.0-or-later
// Built to mobile/www/pdf-worker.js. PDF bytes in, layout out, off the main thread.
// PDF.js normally starts its own worker; we are already in one, so its worker code is bundled
// here and handed over as globalThis.pdfjsWorker, which makes PDF.js run in this thread.
// Pattern taken from an earlier PDF reading app by the same author. No CDN, no remote fonts or cMaps.
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import { getDocument, OPS } from 'pdfjs-dist';
import { readPdf } from '../../src/documents/pdf.js';
import { DocumentError } from '../../src/documents/errors.js';

globalThis.pdfjsWorker = pdfjsWorker;

self.onmessage = async (e) => {
  const { id, buf } = e.data;
  try {
    const result = await readPdf(new Uint8Array(buf), { getDocument, OPS }, (page, total) => self.postMessage({ id, progress: { page, total } }));
    self.postMessage({ id, done: true, result });
  } catch (err) {
    const code = err instanceof DocumentError ? err.code : 'unreadable';
    self.postMessage({ id, error: code === 'password' ? 'password' : code, detail: String(err?.detail ?? err?.message ?? '') });
  }
};
