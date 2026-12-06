import { describe, it, expect } from 'vitest';
import { fitSize, blobToCoverDataUrl, pdfCoverDataUrl, COVER } from '../mobile/web/lib/covers.js';

const fakeCanvas = (log = []) => (w, h) => ({
  width: w,
  height: h,
  getContext: () => ({ fillRect() {}, drawImage: (...a) => log.push(a), set fillStyle(v) {} }),
  toDataURL: (type, q) => `data:${type};q=${q};${w}x${h}`,
});

describe('covers', () => {
  it('fits the longer side to 300 and never scales up', () => {
    expect(fitSize(600, 900)).toEqual({ w: 200, h: 300 });
    expect(fitSize(900, 600)).toEqual({ w: 300, h: 200 });
    expect(fitSize(100, 150)).toEqual({ w: 100, h: 150 });
    expect(fitSize(0, 10)).toEqual({ w: 0, h: 0 });
  });
  it('makes a JPEG data URL from an image blob', async () => {
    const url = await blobToCoverDataUrl(new Blob(['x']), { decode: async () => ({ width: 1200, height: 1800, close() {} }), canvas: fakeCanvas() });
    expect(url).toBe('data:image/jpeg;q=0.8;200x300');
  });
  it('returns an empty string for no cover, an undecodable image or an oversized result', async () => {
    expect(await blobToCoverDataUrl(null)).toBe('');
    expect(await blobToCoverDataUrl(new Blob([]))).toBe('');
    expect(await blobToCoverDataUrl(new Blob(['x']), { decode: async () => { throw new Error('bad'); } })).toBe('');
    const huge = () => ({ width: 10, height: 10, getContext: () => ({ fillRect() {}, drawImage() {} }), toDataURL: () => 'x'.repeat(COVER.MAX_DATA_URL + 1) });
    expect(await blobToCoverDataUrl(new Blob(['x']), { decode: async () => ({ width: 10, height: 10 }), canvas: huge })).toBe('');
  });
  it('renders page 1 of a PDF and frees it', async () => {
    let destroyed = false;
    let rendered;
    const loadPdf = async () => ({
      render: (n, c, w, dpr) => {
        rendered = [n, w, dpr];
        c.width = 300;
        c.height = 388;
        return { promise: Promise.resolve() };
      },
      destroy: async () => { destroyed = true; },
    });
    const url = await pdfCoverDataUrl(new Uint8Array(4), loadPdf, { canvas: fakeCanvas() });
    expect(rendered).toEqual([1, 300, 1]);
    expect(url).toBe('data:image/jpeg;q=0.8;232x300');
    expect(destroyed).toBe(true);
    expect(await pdfCoverDataUrl(new Uint8Array(4), async () => { throw new Error('password'); })).toBe('');
  });
});
