// Pages view helpers (mobile/web/lib/page-map.js): which page a sentence is on, the lamp's lines, taps, contents.
import { describe, it, expect } from 'vitest';
import { buildDocument } from '../src/playback/document-model.js';
import { buildPageMap, contentsEntries, currentEntry, hitLine, indexRects, lampSegments, sectionJump, sectionStarts } from '../mobile/web/lib/page-map.js';

const blocks = [
  { id: 0, type: 'heading', level: 1, text: 'Intro', page: 1, rects: [{ page: 1, x: 10, y: 10, w: 50, h: 12, start: 0, end: 5 }] },
  { id: 1, type: 'paragraph', text: 'One two three. Four five six.', rects: [
    { page: 1, x: 10, y: 30, w: 140, h: 12, start: 0, end: 14 },
    { page: 2, x: 10, y: 10, w: 140, h: 12, start: 15, end: 29 },
  ] },
  { id: 2, type: 'heading', level: 1, text: 'Method', page: 2, rects: [{ page: 2, x: 10, y: 40, w: 60, h: 12, start: 0, end: 6 }] },
  { id: 3, type: 'paragraph', text: 'Seven eight.', rects: [{ page: 2, x: 10, y: 60, w: 120, h: 12, start: 0, end: 12 }] },
];
const doc = buildDocument(blocks);

describe('page map', () => {
  it('knows the page of each sentence, even across a page break', () => {
    const m = buildPageMap(doc);
    expect(m.known).toBe(true);
    expect(m.pageOfSentence).toEqual([1, 1, 2, 2, 2]);
    expect(m.firstSentenceOnPage(2)).toBe(2);
    expect(m.firstSentenceOnPage(9)).toBe(4);
  });
  it('copes with a document that has no pages', () => {
    const plain = buildDocument([{ id: 0, type: 'paragraph', text: 'Just words.' }]);
    expect(buildPageMap(plain).known).toBe(false);
    expect(lampSegments(plain.blocks[0], 0, 5)).toEqual([]);
  });
  it('clips the lamp to the characters of the sentence', () => {
    const s = doc.sentences[2]; // Four five six. on page 2
    const [seg] = lampSegments(blocks[1], s.start, s.end);
    expect(seg.page).toBe(2);
    expect(seg.x).toBeCloseTo(10);
    const mid = lampSegments(blocks[1], 4, 7)[0]; // part of line 1
    expect(mid.x).toBeGreaterThan(10);
    expect(mid.w).toBeLessThan(140);
  });
  it('finds the line under a tap and the character it is near', () => {
    const idx = indexRects(blocks);
    const hit = hitLine(idx, 1, 80, 36);
    expect(hit.blockIndex).toBe(1);
    expect(hit.offset).toBeGreaterThan(4);
    expect(hitLine(idx, 1, 80, 300)).toBeNull();
  });
  it('uses the PDF outline for contents when there is one, else the headings', () => {
    const plain = contentsEntries(doc);
    expect(plain.map((e) => e.text)).toEqual(['Intro', 'Method']);
    expect(plain[1].page).toBe(2);
    const withOutline = buildDocument(blocks);
    withOutline.outline = [{ title: 'Intro', page: 1, level: 1 }, { title: 'Details', page: 2, level: 2 }];
    const e = contentsEntries(withOutline);
    expect(e.map((x) => x.text)).toEqual(['Intro', 'Details']);
    expect(e[1].sentenceIndex).toBe(2); // first sentence on page 2
    expect(currentEntry(e, 3)).toBe(1);
  });
  it('jumps between sections', () => {
    const starts = sectionStarts(doc);
    expect(starts).toEqual([0, 3]);
    expect(sectionJump(starts, 1, 1)).toBe(3);
    expect(sectionJump(starts, 3, 1)).toBe(-1);
    expect(sectionJump(starts, 4, -1)).toBe(3);
    expect(sectionJump(starts, 3, -1)).toBe(0);
  });
});
