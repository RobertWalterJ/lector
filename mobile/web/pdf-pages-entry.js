// SPDX-License-Identifier: GPL-3.0-or-later
// Built to mobile/www/pdf-pages.js and loaded only when Pages view opens, so the main bundle never
// carries PDF.js. Draws one page at a time onto a canvas on the main thread; PDF.js does its
// parsing and decoding in its own worker (pdfjs-worker.js, copied from pdfjs-dist at build time),
// so scrolling stays smooth. Fonts and image decoders are packaged under pdfjs/, never fetched.
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';

GlobalWorkerOptions.workerSrc = new URL('pdfjs-worker.js', import.meta.url).href;
const base = new URL('pdfjs/', import.meta.url).href;

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<{numPages: number, size: (n: number) => Promise<{w: number, h: number}>,
 *   render: (n: number, canvas: HTMLCanvasElement, cssWidth: number, dpr: number) => {promise: Promise<void>, cancel: () => void},
 *   destroy: () => Promise<void>}>}
 */
export async function loadPdf(bytes) {
  // PDF.js takes ownership of the buffer it is given, so it gets a copy.
  const task = getDocument({ data: bytes.slice(), isEvalSupported: false, enableXfa: false, maxImageSize: 16_777_216, verbosity: 0, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/` });
  const doc = await task.promise;
  if (!(doc.numPages >= 1) || doc.numPages > 5000) { await task.destroy(); throw new Error('pdf-too-big'); }
  return {
    numPages: doc.numPages,
    async size(n) {
      const v = (await doc.getPage(n)).getViewport({ scale: 1 });
      return { w: v.width, h: v.height };
    },
    render(n, canvas, cssWidth, dpr) {
      let job = null;
      let cancelled = false;
      const promise = (async () => {
        const page = await doc.getPage(n);
        if (cancelled) return;
        const one = page.getViewport({ scale: 1 });
        // Keep one canvas under about 9 megapixels, which a phone can hold several of at once.
        let scale = (cssWidth * dpr) / one.width;
        const px = one.width * one.height * scale * scale;
        if (px > 9e6) scale *= Math.sqrt(9e6 / px);
        const viewport = page.getViewport({ scale });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        job = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' });
        await job.promise;
      })();
      return { promise, cancel: () => { cancelled = true; try { job?.cancel(); } catch { /* done already */ } } };
    },
    destroy: () => task.destroy(),
  };
}
