// SPDX-License-Identifier: GPL-3.0-or-later
// Reads the words in a comic (CBZ): each page is a picture, so each is recognized on the phone with the
// same Ocr plugin the scanned-PDF reader uses (lib/ocr.js turns the result into Lector blocks). The
// pages come from foliate's comic sections, passed in, so this file stays free of the book library
// and is tested with stand-ins. Nothing leaves the phone.
import { joinScans, ocrToBlocks } from './ocr.js';

/** Longest side sent to the recognizer: big enough to read small print, small enough for a phone. */
export const COMIC_MAX_SIDE = 2400;

/** Scales (w, h) so the longer side is at most `max`, never up. */
export function fitSide(w, h, max = COMIC_MAX_SIDE) {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 };
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * @param {{sections: {load: () => Promise<string>, unload?: () => void}[],
 *   recognize: (o: {base64: string}) => Promise<object>,
 *   toBase64: (src: string) => Promise<string>,
 *   onProgress?: (done: number, total: number) => void, signal?: {aborted: boolean}}} p
 *   toBase64 turns a page's picture address into a base64 JPEG (see `imageToBase64` in main.js).
 * @returns {Promise<{blocks: object[], truncated: boolean, failed: number[], cancelled: boolean}>}
 */
export async function ocrBookPages({ sections, recognize, toBase64, onProgress, signal }) {
  const scans = [];
  const failed = [];
  let cancelled = false;
  for (let i = 0; i < sections.length; i++) {
    if (signal?.aborted) { cancelled = true; break; }
    onProgress?.(i, sections.length);
    const s = sections[i];
    try {
      const src = await s.load();
      const result = await recognize({ base64: await toBase64(src) });
      const { blocks } = ocrToBlocks(result, { rects: false });
      if (blocks.length) scans.push({ blocks });
    } catch {
      failed.push(i + 1); // a page that cannot be read should not lose the rest
    } finally {
      try { s.unload?.(); } catch { /* nothing to free */ }
    }
  }
  onProgress?.(sections.length, sections.length);
  const fin = joinScans(scans);
  return { blocks: fin.blocks, truncated: fin.truncated, failed, cancelled };
}
