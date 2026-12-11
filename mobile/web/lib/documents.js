// SPDX-License-Identifier: GPL-3.0-or-later
// Opens a document on the phone. PDFs are read by PDF.js inside a Web Worker (pdf-worker.js, built
// from mobile/web/pdf-worker-entry.js) so a long report never freezes the screen; other formats
// are read on the main thread. Nothing is sent anywhere: the file's bytes stay on the phone.
import { openDocument, DocumentError, typeLabel } from '../../../src/documents/index.js';
import { DOC_LIMITS } from '../../../src/documents/limits.js';

export { DocumentError, typeLabel };

let seq = 0;

/** Runs the PDF worker once and returns the raw layout. `make` is injectable for tests. */
export function runPdfWorker(bytes, onProgress, make = () => new Worker('pdf-worker.js', { type: 'module' }), timeoutMs = DOC_LIMITS.PDF_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = make();
    } catch (e) {
      reject(new DocumentError('unreadable', e?.message));
      return;
    }
    const id = ++seq;
    // A file that keeps the worker busy past the limit is abandoned: the worker is killed, the phone stays usable.
    const timer = setTimeout(() => done(reject, new DocumentError('unreadable', 'timeout')), timeoutMs);
    const done = (fn, v) => {
      clearTimeout(timer);
      worker.terminate();
      fn(v);
    };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.progress) onProgress?.(m.progress.page, m.progress.total);
      else if (m.error) done(reject, new DocumentError(m.error === 'password' ? 'password' : 'unreadable', m.detail));
      else if (m.done) done(resolve, m.result);
    };
    worker.onerror = (e) => done(reject, new DocumentError('unreadable', e?.message));
    // A copy is transferred so the caller's bytes stay usable.
    const copy = bytes.slice();
    worker.postMessage({ id, buf: copy.buffer }, [copy.buffer]);
  });
}

/**
 * @param {Uint8Array} bytes
 * @param {{name?: string, mime?: string, onProgress?: (page: number, total: number) => void}} [o]
 */
export function openFileBytes(bytes, o = {}) {
  return openDocument(bytes, { ...o, readPdf: (b, p) => runPdfWorker(b, p) });
}
