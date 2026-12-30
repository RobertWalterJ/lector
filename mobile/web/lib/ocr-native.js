// SPDX-License-Identifier: GPL-3.0-or-later
// The real Ocr plugin and camera, for lib/ocr.js. Native (Android) only. Import this only when
// the user taps "Read scanned pages" or "Scan a page", so the main bundle stays small:
//   const { readScannedPages, scanAPage } = await import('./lib/ocr-native.js');
import { registerPlugin } from '@capacitor/core';
import { Camera } from '@capacitor/camera';
import { ocrPdfPages, scanPhoto, mergeOcr } from './ocr.js';

const Ocr = registerPlugin('Ocr');
export const recognize = (o) => Ocr.recognize(o);

/**
 * @param {{bytes: Uint8Array, doc: object, loadPdf: Function, onProgress?: Function, signal?: object}} p
 *   doc is the opened document (with scanPages); loadPdf is exported by pdf-pages.js
 * @returns {Promise<{doc: object, failed: number[], cancelled: boolean}>} doc: blocks merged, scanPages reduced
 */
export async function readScannedPages({ bytes, doc, loadPdf, onProgress, signal }) {
  const r = await ocrPdfPages({ bytes, pages: doc.scanPages ?? [], loadPdf, recognize, onProgress, signal });
  return { doc: { ...doc, ...mergeOcr(doc, r.pages) }, failed: r.failed, cancelled: r.cancelled };
}

/** Opens the camera, then reads the photo. Resolves null if the user cancels. */
export function scanAPage() {
  return scanPhoto({
    camera: Camera,
    recognize,
    readFile: async (webPath) => {
      const blob = await (await fetch(webPath)).blob(); // a file on this phone, served to the app by Capacitor
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    },
  });
}
