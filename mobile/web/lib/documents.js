// SPDX-License-Identifier: GPL-3.0-or-later
// Opens a document on the phone. PDFs are read by PDF.js inside a Web Worker (pdf-worker.js, built
// from mobile/web/pdf-worker-entry.js) so a long report never freezes the screen; other formats
// are read on the main thread. Nothing is sent anywhere: the file's bytes stay on the phone.
import { openDocument, DocumentError, typeLabel } from '../../../src/documents/index.js';
import { DOC_LIMITS } from '../../../src/documents/limits.js';

export { DocumentError, typeLabel };

let seq = 0;

/** A worker that says nothing for this long (no page finished, no answer) is stuck or dead. A page takes seconds, never this long. */
export const PDF_SILENCE_MS = 60_000;

/**
 * Runs the PDF worker once and returns the raw layout. `make` is injectable for tests.
 * The worker is always ended: when it answers, when it crashes (error or an unreadable message), when it goes
 * quiet for `silenceMs`, when the whole job passes `timeoutMs`, or when `signal` aborts (a newer open took over).
 * Every one of those rejects with a DocumentError, so the caller shows a plain sentence, and the next open
 * simply starts a fresh worker: there is nothing left behind to restart.
 */
export function runPdfWorker(bytes, onProgress, make = () => new Worker('pdf-worker.js', { type: 'module' }), timeoutMs = DOC_LIMITS.PDF_TIMEOUT_MS, { silenceMs = PDF_SILENCE_MS, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DocumentError('unreadable', 'aborted'));
      return;
    }
    let worker;
    try {
      worker = make();
    } catch (e) {
      reject(new DocumentError('unreadable', e?.message));
      return;
    }
    const id = ++seq;
    let over = false;
    let quiet = 0;
    const done = (fn, v) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(quiet);
      signal?.removeEventListener?.('abort', onAbort);
      try { worker.terminate(); } catch { /* already gone */ }
      fn(v);
    };
    // A file that keeps the worker busy past the limit is abandoned: the worker is killed, the phone stays usable.
    const timer = setTimeout(() => done(reject, new DocumentError('unreadable', 'timeout')), timeoutMs);
    // A worker that has stopped talking is abandoned much sooner than the overall limit.
    const hear = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => done(reject, new DocumentError('unreadable', 'silent')), silenceMs);
    };
    const onAbort = () => done(reject, new DocumentError('unreadable', 'aborted'));
    signal?.addEventListener?.('abort', onAbort);
    hear();
    worker.onmessage = (e) => {
      const m = e?.data;
      if (!m || m.id !== id) return;
      hear();
      if (m.progress) onProgress?.(m.progress.page, m.progress.total);
      else if (m.error) done(reject, new DocumentError(m.error === 'password' ? 'password' : 'unreadable', m.detail));
      else if (m.done) done(resolve, m.result);
    };
    worker.onerror = (e) => done(reject, new DocumentError('unreadable', e?.message));
    worker.onmessageerror = () => done(reject, new DocumentError('unreadable', 'message'));
    // A copy is transferred so the caller's bytes stay usable.
    try {
      const copy = bytes.slice();
      worker.postMessage({ id, buf: copy.buffer }, [copy.buffer]);
    } catch (e) {
      done(reject, new DocumentError('unreadable', e?.message));
    }
  });
}

/**
 * @param {Uint8Array} bytes
 * @param {{name?: string, mime?: string, onProgress?: (page: number, total: number) => void}} [o]
 */
export function openFileBytes(bytes, o = {}) {
  return openDocument(bytes, { ...o, readPdf: (b, p) => runPdfWorker(b, p, undefined, undefined, { signal: o.signal }) });
}
