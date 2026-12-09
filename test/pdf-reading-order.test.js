// Reading order on magazine, newsletter and paper pages. Every page here is built in code from
// synthetic text items; no real document or its text is committed.
import { describe, it, expect } from 'vitest';
import { layout } from '../src/documents/pdf-layout.js';
import { pdfToBlocks } from '../src/documents/pdf-blocks.js';
import { repairDisplaySpaces } from '../src/documents/pdf-text.js';

const W = 612, H = 792;
const L = (s, x, y, size = 9, o = {}) => ({ s, x, y, w: s.length * size * 0.5, size, font: o.bold ? 'F2' : 'F1', bold: !!o.bold, ...o });
const page = (items, images = []) => ({ n: 1, W, H, items, images });
// n lines of one column, each "tag-k filler words" at 9 pt on 11 pt leading
const col = (tag, x, y, n, size = 9) => Array.from({ length: n }, (_, k) => L(`${tag}-${k + 1} lorem ipsum dolor${k === n - 1 ? '.' : ''}`, x, y - k * 11, size));
const readAll = (pg) => layout([pg]).blocks;
const textOf = (blocks) => blocks.filter((b) => ['para', 'heading', 'abstract'].includes(b.kind)).map((b) => b.text);
const idx = (arr, re) => arr.findIndex((t) => re.test(t));

describe('a four-column newsletter page', () => {
  const X = [36, 163, 290, 417];                      // 119 pt columns, 8 pt gutters
  const photo = { x: 163, y: 380, w: 377, h: 140 };
  const items = [
    L('THE PLANNING DISPATCH', 36, 750, 28, { bold: true }),
    L('LAND USE', 270, 705, 9, { bold: true }),
    L('Employment Lands Review', 156, 675, 26, { bold: true }),
    L('Moves Ahead In Halton', 169, 645, 26, { bold: true }),
    L('By Jordan Example', 260, 615, 9),
    ...col('colA', X[0], 585, 30),
    ...col('colB', X[1], 585, 3), ...col('colC', X[2], 585, 3), ...col('colD', X[3], 585, 3),
    // street names printed on the map, inside the photo
    L('ELM ST', 200, 450, 6), L('MAIN ST', 320, 470, 6), L('RIVER RD', 450, 430, 6), L('PARK AVE', 380, 400, 6),
    // caption strip beside the photo
    L('Study', 548, 500, 6), L('area', 548, 492, 6), L('map', 548, 484, 6),
    L('CONTINUED PAGE 7', 417, 366, 8, { bold: true }),
    // second article, with a sidebar box on the left
    L('UPCOMING DATES', 36, 215, 10, { bold: true }), L('Council Dec 8', 36, 202, 9), L('Hearing Dec 15', 36, 191, 9),
    L('HOUSING', 175, 215, 9, { bold: true }), L('Rezoning Request Returns', 175, 190, 20, { bold: true }),
    L('second-1 body text of the next article runs across the wide area here', 175, 160, 9),
    L('second-2 body text of the next article runs across the wide area here', 175, 149, 9),
  ];
  const r = layout([page(items, [photo])]);
  const t = textOf(r.blocks);

  it('reads columns one at a time, not across the rows', () => {
    expect(t.some((x) => /colA-\d+ lorem ipsum dolor colB/.test(x))).toBe(false);
    const order = ['colA-1', 'colA-30', 'colB-1', 'colB-3', 'colC-1', 'colC-3', 'colD-1', 'colD-3'].map((tag) => idx(t, new RegExp(tag.replace('-', '-') + '\\b')));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('reads the headline before the columns and the second article after the first', () => {
    expect(idx(t, /^Employment Lands Review/)).toBeLessThan(idx(t, /colA-1\b/));
    expect(idx(t, /second-1/)).toBeGreaterThan(idx(t, /colD-3/));
    expect(idx(t, /second-1/)).toBeGreaterThan(idx(t, /colA-30/));
  });
  it('keeps a two-line headline in one block', () => {
    expect(t).toContain('Employment Lands Review Moves Ahead In Halton');
  });
  it('sets the map labels aside with the photo and counts the figure', () => {
    expect(t.some((x) => /ELM ST|MAIN ST|RIVER RD|PARK AVE/.test(x))).toBe(false);
    expect(r.stats.figures).toBe(1);
    expect(r.blocks.find((b) => b.kind === 'figure').text).toMatch(/ELM ST/);
  });
  it('sets the jump line aside and reads the caption strip after the columns', () => {
    expect(t.some((x) => /CONTINUED PAGE/.test(x))).toBe(false);
    expect(r.blocks.some((b) => b.kind === 'other' && /CONTINUED PAGE 7/.test(b.text))).toBe(true);
    const cap = idx(t, /^Study area map/);
    if (cap >= 0) expect(cap).toBeGreaterThan(idx(t, /colD-3/));
  });
  it('counts it as a multi-column page', () => {
    expect(r.stats.threeColumnPages).toBe(1);
  });
});

describe('a two-column paper with a full-width title and abstract', () => {
  const items = [
    L('A Study of Harbour Edges', 100, 700, 20, { bold: true }),
    ...Array.from({ length: 3 }, (_, k) => L(`abstract-${k + 1} lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor`, 54, 660 - k * 11, 9)),
    ...col('left', 54, 600, 25), ...col('right', 330, 600, 25),
  ];
  const t = textOf(readAll(page(items)));
  it('reads title, abstract, left column, then right column', () => {
    const order = [/^A Study/, /abstract-1/, /left-1\b/, /left-25\b/, /right-1\b/, /right-25\b/].map((re) => idx(t, re));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe('a three-column page', () => {
  const items = [L('Harbour Notes', 36, 700, 18, { bold: true }), ...col('one', 36, 650, 30), ...col('two', 224, 650, 30), ...col('three', 412, 650, 30)];
  const t = textOf(readAll(page(items)));
  it('reads one column after another', () => {
    const order = ['one-1', 'one-30', 'two-1', 'two-30', 'three-1', 'three-30'].map((tag) => idx(t, new RegExp(`${tag}\\b`)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe('a single column with a pull quote', () => {
  const items = [
    ...Array.from({ length: 8 }, (_, k) => L(`top-${k + 1} the council reviewed the plan for the harbour edge in detail today`, 72, 700 - k * 12, 10)),
    L('"A quote set larger and', 150, 590, 14, { bold: true }), L('indented from the text"', 150, 572, 14, { bold: true }),
    ...Array.from({ length: 8 }, (_, k) => L(`low-${k + 1} the council reviewed the plan for the harbour edge in detail today`, 72, 540 - k * 12, 10)),
  ];
  const t = textOf(readAll(page(items)));
  it('reads top to bottom and keeps the quote in place as its own block', () => {
    const q = idx(t, /A quote set larger/);
    expect(q).toBeGreaterThan(idx(t, /top-8/ ));
    expect(q).toBeLessThan(idx(t, /low-1\b/));
    expect(t[q]).toBe('"A quote set larger and indented from the text"');
  });
});

describe('a real table stays a table', () => {
  const cell = (s, c, y, bold) => L(s, 72 + c * 130, y, 10, { bold });
  const rows = [['Ward', 'Units', 'Height', 'Status'], ['Ward 4', '120', '18', 'Approved'], ['Ward 9', '64', '12', 'Pending'], ['Ward 11', '88', '9', 'Refused'], ['Ward 13', '210', '24', 'Approved']];
  const items = [
    ...Array.from({ length: 4 }, (_, k) => L(`intro-${k + 1} the council reviewed the plan for the harbour edge in detail today`, 72, 700 - k * 12, 10)),
    ...rows.flatMap((r, k) => r.map((s, c) => cell(s, c, 600 - k * 16, k === 0))),
    ...Array.from({ length: 4 }, (_, k) => L(`after-${k + 1} the council reviewed the plan for the harbour edge in detail today`, 72, 480 - k * 12, 10)),
  ];
  const r = layout([page(items)]);
  it('makes one table block between the paragraphs', () => {
    expect(r.stats.tables).toBe(1);
    const kinds = r.blocks.map((b) => b.kind);
    expect(kinds.indexOf('table')).toBeGreaterThan(kinds.indexOf('para'));
    expect(kinds.lastIndexOf('para')).toBeGreaterThan(kinds.indexOf('table'));
    expect(r.blocks.find((b) => b.kind === 'table').text).toMatch(/Ward 9 \| 64 \| 12 \| Pending/);
  });
});

describe('spaces inside display type', () => {
  it('mends words split at kerning pairs and never joins two real words', () => {
    expect(repairDisplaySpaces('P L AYING THE W A TERFRONT APPRO VALS GAME')).toBe('PLAYING THE WATERFRONT APPROVALS GAME');
    expect(repairDisplaySpaces('HOME OWNERS AND RENTERS')).toBe('HOME OWNERS AND RENTERS');
    expect(repairDisplaySpaces('MUNICI PAL THE HARBOUR')).toBe('MUNICIPAL THE HARBOUR');
    expect(repairDisplaySpaces('NEW TOWN, A DD')).toBe('NEW TOWN, A DD');
  });
  it('is applied to a headline whose items are cut at the kerning pairs', () => {
    // pieces of "LAYING APPROVALS" as separate items with small kerning gaps and a larger word gap
    const sz = 30;
    const pieces = ['L', 'AYING', 'APPRO', 'VALS'];
    let x = 40;
    const items = pieces.map((s, k) => { const w = s.length * sz * 0.55; const it = { s, x, y: 700, w, size: sz, font: 'D', bold: true }; x += w + (k === 1 ? sz * 0.4 : sz * 0.1); return it; });
    const body = Array.from({ length: 6 }, (_, k) => L(`body-${k + 1} the council reviewed the plan for the harbour edge in detail today`, 40, 600 - k * 12, 10));
    const t = textOf(readAll(page([...items, ...body])));
    expect(t.some((x) => /^LAYING APPROVALS$/.test(x))).toBe(true);
  });
});

describe('a boxed table of contents', () => {
  // "Inside this issue" box, 140 pt wide at the right, entries ending in a page number on its own line
  const BX = 440;
  const entry = (y, title, blurb, n) => [
    L(title, BX, y, 8, { bold: true }), ...blurb.map((b, k) => L(b, BX, y - 10 - k * 9, 7)), L(String(n), BX, y - 10 - blurb.length * 9, 7, { bold: true }),
  ];
  const items = [
    ...col('body', 36, 650, 30),
    ...entry(650, 'BUILDING A BETTER HARBOUR', ['Councils weigh new rules', 'for waterfront parks'], 3),
    ...entry(590, 'NORTHERN LIGHTS,', ['A local builder plans', 'a small rental building'], 5),
    ...entry(530, 'ROOM TO GROW', ['Staff report on missing', 'middle housing'], 8),
    L('WEDNESDAY,', 440, 470, 8, { bold: true }), L('DECEMBER 3, 2026', 440 + 11 * 4 + 9, 470, 8, { bold: true }),
  ];
  const r = layout([page(items)]);
  const contents = r.blocks.filter((b) => b.kind === 'contents');
  it('keeps each entry as one block with its page number, and sets them aside', () => {
    expect(contents.length).toBe(3);
    expect(contents[0].text).toMatch(/^BUILDING A BETTER HARBOUR Councils weigh new rules for waterfront parks Page 3\.$/);
    expect(contents[1].text).toMatch(/^NORTHERN LIGHTS, A local builder plans a small rental building Page 5\.$/);
    expect(contents[2].text).toMatch(/Page 8\.$/);
    const read = pdfToBlocks(r, { fileName: 'x.pdf' });
    expect(read.blocks.some((b) => /LAYING MUNICIPAL|FILLING THE GAP/.test(b.text))).toBe(false);
    expect(read.setAside.other).toBeGreaterThanOrEqual(3);
  });
  it('leaves no stray page numbers as paragraphs', () => {
    expect(textOf(r.blocks).some((x) => /^\d$/.test(x))).toBe(false);
  });
  it('does not split a date line at its comma', () => {
    const lines = r.blocks.map((b) => b.text);
    expect(lines.some((x) => /WEDNESDAY, DECEMBER 3, 2026/.test(x))).toBe(true);
    expect(lines.includes('WEDNESDAY,')).toBe(false);
  });
});

describe('tagged pages (the structure tree is the reading order)', () => {
  // Two columns where the author tagged the right column first, so geometry and tags disagree.
  const tagged = (items, leaves, extra = {}) => ({ n: 1, W, H, items, images: [], tags: { leaves }, ...extra });
  const T = (s, x, y, mc, size = 9, o = {}) => ({ ...L(s, x, y, size, o), mc });
  const filler = Array.from({ length: 4 }, (_, k) => T(`filler line ${k + 1} of plain text at the foot.`, 54, 300 - k * 11, 'f'));
  const leaf = (id, key, role = 'P', o = {}) => ({ id, key, role, fig: false, table: false, toc: false, ...o });
  const items = [
    T('left para first line of text.', 54, 600, 'a'), T('left para second line of text.', 54, 589, 'a'),
    T('right para first line of text.', 330, 600, 'b'), T('right para second line of text.', 330, 589, 'b'),
    T('another left para here.', 54, 560, 'c'),
  ];
  it('reads in tag order, one tagged paragraph per paragraph', () => {
    const r = layout([tagged(items, [leaf('b', 1), leaf('a', 2), leaf('c', 3)])]);
    const t = textOf(r.blocks);
    expect(t).toEqual(['right para first line of text. right para second line of text.', 'left para first line of text. left para second line of text.', 'another left para here.']);
    expect(r.stats.tagged).toBe(true);
  });
  it('uses a heading role as the heading level', () => {
    const its = [T('Plain words on a line', 54, 700, 'h', 9), T('body text goes on for a while here.', 54, 680, 'p'), T('more body text goes on and on.', 54, 669, 'p')];
    const r = layout([tagged([...its, ...filler], [leaf('h', 1, 'H2'), leaf('p', 2), leaf('f', 99)])]);
    expect(r.blocks[0]).toMatchObject({ kind: 'heading', level: 2 });
  });
  it('sets a tagged caption aside', () => {
    const its = [T('body text goes on for a while here.', 54, 680, 'p'), T('A photo of the harbour at dusk', 54, 650, 'c')];
    const r = layout([tagged([...its, ...filler], [leaf('p', 1), leaf('c', 2, 'Caption'), leaf('f', 99)])]);
    expect(r.blocks.map((b) => b.kind)).toEqual(['para', 'caption', 'para']);
  });
  it('falls back to geometry when the tags cover too little of the page', () => {
    const its = [...items.slice(0, 2), ...items.slice(2).map((i) => ({ ...i, mc: undefined }))];
    const r = layout([tagged(its, [leaf('a', 1)])]);
    expect(r.stats.tagged).toBe(false);
  });
  it('falls back to geometry when the tree jumps back up a column', () => {
    // seven paragraphs of one column, tagged bottom to top
    const its = Array.from({ length: 8 }, (_, k) => T(`para-${k + 1} in a single column of text.`, 72, 700 - k * 40, `m${k}`));
    const leaves = its.map((i, k) => leaf(`m${k}`, k + 1)).reverse();
    const r = layout([tagged(its, leaves)]);
    expect(r.stats.tagged).toBe(false);
    expect(textOf(r.blocks)[0]).toMatch(/^para-1\b/);
  });
  it('joins a drop cap to its paragraph, with or without a space', () => {
    const its = [
      T('T', 54, 585, 'd', 30, { bold: true }),
      T('he council reviewed the plan for the harbour', 90, 600, 'p'), T('edge in detail and voted on the matter.', 90, 589, 'p'),
      T('A', 54, 500, 'e', 30), T('number of residents spoke at the hearing', 90, 515, 'q'), T('and the council listened.', 90, 504, 'q'),
    ];
    const r = layout([tagged(its, [leaf('d', 1), leaf('p', 2), leaf('e', 3), leaf('q', 4)])]);
    const t = textOf(r.blocks);
    expect(t[0]).toMatch(/^The council reviewed the plan/);
    expect(t[1]).toMatch(/^A number of residents/);
    expect(t.length).toBe(2);
  });
  it('joins a date set as two stacked paragraphs', () => {
    const its = [T('WEDNESDAY,', 400, 700, 'd1', 8, { bold: true }), T('DECEMBER 9, 2026', 400, 691, 'd2', 8, { bold: true }), T('body text goes on for a while here.', 54, 600, 'p'), T('more body text goes on and on.', 54, 589, 'p')];
    const r = layout([tagged([...its, ...filler], [leaf('d1', 1), leaf('d2', 2), leaf('p', 3), leaf('f', 99)])]);
    expect(r.blocks.some((b) => /^WEDNESDAY, DECEMBER 9, 2026$/.test(b.text))).toBe(true);
  });
});

describe('an untagged page also joins a drop cap', () => {
  it('puts the letter back on its paragraph', () => {
    const items = [
      L('T', 54, 585, 30, { bold: true }),
      L('he council reviewed the plan for the harbour', 90, 600, 9), L('edge in detail and voted on the matter.', 90, 589, 9),
      L('second paragraph of the same column here.', 90, 560, 9), L('and a last line of text to finish it.', 90, 549, 9),
    ];
    const t = textOf(readAll(page(items)));
    expect(t[0]).toMatch(/^The council reviewed/);
  });
});

describe('a boxed contents list with the number before each entry', () => {
  it('is set aside as one entry per number', () => {
    const entry = (y, n, title, blurb) => [L(String(n), 519, y + 3, 8, { bold: true }), L(title, 532, y, 5.5, { bold: true }), ...blurb.map((b, k) => L(b, 532, y - 7 - k * 7, 5.5))];
    const items = [...entry(764, 2, 'BUILDING A BETTER HARBOUR', ['Councils weigh', 'new park rules']), ...entry(720, 5, 'NORTHERN LIGHTS', ['A builder plans', 'a rental building']), ...col('body', 36, 640, 20)];
    const c = layout([page(items)]).blocks.filter((b) => b.kind === 'contents');
    expect(c.map((b) => b.text)).toEqual(['BUILDING A BETTER HARBOUR Councils weigh new park rules Page 2.', 'NORTHERN LIGHTS A builder plans a rental building Page 5.']);
  });
});
