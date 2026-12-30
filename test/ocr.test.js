import { describe, it, expect } from 'vitest';
import { ocrToBlocks, mergeOcr, ocrPdfPages, scanPhoto, joinScans, scaleForDpi, OCR } from '../mobile/web/lib/ocr.js';

const line = (text, left, top, right, bottom, confidence = 0.95) => ({ text, box: { left, top, right, bottom }, confidence });
// A 1654 x 2339 px page (A4 at 200 dpi, scale 200/72).
const page = (blocks, extra = {}) => ({ width: 1654, height: 2339, text: '', blocks, ...extra });
const S = scaleForDpi(200);

describe('ocrToBlocks', () => {
  it('makes one paragraph per recognized block, with a rect per line in PDF points', () => {
    const r = page([
      { text: '', lines: [line('The river runs', 200, 600, 900, 650), line('north to the lake.', 200, 660, 880, 710)] },
      { text: '', lines: [line('Boats go out at dawn.', 200, 800, 950, 850)] },
    ]);
    const { blocks } = ocrToBlocks(r, { page: 3, scale: S });
    expect(blocks.map((b) => b.text)).toEqual(['The river runs north to the lake.', 'Boats go out at dawn.']);
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
    expect(blocks[0].page).toBe(3);
    const [a, b] = blocks[0].rects;
    expect(a).toMatchObject({ page: 3, start: 0, end: 14 });
    expect(b).toMatchObject({ page: 3, start: 15, end: 33 });
    expect(blocks[0].text.slice(b.start, b.end)).toBe('north to the lake.');
    expect(a.x).toBeCloseTo(200 / S, 1);
    expect(a.y).toBeCloseTo(600 / S, 1);
    expect(a.w).toBeCloseTo(700 / S, 1);
    expect(a.h).toBeCloseTo(50 / S, 1);
  });

  it('puts a word back together across a hyphen at the line end, keeping rect offsets right', () => {
    const r = page([{ text: '', lines: [line('The crews gather at the boat-', 200, 600, 900, 650), line('house before the start.', 200, 660, 880, 710)] }]);
    const b = ocrToBlocks(r, { page: 1, scale: S }).blocks[0];
    expect(b.text).toBe('The crews gather at the boathouse before the start.');
    const [one, two] = b.rects;
    expect(b.text.slice(one.start, one.end)).toBe('The crews gather at the boat');
    expect(b.text.slice(two.start, two.end)).toBe('house before the start.');
  });

  it('keeps a real hyphen when the next line starts with a capital', () => {
    const r = page([{ text: '', lines: [line('Mid-', 200, 600, 400, 650), line('Atlantic crossing', 200, 660, 600, 710)] }]);
    expect(ocrToBlocks(r, { rects: false }).blocks[0].text).toBe('Mid- Atlantic crossing');
  });

  it('calls a short, taller line without full stop a heading', () => {
    const body = (y) => line('Ordinary body text goes on and on here.', 200, y, 1200, y + 40);
    const r = page([
      { text: '', lines: [line('Chapter Two', 200, 300, 700, 380)] },
      { text: '', lines: [body(500), body(550), body(600)] },
    ]);
    const { blocks } = ocrToBlocks(r, { page: 1, scale: S });
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 2, text: 'Chapter Two' });
    expect(blocks[1].type).toBe('paragraph');
  });

  it('leaves out unsure lines and counts them, and drops a lone page number at the edge', () => {
    const r = page([
      { text: '', lines: [line('Clear words here.', 200, 600, 900, 650), line('~#x^', 200, 660, 300, 710, 0.1)] },
      { text: '', lines: [line('17', 800, 2250, 850, 2290)] },
      { text: '', lines: [line('17', 800, 1200, 850, 1240)] }, // a number in the middle of the page is text
    ]);
    const out = ocrToBlocks(r, { page: 1, scale: S });
    expect(out.skipped).toBe(1);
    expect(out.pageNumber).toBe('17');
    expect(out.blocks.map((b) => b.text)).toEqual(['Clear words here.', '17']);
    expect(out.blocks.map((b) => b.id)).toEqual([0, 1]);
  });

  it('gives plain blocks for a photo (no rects, no page)', () => {
    const r = page([{ text: '', lines: [line('Just a photo.', 100, 100, 600, 150)] }]);
    expect(ocrToBlocks(r, { rects: false }).blocks).toEqual([{ id: 0, type: 'paragraph', text: 'Just a photo.' }]);
  });

  it('copes with empty and malformed results', () => {
    expect(ocrToBlocks(null).blocks).toEqual([]);
    expect(ocrToBlocks({ blocks: [{ lines: [{ text: '   ' }, { text: 'ok', box: null }] }] }, { page: 1, scale: 2 }).blocks[0].text).toBe('ok');
  });
});

describe('mergeOcr', () => {
  const typed = (text, p) => ({ id: 0, type: 'paragraph', text, page: p });
  it('places recognized pages among the typed ones in page order and clears them from scanPages', () => {
    const doc = { blocks: [typed('Page one text.', 1), typed('Page four text.', 4)], scanPages: [2, 3, 5] };
    const m = mergeOcr(doc, [
      { page: 3, blocks: [{ id: 0, type: 'paragraph', text: 'Three.' }] },
      { page: 2, blocks: [{ id: 0, type: 'paragraph', text: 'Two.' }] },
      { page: 5, blocks: [] }, // nothing recognized: stays a scan page
    ]);
    expect(m.blocks.map((b) => b.text)).toEqual(['Page one text.', 'Two.', 'Three.', 'Page four text.']);
    expect(m.blocks.map((b) => b.id)).toEqual([0, 1, 2, 3]);
    expect(m.blocks.map((b) => b.page)).toEqual([1, 2, 3, 4]);
    expect(m.scanPages).toEqual([5]);
    expect(m.ocrPages).toEqual([2, 3]);
  });
  it('appends pages after the last typed page, and works on a document with no blocks of its own', () => {
    const m = mergeOcr({ blocks: [typed('One.', 1)], scanPages: [2] }, [{ page: 2, blocks: [{ id: 0, type: 'paragraph', text: 'Two.' }] }]);
    expect(m.blocks.map((b) => b.text)).toEqual(['One.', 'Two.']);
    expect(mergeOcr({ blocks: [] }, [{ page: 1, blocks: [{ id: 0, type: 'paragraph', text: 'Only.' }] }]).blocks).toHaveLength(1);
  });
});

describe('ocrPdfPages', () => {
  const fakePdf = (log, { failOn } = {}) => async () => ({
    size: async () => ({ w: 595, h: 842 }),
    render: (n, c, cssWidth, dpr) => {
      log.push(['render', n, Math.round(cssWidth), dpr]);
      c.width = Math.round(cssWidth); // as PDF.js would
      c.height = 100;
      return { promise: n === failOn ? Promise.reject(new Error('bad page')) : Promise.resolve() };
    },
    destroy: async () => log.push(['destroy']),
  });
  const canvas = () => ({ width: 1, height: 1, toDataURL: () => 'data:image/jpeg;base64,QUJD' });

  it('renders each scanned page at about 200 dpi, reads it, and maps boxes back to PDF points', async () => {
    const log = [];
    const calls = [];
    const progress = [];
    const recognize = async (o) => {
      calls.push(o);
      return page([{ text: '', lines: [line('Hello there.', 500, 100, 1000, 150)] }], { width: 1654, height: 2339 });
    };
    const r = await ocrPdfPages({ bytes: new Uint8Array(1), pages: [2, 5], loadPdf: fakePdf(log), recognize, canvas, onProgress: (d, t, p) => progress.push([d, t, p]) });
    expect(calls).toEqual([{ base64: 'QUJD' }, { base64: 'QUJD' }]);
    expect(log.filter((x) => x[0] === 'render')).toEqual([['render', 2, 1653, 1], ['render', 5, 1653, 1]]);
    expect(log.at(-1)).toEqual(['destroy']);
    expect(r.failed).toEqual([]);
    const b = r.pages[0].blocks[0];
    expect(b.page).toBe(2);
    expect(b.rects[0].x).toBeCloseTo(500 / (1653 / 595), 1); // pixels over the drawn scale, in points
    expect(progress[0]).toEqual([0, 2, 2]);
    expect(progress.at(-1)).toEqual([2, 2, 0]);
  });

  it('keeps going when one page fails, and stops when cancelled', async () => {
    const log = [];
    const recognize = async () => page([{ text: '', lines: [line('Fine.', 10, 10, 100, 40)] }]);
    const r = await ocrPdfPages({ bytes: new Uint8Array(1), pages: [1, 2, 3], loadPdf: fakePdf(log, { failOn: 2 }), recognize, canvas });
    expect(r.failed).toEqual([2]);
    expect(r.pages.map((p) => p.page)).toEqual([1, 3]);
    const signal = { aborted: false };
    const r2 = await ocrPdfPages({ bytes: new Uint8Array(1), pages: [1, 2, 3], loadPdf: fakePdf([]), recognize: async () => { signal.aborted = true; return page([]); }, canvas, signal });
    expect(r2.cancelled).toBe(true);
    expect(r2.pages).toHaveLength(1);
  });

  it('uses 200 dpi by default', () => {
    expect(OCR.DPI).toBe(200);
    expect(scaleForDpi()).toBeCloseTo(2.7778, 3);
  });
});

describe('scanPhoto', () => {
  const result = page([{ text: '', lines: [line('From a photo.', 10, 10, 300, 50)] }]);
  it('reads a photo by file path', async () => {
    const seen = [];
    const out = await scanPhoto({ camera: { takePhoto: async () => ({ uri: 'file:///cache/p.jpg' }) }, recognize: async (a) => (seen.push(a), result) });
    expect(seen).toEqual([{ path: 'file:///cache/p.jpg' }]);
    expect(out.blocks[0].text).toBe('From a photo.');
    expect(out.blocks[0].rects).toBeUndefined();
  });
  it('falls back to the web path, and returns null when the user cancels', async () => {
    const seen = [];
    await scanPhoto({ camera: { takePhoto: async () => ({ webPath: 'http://localhost/_f/p.jpg' }) }, recognize: async (a) => (seen.push(a), result), readFile: async () => 'QUJD' });
    expect(seen).toEqual([{ base64: 'QUJD' }]);
    expect(await scanPhoto({ camera: { takePhoto: async () => { throw new Error('User cancelled photos app'); } }, recognize: async () => result })).toBe(null);
    await expect(scanPhoto({ camera: { takePhoto: async () => ({}) }, recognize: async () => result })).rejects.toThrow('no-image');
    await expect(scanPhoto({ camera: { takePhoto: async () => { throw new Error('denied'); } }, recognize: async () => result })).rejects.toThrow('denied');
  });
  it('joins several photos into one document', () => {
    const a = { blocks: [{ id: 0, type: 'paragraph', text: 'One.' }] };
    const b = { blocks: [{ id: 0, type: 'paragraph', text: 'Two.' }] };
    expect(joinScans([a, b]).blocks.map((x) => [x.id, x.text])).toEqual([[0, 'One.'], [1, 'Two.']]);
  });
});
