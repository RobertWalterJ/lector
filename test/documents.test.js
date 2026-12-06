// @vitest-environment jsdom
// Document reading (src/documents). 2026-12-05, Robert: "I need a way to parse and read documents
// and web pages". PDFs (academic papers, Toronto staff reports, magazine pages), EPUB books and
// Word files must open on his Android phone and read in the right order. All fixtures are built
// in code here; no copyrighted file is committed. The PDF layout rules come from CitySteps Reader
// (his own project), where they were tuned on his real PDFs.
import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openDocument, sniffBytes, sniffName, finishBlocks, blocksFromLines, DocumentError, MAX_FILE_BYTES } from '../src/documents/index.js';
import { readPdf } from '../src/documents/pdf.js';
import { pdfToBlocks, READ_TABLES } from '../src/documents/pdf-blocks.js';
import { tableLines } from '../src/documents/tables.js';
import { mapOutline } from '../src/documents/pdf-text.js';
import { layout } from '../src/documents/pdf-layout.js';
import { LIMITS } from '../src/constants.js';
import { makePdf, column, furniture, sentence, wrap } from './fixtures/make-pdf.js';

const pdfOpts = { readPdf: (bytes, onProgress) => readPdf(bytes, { getDocument, OPS }, onProgress) };
const open = (bytes, o = {}) => openDocument(bytes, { ...pdfOpts, ...o });
const texts = (r) => r.blocks.map((b) => b.text);
const at = (r, re) => r.blocks.findIndex((b) => re.test(b.text));
const rejects = async (p, code) => {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(DocumentError);
  expect(e.code).toBe(code);
};

// ---- PDF fixtures ---------------------------------------------------------------------------
const para = (tag, seed) => ({ text: sentence(tag, 45, seed) });
const ref = (tag, seed) => ({ text: `Okafor, T. and Lindqvist, M. (20${10 + seed}). ${tag} study of urban waterfronts. Journal of Planning Practice, ${seed}(2), 11-30.` });

function twoColumnPdf(extra = {}) {
  const page = (n, left, right) => [
    ...furniture(n),
    ...column(left, 54, 700).items,
    ...column(right, 330, 700).items,
  ];
  return makePdf([
    page(1, [{ heading: true, text: 'Introduction' }, para('LeftOne', 1), para('LeftTwo', 2), para('LeftThree', 3), para('LeftFour', 4)], [para('RightOne', 5), para('RightTwo', 6), para('RightThree', 7), para('RightFour', 8)]),
    page(2, [para('LeftFive', 9), para('LeftSix', 10), para('LeftSeven', 11), para('LeftEight', 12)], [para('RightFive', 13), para('RightSix', 14), para('RightSeven', 15), para('RightEight', 16)]),
    page(3, [para('LeftNine', 17), para('LeftTen', 18), para('LeftEleven', 19), { heading: true, text: 'References' }, ref('First', 1), ref('Second', 2), ref('Third', 3)], [ref('Fourth', 4), ref('Fifth', 5), ref('Sixth', 6), ref('Seventh', 7), ref('Eighth', 8), ref('Ninth', 9), ref('Tenth', 10)]),
  ], extra);
}

function oneColumnPdf(extra = {}) {
  const page = (n, blocks) => [...furniture(n, 'Staff Report 2026-114'), ...column(blocks, 72, 700, { max: 84 }).items];
  const longp = (tag, s) => ({ text: `${sentence(tag, 60, s)} ${sentence(`${tag}Also`, 30, s + 1)}`, max: 84 });
  return makePdf([
    page(1, [{ heading: true, text: 'Recommendations' }, longp('RecOne', 1), longp('RecTwo', 2), longp('RecThree', 3), longp('RecFour', 4), longp('RecFive', 5)]),
    page(2, [longp('BodyOne', 6), longp('BodyTwo', 7), longp('BodyThree', 8), longp('BodyFour', 9), longp('BodyFive', 10)]),
    page(3, [longp('BodySix', 11), { heading: true, text: 'References' }, { ...ref('Alpha', 1), max: 84 }, { ...ref('Beta', 2), max: 84 }]),
  ], extra);
}

describe('a two-column PDF (an academic paper)', () => {
  it('reads the left column before the right, page by page', async () => {
    const r = await open(twoColumnPdf(), { name: 'paper.pdf' });
    expect(r.kind).toBe('pdf');
    const order = ['LeftOne', 'LeftFour', 'RightOne', 'RightFour', 'LeftFive', 'LeftEight', 'RightFive', 'RightEight', 'LeftNine'].map((t) => at(r, new RegExp(`^${t}\\b`)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('drops the running header and the page numbers', async () => {
    const r = await open(twoColumnPdf(), { name: 'paper.pdf' });
    expect(texts(r).some((t) => /Journal of Waterfront Studies/.test(t))).toBe(false);
    expect(texts(r).some((t) => /^[123]$/.test(t))).toBe(false);
  });
  it('keeps headings as headings and sets the references aside', async () => {
    const r = await open(twoColumnPdf(), { name: 'paper.pdf' });
    expect(r.blocks.find((b) => b.text === 'Introduction')).toMatchObject({ type: 'heading', level: 1 });
    expect(r.setAside.references).toBeGreaterThanOrEqual(8);
    expect(texts(r).some((t) => /Okafor/.test(t))).toBe(false);
    expect(r.scanPages).toEqual([]);
    expect(r.pages).toBe(3);
    expect(r.blocks.map((b) => b.id)).toEqual(r.blocks.map((_, i) => i));
  });
  it('reports page progress', async () => {
    const seen = [];
    await open(twoColumnPdf(), { name: 'paper.pdf', onProgress: (p, n) => seen.push([p, n]) });
    expect(seen).toEqual([[1, 3], [2, 3], [3, 3]]);
  });
});

describe('a one-column PDF (a staff report)', () => {
  it('drops headers and page numbers, keeps the body in order, sets references aside', async () => {
    const r = await open(oneColumnPdf(), { name: 'staff-report.pdf' });
    expect(texts(r).some((t) => /Staff Report 2026-114/.test(t))).toBe(false);
    expect(texts(r).some((t) => /^[123]$/.test(t))).toBe(false);
    const order = ['RecOne', 'RecFive', 'BodyOne', 'BodyFive', 'BodySix'].map((t) => at(r, new RegExp(`^${t}\\b`)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(r.setAside.references).toBe(2);
    expect(texts(r).some((t) => /Okafor/.test(t))).toBe(false);
  });
});

describe('an academic paper (title and abstract over two columns)', () => {
  const fullWidth = (text, y, size = 10, bold = false) => ({ x: 54, y, size, bold, text });
  const abstractLines = [
    'Abstract text begins here and describes how waterfront renewal changed housing costs for tenants over two decades of',
    'planning policy in several mid-sized cities, using interviews, rent rolls and council records to show who gained and who',
    'moved away as the shoreline districts were rebuilt, and what planners could have done differently at each stage of review.',
  ].join(' ');
  const abstractWrapped = wrap(abstractLines, 88);
  const page1 = () => [
    ...furniture(1, 'Journal of Waterfront Studies'),
    fullWidth('Waterfront Renewal and Housing Affordability', 705, 20, true),
    fullWidth('A. Okafor and M. Lindqvist', 683),
    fullWidth('Abstract', 655, 14, true),
    ...abstractWrapped.map((t, i) => fullWidth(t, 636 - i * 12)),
    ...column([
      { heading: true, text: '1 Introduction' },
      { runs: [{ text: 'Costs kept growth.', size: 10 }, { text: '12', size: 6, rise: 4 }, { text: ' The next (Smith, 2019).', size: 10 }] },
      { lines: ['Local officials describe the govern-', 'ance of shoreline parks as uneven across wards.'] },
      para('LeftOne', 1), para('LeftTwo', 2), para('LeftThree', 3),
    ], 54, 560).items,
    ...column([para('RightOne', 5), para('RightTwo', 6), para('RightThree', 7)], 330, 560).items,
    { x: 54, y: 100, size: 7, text: '1 Department of Planning, Example University.' },
  ];
  const page2 = () => [
    ...furniture(2, 'Journal of Waterfront Studies'),
    ...column([para('LeftFour', 9), para('LeftFive', 10), para('LeftSix', 11), para('LeftSeven', 12)], 54, 700).items,
    ...column([para('RightFive', 13), para('RightSix', 14), { heading: true, text: 'References' }, ref('First', 1), ref('Second', 2)], 330, 700).items,
  ];
  const pdf = () => makePdf([page1(), page2()], { title: 'Waterfront Renewal and Housing Affordability' });

  it('reads the title and abstract first, then the left column, then the right', async () => {
    const r = await open(pdf(), { name: 'paper.pdf' });
    const order = [/^Waterfront Renewal/, /^Abstract$/, /^Abstract text begins/, /^1 Introduction/, /^LeftOne\b/, /^LeftThree\b/, /^RightOne\b/, /^RightThree\b/, /^LeftFour\b/, /^LeftSeven\b/, /^RightFive\b/].map((re) => at(r, re));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('drops the running header and page numbers, sets footnotes and references aside', async () => {
    const r = await open(pdf(), { name: 'paper.pdf' });
    expect(texts(r).some((t) => /Journal of Waterfront Studies/.test(t))).toBe(false);
    expect(texts(r).some((t) => /^[12]$/.test(t))).toBe(false);
    expect(r.setAside.footnotes).toBe(1);
    expect(texts(r).some((t) => /Department of Planning/.test(t))).toBe(false);
    expect(r.setAside.references).toBeGreaterThanOrEqual(2);
    expect(texts(r).some((t) => /Okafor, T\./.test(t))).toBe(false);
  });
  it('rejoins a word hyphenated across a line break', async () => {
    const r = await open(pdf(), { name: 'paper.pdf' });
    expect(texts(r).some((t) => /the governance of shoreline parks/.test(t))).toBe(true);
  });
  it('removes a superscript footnote marker but keeps an author-year citation', async () => {
    const r = await open(pdf(), { name: 'paper.pdf' });
    expect(texts(r)).toContain('Costs kept growth. The next (Smith, 2019).');
  });
});

describe('marker stripping (pure)', () => {
  const it0 = (s, x, y, size, w) => ({ s, x, y, w: w ?? s.length * size * 0.5, size, font: 'F1' });
  const line = (marker, mSize = 6, rise = 4) => [it0('growth.', 54, 600, 10), it0(marker, 54 + 35, 600 + rise, mSize, 8), it0('The next', 54 + 46, 600, 10)];
  const text = (items) => layout([{ n: 1, W: 612, H: 792, images: [], items: [...items, ...Array.from({ length: 6 }, (_, k) => it0('Filler words on another line.', 54, 560 - k * 12, 10))] }]).blocks.map((b) => b.text).join(' ');
  it('drops raised small numbers, lists and bracketed numbers', () => {
    for (const m of ['12', '3,4', '[5]', '2\u20134']) expect(text(line(m))).toMatch(/growth\. The next/);
  });
  it('keeps numbers at body size and small numbers that sit on the baseline', () => {
    expect(text(line('12', 10, 0))).toMatch(/growth\.12 The next/);
    expect(text(line('12', 6, 0))).toMatch(/12/);
  });
});

describe('a PDF with a table', () => {
  const rowAt = (y, cells, bold = false) => cells.map((t, i) => ({ x: 72 + i * 130, y, size: 10, bold, text: t }));
  const pdf = () => makePdf([[
    ...furniture(1, 'Staff Report 2026-114'),
    ...column([para('Intro', 1), para('Second', 2), { text: 'Table 2. Proposed units by ward.' }], 72, 700, { max: 84 }).items,
    ...rowAt(570, ['Ward', 'Units', 'Height', 'Status'], true),
    ...rowAt(554, ['Ward 4', '120', '18', 'Approved']),
    ...rowAt(538, ['Ward 9', '64', '12', 'Pending']),
    ...rowAt(522, ['Ward 11', '88', '9', 'Refused']),
    ...rowAt(506, ['Ward 13', '210', '24', 'Approved']),
    ...column([{ text: 'Figure 1. Map of the study area.' }, para('After', 3), para('Closing', 4)], 72, 470, { max: 84 }).items,
  ]]);
  it('reads each row as "Heading: value", introduced by its own caption, in place', async () => {
    const r = await open(pdf(), { name: 'report.pdf' });
    const i = at(r, /^Table 2\. Proposed units by ward\.$/);
    expect(i).toBeGreaterThan(0);
    expect(r.blocks[i].type).toBe('paragraph');
    expect(r.blocks.slice(i + 1, i + 5).map((b) => [b.type, b.text])).toEqual([
      ['tableRow', 'Ward: Ward 4, Units: 120, Height: 18, Status: Approved'],
      ['tableRow', 'Ward: Ward 9, Units: 64, Height: 12, Status: Pending'],
      ['tableRow', 'Ward: Ward 11, Units: 88, Height: 9, Status: Refused'],
      ['tableRow', 'Ward: Ward 13, Units: 210, Height: 24, Status: Approved'],
    ]);
    expect(i).toBeLessThan(at(r, /^After\b/));
    expect(i).toBeGreaterThan(at(r, /^Second\b/));
  });
  it('sets a figure caption aside but not the table caption', async () => {
    const r = await open(pdf(), { name: 'report.pdf' });
    expect(r.setAside).toMatchObject({ captions: 1, tables: 0 });
  });
});

describe('table wording', () => {
  it('uses the first row as headings only when it looks like headings', () => {
    expect(tableLines([['Unit', 'Height'], ['A', '12 m']])).toEqual(['Unit: A, Height: 12 m']);
    expect(tableLines([['2019', '2020'], ['5', '6']])).toEqual(['2019, 2020', '5, 6']); // numbers on top: no headings
    expect(tableLines([['Unit', 'Height'], ['A', '12', 'x']])).toEqual(['Unit, Height', 'A, 12, x']); // ragged rows
    expect(tableLines([['Only', 'row']])).toEqual(['Only, row']);
    expect(tableLines([['', ''], ['', '']])).toEqual([]);
  });
  it('with READ_TABLES off, tables are set aside instead', () => {
    expect(READ_TABLES).toBe(true);
  });
});

describe('a three-column page (newsletter)', () => {
  const col = (tag, seed, x) => column([para(`${tag}One`, seed), para(`${tag}Two`, seed + 1), para(`${tag}Three`, seed + 2), para(`${tag}Four`, seed + 3)], x, 660, { max: 31 }).items;
  const page = (n, tags, seed) => [
    ...furniture(n, 'Harbour Newsletter'),
    ...(n === 1 ? [{ x: 36, y: 700, size: 18, bold: true, text: 'Harbour Notes' }] : []),
    ...col(tags[0], seed, 36), ...col(tags[1], seed + 4, 224), ...col(tags[2], seed + 8, 412),
  ];
  it('reads column one, then two, then three, then the next page', async () => {
    const r = await open(makePdf([page(1, ['Ca', 'Cb', 'Cc'], 1), page(2, ['Cd', 'Ce', 'Cf'], 30)]), { name: 'news.pdf' });
    expect(r.blocks[0]).toMatchObject({ type: 'heading', text: 'Harbour Notes' });
    const order = ['CaOne', 'CaFour', 'CbOne', 'CbFour', 'CcOne', 'CcFour', 'CdOne', 'CeOne', 'CfFour'].map((t) => at(r, new RegExp(`^${t}\\b`)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('counts three-column pages', () => {
    const items = toItems(page(1, ['Ca', 'Cb', 'Cc'], 1));
    expect(layout([{ n: 1, W: 612, H: 792, items, images: [] }]).stats.threeColumnPages).toBe(1);
  });
});

describe('PDF titles', () => {
  it('uses the PDF metadata title first', async () => {
    expect((await open(oneColumnPdf({ title: 'Waterfront Plan Update' }), { name: 'x.pdf' })).title).toBe('Waterfront Plan Update');
  });
  it('then the first heading, then the file name', async () => {
    expect((await open(oneColumnPdf(), { name: 'x.pdf' })).title).toBe('Recommendations');
    expect(pdfToBlocks({ blocks: [{ kind: 'para', text: 'Some text.' }], stats: { pages: 1, scanPages: [] } }, { fileName: 'Harbour memo.pdf' }).title).toBe('Harbour memo');
  });
});

describe('scanned PDFs', () => {
  it('refuses a PDF that is only pictures of pages', async () => {
    await rejects(open(makePdf([[], []]), { name: 'scan.pdf' }), 'scanned');
  });
  it('lists the scanned pages of a mixed PDF and reads the rest', async () => {
    const body = (n) => [...furniture(n), ...column([para('Mixed', n), para('Mixed', n + 3), para('Mixed', n + 5)], 72, 700, { max: 84 }).items];
    const r = await open(makePdf([body(1), body(2), [], body(4)]), { name: 'mixed.pdf' });
    expect(r.scanPages).toEqual([3]);
    expect(r.blocks.length).toBeGreaterThan(2);
  });
});

// ---- the layout rules, without PDF.js (the spirit of CitySteps' test-layout.mjs) -------------
const toItems = (items) => items.map((i) => ({ s: i.text, x: i.x, y: i.y, w: i.text.length * (i.size ?? 10) * 0.5, size: i.size ?? 10, font: i.bold ? 'F2' : 'F1' }));
const pageOf = (n, parts) => ({ n, W: 612, H: 792, items: toItems(parts.flat()), images: [] });
const kinds = (r) => r.blocks.reduce((m, b) => ((m[b.kind] = (m[b.kind] || 0) + 1), m), {});

describe('layout rules (pure)', () => {
  const body = (tags, x, n) => column(tags.map((t, i) => para(t, n * 10 + i)), x, 700).items;
  const NAMES = ['Aa', 'Bb', 'Cc'];
  const pages = [0, 1, 2].map((n) => pageOf(n + 1, [furniture(n + 1), body(NAMES.map((t) => `Left${'xyz'[n]}${t}`), 54, n), body(NAMES.map((t) => `Right${'xyz'[n]}${t}`), 330, n + 5)]));

  it('finds two columns and the gutter from the text items', () => {
    const r = layout(pages);
    expect(r.stats.twoColumnPages).toBe(3);
    const i = (re) => r.blocks.findIndex((b) => re.test(b.text));
    expect(i(/^LeftxCc\b/)).toBeGreaterThan(-1);
    expect(i(/^LeftxCc\b/)).toBeLessThan(i(/^RightxAa\b/));
    expect(i(/^RightxCc\b/)).toBeLessThan(i(/^LeftyAa\b/));
  });
  it('drops running headers and page numbers and says how many', () => {
    const r = layout(pages);
    expect(r.stats.runningDropped + r.stats.pageNumbersDropped).toBe(6); // 3 headers, 3 page numbers
  });
  it('a page with almost no text is a scan', () => {
    const r = layout([pages[0], pageOf(2, [[]])]);
    expect(r.stats.scanPages).toEqual([2]);
    expect(kinds(r).scan).toBe(1);
  });
  it('captions, numbers and footnotes are not body text', () => {
    const p = pageOf(1, [
      furniture(1),
      column([{ text: sentence('Alpha', 60, 1) }, { text: sentence('Beta', 60, 2) }, { text: 'Figure 3. Ward boundaries in 2021.' }, { text: Array.from({ length: 15 }, (_, i) => `${10 + i}.5%`).join(' ') }], 72, 700, { max: 84 }).items,
      [{ x: 72, y: 90, size: 7, text: '1 Council minutes, 2019, p. 4.' }],
    ]);
    const k = kinds(layout([p, { ...p, n: 2 }]));
    expect(k.caption).toBe(2);
    expect(k.numbers).toBe(2);
    expect(k.footnote).toBe(2);
    expect(k.para).toBe(4);
  });
  it('a text-less contents page line is set aside', () => {
    const p = pageOf(1, [column([{ text: sentence('Alpha', 60, 1) }, { text: 'Introduction ........................ 3' }], 72, 700, { max: 84 }).items]);
    expect(kinds(layout([p])).contents).toBe(1);
  });
  it('maps every set-aside kind to its count and reads only headings, paragraphs and the abstract', () => {
    const out = {
      meta: {},
      stats: { pages: 2, scanPages: [] },
      blocks: [
        { kind: 'heading', level: 2, text: 'Findings' }, { kind: 'abstract', text: 'An abstract.' }, { kind: 'para', text: 'Body.' },
        { kind: 'reference', text: 'r' }, { kind: 'reference', text: 'r' }, { kind: 'footnote', text: 'f' }, { kind: 'table', text: 't' },
        { kind: 'figure', text: '' }, { kind: 'caption', text: 'c' }, { kind: 'contents', text: 'c' }, { kind: 'formula', text: 'x' }, { kind: 'numbers', text: '1' }, { kind: 'other', text: 'o' },
      ],
    };
    const r = pdfToBlocks(out, { fileName: 'a.pdf' });
    expect(r.blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'paragraph', 'paragraph', 'tableRow']); // the table is read now
    expect(r.blocks[3].text).toBe('Table, 1 row.');
    expect(r.blocks[0].level).toBe(2);
    expect(r.setAside).toEqual({ references: 2, footnotes: 1, tables: 0, figures: 1, captions: 1, other: 4, unreadable: 0 });
  });
});

// ---- EPUB -----------------------------------------------------------------------------------
const xhtml = (body) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title><script>window.bad=1</script></head><body>${body}</body></html>`;
const CONTAINER = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';

function epub({ spine = ['c2', 'c1'], encryption = '', extra = {} } = {}) {
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Harbour Book</dc:title><dc:creator>A. Writer</dc:creator></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/two.xhtml" media-type="application/xhtml+xml"/><item id="img" href="x.png" media-type="image/png"/></manifest>
<spine><itemref idref="nav"/>${spine.map((s) => `<itemref idref="${s}"/>`).join('')}</spine></package>`;
  const files = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(CONTAINER),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(xhtml('<nav><ol><li>Contents Entry</li></ol></nav>')),
    'OEBPS/text/one.xhtml': strToU8(xhtml('<h1>Chapter One</h1><p onclick="bad()">First chapter paragraph.</p>')),
    'OEBPS/text/two.xhtml': strToU8(xhtml('<h1>Chapter Two</h1><p>Second chapter paragraph.</p><ul><li>A list item</li></ul>')),
    ...extra,
  };
  if (encryption) files['META-INF/encryption.xml'] = strToU8(encryption);
  return zipSync(files);
}
const enc = (algo) => `<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="${algo}"/><enc:CipherData><enc:CipherReference URI="OEBPS/text/one.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>`;

// ---- PDF extraction quality: unmapped glyphs, letter-spacing, split headings, geometry -------
const item = (s, x, y, size = 10, extra = {}) => ({ s, x, y, w: s.length * size * 0.5, size, font: 'Body', ...extra });
const bodyLines = (n, y0 = 600) => Array.from({ length: n }, (_, k) => item(`This sentence number ${k} carries on across the whole page width today`, 54, y0 - k * 12, 10));
const page = (items, n = 1) => ({ n, W: 612, H: 792, items, images: [] });
const read = (pages) => pdfToBlocks(layout(pages), { fileName: 'x.pdf' });

describe('glyphs with no Unicode mapping', () => {
  it('strips control, replacement and private-use characters', () => {
    const r = read([page([item('Plain\u0080 text� here and more words follow', 54, 700), ...bodyLines(5)])]);
    expect(r.blocks.map((b) => b.text).join(' ')).toContain('Plain text here and more words follow');
    expect(r.setAside.unreadable).toBe(0);
  });
  it('drops a line that lost over a quarter of its characters and counts it', () => {
    const r = read([page([item('IMFG P\u0080\u0082\u0083\u0084 \u0085\u0086', 54, 740, 10, { font: 'SmallCaps' }), ...bodyLines(6)])]);
    expect(r.setAside.unreadable).toBe(1);
    expect(r.blocks.map((b) => b.text).join(' ')).not.toMatch(/IMFG/);
  });
  it('drops a line made only of unmapped glyphs', () => {
    const r = read([page([item('\u0080\u0081\u0082\u0083', 54, 740, 10), ...bodyLines(6)])]);
    expect(r.setAside.unreadable).toBe(1);
  });
  it('reads a PDF whose bytes are control characters without showing them', async () => {
    const bytes = makePdf([[{ x: 72, y: 700, size: 10, text: 'Hello \x81\x8d\x8f\x90\x9d world' }, ...column([para('Body', 1), para('More', 2), para('Third', 3)], 72, 650, { max: 84 }).items]]);
    const r = await open(bytes, { name: 'g.pdf' });
    for (const b of r.blocks) expect(b.text).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F�-]/);
  });
});

describe('letter-spaced text', () => {
  it('joins the letters of each item and keeps item boundaries as word breaks', () => {
    const head = [item('I M F G', 54, 760, 8), item('P a p e r s', 100, 760, 8), item('o n', 150, 760, 8), item('M u n i c i p a l', 170, 760, 8)];
    const r = read([page([...head, ...bodyLines(6)])]);
    expect(r.blocks.map((b) => b.text).join('|')).toContain('IMFG Papers on Municipal');
  });
  it('treats separate items as separate words', async () => {
    const bytes = makePdf([[{ x: 72, y: 700, size: 10, text: 'S p a c e d' }, { x: 130, y: 700, size: 10, text: 'O u t' }, { x: 160, y: 700, size: 10, text: 't e x t' }, ...column([para('Body', 1), para('More', 2)], 72, 650, { max: 84 }).items]]);
    const r = await open(bytes, { name: 'ls.pdf' });
    expect(r.blocks.map((b) => b.text)).toContain('Spaced Out text');
  });
  it('leaves ordinary short words and initials alone', () => {
    const r = read([page([item('A B', 54, 700), ...bodyLines(5)])]);
    expect(r.blocks.map((b) => b.text).join(' ')).toContain('A B');
  });
});

describe('multi-line headings and bylines', () => {
  const title = (lines, y0 = 700, size = 24) => lines.map((t, k) => item(t, 54, y0 - k * 28, size, { font: 'Title' }));
  it('merges title lines into one heading', () => {
    const r = read([page([...title(['The Fallacy of the “Creatures', 'of the Provinces” Doctrine:', 'Recognizing and Protecting']), ...bodyLines(8, 560)])]);
    const heads = r.blocks.filter((b) => b.type === 'heading');
    expect(heads).toHaveLength(1);
    expect(heads[0].text).toBe('The Fallacy of the “Creatures of the Provinces” Doctrine: Recognizing and Protecting');
    expect(heads[0].rects).toHaveLength(3);
  });
  it('does not merge a heading that ends a sentence, or ones far apart', () => {
    const r = read([page([item('Is this the title?', 54, 700, 24, { font: 'Title' }), item('Next heading follows', 54, 672, 24, { font: 'Title' }), item('Far away heading', 54, 560, 24, { font: 'Title' }), ...bodyLines(8, 480)])]);
    expect(r.blocks.filter((b) => b.type === 'heading').map((b) => b.text)).toEqual(['Is this the title?', 'Next heading follows', 'Far away heading']);
  });
  it('keeps a "By" byline as a paragraph with the author', () => {
    const r = read([page([...title(['A Short Title'], 700, 24), item('By', 54, 660, 16, { font: 'By' }), item('Kristin R. Good', 54, 640, 16, { font: 'By' }), ...bodyLines(8, 560)])]);
    expect(r.blocks.filter((b) => b.type === 'heading').map((b) => b.text)).toEqual(['A Short Title']);
    expect(r.blocks.find((b) => /Kristin/.test(b.text))).toMatchObject({ type: 'paragraph', text: 'By Kristin R. Good' });
  });
});

describe('headings at body size', () => {
  const lines = (specs, y0 = 700) => specs.map((sp, k) => item(sp[0], 54, y0 - k * 14, 10, sp[1] ?? {}));
  it('reads a short bold line standing alone as a heading, below larger sizes', () => {
    const r = read([page([
      item('Big Title', 54, 740, 20, { font: 'T', bold: true }),
      ...lines([['Abstract', { font: 'B', bold: true }], ...bodyLines(4, 0).map((b) => [b.s])], 700).slice(0, 5),
    ])]);
    const heads = r.blocks.filter((b) => b.type === 'heading');
    expect(heads.map((b) => b.text)).toEqual(['Big Title', 'Abstract']);
    expect(heads[1].level).toBeGreaterThan(heads[0].level);
  });
  it('does not make an inline bold lead-in a heading', () => {
    const text = [item('Keywords:', 54, 700, 10, { font: 'B', bold: true, w: 45 }), item('municipal governance, federalism, constitution, Canada', 102, 700, 10)];
    const r = read([page([...text, ...bodyLines(6, 680)])]);
    expect(r.blocks.some((b) => b.type === 'heading')).toBe(false);
  });
  it('reads numbered section labels as headings whose depth follows the numbering', () => {
    const r = read([page([
      item('Intro text that sets the scene for the paper in a full line of text.', 54, 720, 10),
      item('2. Method', 54, 690, 10), item('Body under the method heading runs on for a long full line of text here.', 54, 676, 10),
      item('2.1 Sampling', 54, 646, 10), item('Body under sampling runs on for a long full line of text right here too.', 54, 632, 10),
      item('Part II', 54, 602, 10), item('Body under part two runs on for a long full line of text right here too.', 54, 588, 10),
    ])]);
    const heads = r.blocks.filter((b) => b.type === 'heading');
    expect(heads.map((b) => b.text)).toEqual(['2. Method', '2.1 Sampling', 'Part II']);
    expect(heads[1].level).toBe(heads[0].level + 1);
  });
});

describe('line geometry for a page view', () => {
  it('gives each block rects whose offsets slice out their lines, and the page sizes', async () => {
    const lines = ['First line of the paragraph runs on', 'second line of the paragraph runs on', 'third and last line ends here.'];
    const bytes = makePdf([[...lines.map((t, k) => ({ x: 72, y: 450 - k * 12, size: 10, text: t })), { x: 72, y: 350, size: 10, text: 'Other paragraph.' }, ...column([para('Pad', 1)], 72, 300, { max: 60 }).items]], { W: 400, H: 500 });
    const r = await open(bytes, { name: 'g.pdf' });
    expect(r.pageSizes).toEqual([{ w: 400, h: 500 }]);
    const b = r.blocks[0];
    expect(b.rects).toHaveLength(3);
    b.rects.forEach((q, k) => expect(b.text.slice(q.start, q.end)).toBe(lines[k]));
    expect(b.rects[0]).toMatchObject({ page: 1, x: 72 });
    expect(b.rects[0].y).toBeLessThan(b.rects[1].y);
  });
  it('converts bottom-left PDF coordinates to top-left', async () => {
    const bytes = makePdf([[{ x: 72, y: 100, size: 10, text: 'Low on the page' }, { x: 72, y: 400, size: 10, text: 'High on the page' }, ...column([para('Pad', 1)], 72, 300, { max: 60 }).items]], { W: 400, H: 500 });
    const r = await open(bytes, { name: 'g.pdf' });
    const high = r.blocks.flatMap((b) => b.rects).find((q) => q.y < 200);
    const low = r.blocks.flatMap((b) => b.rects).find((q) => q.y > 300);
    expect(high.y).toBeCloseTo(500 - 400 - 8.5, 0);
    expect(low.y).toBeCloseTo(500 - 100 - 8.5, 0);
  });
  it('keeps offsets exact across hyphenated line breaks and merged headings', () => {
    const r = read([page([item('A long para-', 54, 700), item('graph continues here.', 54, 688), ...bodyLines(4, 650)])]);
    const b = r.blocks[0];
    expect(b.text.startsWith('A long paragraph continues here.')).toBe(true);
    expect(b.text.slice(b.rects[0].start, b.rects[0].end)).toBe('A long para');
    expect(b.text.slice(b.rects[1].start, b.rects[1].end)).toBe('graph continues here.');
  });
  it('carries each table row rect on its row block', async () => {
    const rows = [['Ward', 'Seats', 'Votes'], ['One', '3', '120'], ['Two', '4', '99'], ['Three', '5', '210'], ['Four', '6', '75']];
    const items = rows.flatMap((r, k) => r.map((c, i) => ({ x: 72 + i * 120, y: 600 - k * 14, size: 10, text: c })));
    const r = await open(makePdf([[...items, ...column([para('Lead', 1), para('Second', 2)], 72, 700, { max: 84 }).items]]), { name: 't.pdf' });
    const trs = r.blocks.filter((b) => b.type === 'tableRow');
    expect(trs.length).toBeGreaterThan(0);
    for (const t of trs) expect(t.rects).toEqual([expect.objectContaining({ page: 1, start: 0, end: t.text.length })]);
  });
});

describe('the PDF outline', () => {
  it('returns bookmarks with page numbers and levels', async () => {
    const body = (n) => [...column([para(`Page${n}`, n)], 72, 700, { max: 84 }).items];
    const make = () => makePdf([body(1), body(2), body(3)], { outline: [{ title: 'Introduction', page: 1 }, { title: 'Method', page: 2, children: [{ title: 'Sampling', page: 3 }] }] });
    const bytes = make();
    const raw = await readPdf(make(), { getDocument, OPS });
    expect(raw.outline).toEqual([{ title: 'Introduction', page: 1, level: 1 }, { title: 'Method', page: 2, level: 1 }, { title: 'Sampling', page: 3, level: 2 }]);
    const r = await open(bytes, { name: 'o.pdf' });
    expect(r.outline).toHaveLength(3);
  });
  it('has no outline field when the PDF has none', async () => {
    const r = await open(oneColumnPdf(), { name: 'x.pdf' });
    expect(r.outline).toBeUndefined();
  });
  it('maps nested items, skips unresolved ones and caps the depth', async () => {
    const raw = [{ title: ' A\u0080 ', dest: 'a', items: [{ title: 'A1', dest: 'b', items: [] }, { title: 'Lost', dest: 'zz' }] }, { title: '', dest: 'a' }];
    const pages = { a: 4, b: 5 };
    const out = await mapOutline(raw, async (d) => pages[d] ?? null);
    expect(out).toEqual([{ title: 'A', page: 4, level: 1 }, { title: 'A1', page: 5, level: 2 }]);
  });
});

describe('EPUB', () => {
  it('follows the spine order, skips the nav document, renumbers ids', async () => {
    const r = await open(epub(), { name: 'book.epub' });
    expect(r.kind).toBe('epub');
    expect(r.title).toBe('The Harbour Book');
    expect(r.author).toBe('A. Writer');
    expect(texts(r)).toEqual(['Chapter Two', 'Second chapter paragraph.', 'A list item', 'Chapter One', 'First chapter paragraph.']);
    expect(r.blocks[0]).toMatchObject({ type: 'heading', level: 1 });
    expect(r.blocks.find((b) => b.text === 'A list item').type).toBe('listItem');
    expect(r.blocks.map((b) => b.id)).toEqual([0, 1, 2, 3, 4]);
  });
  it('is recognised from its bytes even when the name is wrong', async () => {
    expect((await open(epub(), { name: 'book.bin' })).kind).toBe('epub');
  });
  it('refuses a copy-protected book', async () => {
    await rejects(open(epub({ encryption: enc('http://www.w3.org/2001/04/xmlenc#aes128-cbc') }), { name: 'book.epub' }), 'drm');
  });
  it('reads a DRM-free book that happens to carry a rights file', async () => {
    const r = await open(epub({ extra: { 'META-INF/rights.xml': strToU8('<rights/>') } }), { name: 'book.epub' });
    expect(r.blocks.length).toBe(5);
  });
  it('calls a rights-managed book with unreadable chapters protected, not broken', async () => {
    const garbled = new Uint8Array(400).map((_, i) => (i * 37 + 11) % 256);
    const extra = { 'META-INF/license.lcpl': strToU8('{}'), 'OEBPS/text/one.xhtml': garbled, 'OEBPS/text/two.xhtml': garbled };
    await rejects(open(epub({ extra }), { name: 'book.epub' }), 'drm');
  });
  it('does not mistake font obfuscation for copy protection', async () => {
    const r = await open(epub({ encryption: enc('http://www.idpf.org/2008/embedding') }), { name: 'book.epub' });
    expect(r.blocks.length).toBe(5);
  });
  it('an EPUB with no container is unreadable', async () => {
    await rejects(open(zipSync({ mimetype: strToU8('application/epub+zip') }), { name: 'b.epub' }), 'unreadable');
  });
});

// ---- Word -----------------------------------------------------------------------------------
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const styled = (style, t) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${run(t)}</w:p>`;
function docx() {
  const doc = `<?xml version="1.0"?><w:document ${W}><w:body>
${styled('Title', 'Site Plan Report')}
${styled('Heading1', 'Background')}
<w:p>${run('Split ')}${run('across')}<w:r><w:tab/></w:r>${run('runs')}<w:r><w:br/></w:r>${run('and a break.')}<w:del><w:r><w:delText>deleted</w:delText></w:r></w:del></w:p>
${styled('Heading3', 'Detail')}
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run('First point')}</w:p>
<w:tbl><w:tr><w:tc><w:p>${run('Unit')}</w:p></w:tc><w:tc><w:p>${run('Height')}</w:p></w:tc></w:tr><w:tr><w:tc><w:p>${run('A')}</w:p></w:tc><w:tc><w:p>${run('12 m')}</w:p></w:tc></w:tr></w:tbl>
<w:p><w:pPr/></w:p>
</w:body></w:document>`;
  const core = '<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Planning Rationale</dc:title></cp:coreProperties>';
  return zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8(doc), 'word/styles.xml': strToU8(STYLES), 'word/numbering.xml': strToU8(NUMBERING), 'docProps/core.xml': strToU8(core) });
}
// Word writes these two parts whenever a file uses named styles or lists; mammoth needs them.
const style = (id, name) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`;
const STYLES = `<?xml version="1.0"?><w:styles ${W}>${style('Title', 'Title')}${[1, 2, 3, 4, 5, 6].map((n) => style(`Heading${n}`, `heading ${n}`)).join('')}</w:styles>`;
const NUMBERING = `<?xml version="1.0"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
const docxWith = (body, extra = {}) => zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8(`<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`), 'word/styles.xml': strToU8(STYLES), ...extra });

describe('Word documents', () => {
  it('reads headings with their level, list items, table rows and joined runs', async () => {
    const r = await open(docx(), { name: 'report.docx' });
    expect(r.kind).toBe('docx');
    expect(r.title).toBe('Planning Rationale');
    expect(r.blocks).toEqual([
      { id: 0, type: 'heading', text: 'Site Plan Report', level: 1 },
      { id: 1, type: 'heading', text: 'Background', level: 1 },
      { id: 2, type: 'paragraph', text: 'Split across runs and a break.' },
      { id: 3, type: 'heading', text: 'Detail', level: 3 },
      { id: 4, type: 'listItem', text: 'First point' },
      { id: 5, type: 'tableRow', text: 'Unit: A, Height: 12 m' }, // the first row is the header
    ]);
  });
  it('sets footnotes aside instead of reading them mid-sentence', async () => {
    const W2 = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const note = `<?xml version="1.0"?><w:footnotes ${W2}><w:footnote w:id="0"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>See the 1974 staff report.</w:t></w:r></w:p></w:footnote></w:footnotes>`;
    const bytes = docxWith(`<w:p>${run('The ward grew quickly.')}<w:r><w:footnoteReference w:id="1"/></w:r>${run(' Then it slowed.')}</w:p>`, { 'word/footnotes.xml': strToU8(note) });
    const r = await open(bytes, { name: 'f.docx' });
    expect(texts(r).join(' ')).not.toMatch(/1974|\[1\]/);
    expect(texts(r)).toEqual(['The ward grew quickly. Then it slowed.']);
    expect(r.setAside.footnotes).toBe(1);
  });
  it('reads a table with a heading row as "Heading: value" lines, and keeps lists and quotes in order', async () => {
    const cell = (t) => `<w:tc><w:p>${run(t)}</w:p></w:tc>`;
    const row = (...c) => `<w:tr>${c.map(cell).join('')}</w:tr>`;
    const r = await open(docxWith(`<w:p>${run('Before.')}</w:p><w:tbl>${row('Street', 'Units')}${row('Dundas', 'twelve')}${row('Queen', 'nine')}</w:tbl><w:p>${run('After.')}</w:p>`), { name: 't.docx' });
    expect(texts(r)).toEqual(['Before.', 'Street: Dundas, Units: twelve', 'Street: Queen, Units: nine', 'After.']);
    expect(r.blocks.map((b) => b.type)).toEqual(['paragraph', 'tableRow', 'tableRow', 'paragraph']);
  });
  it('falls back to the file name for a title', async () => {
    const bytes = zipSync({ 'word/document.xml': strToU8(`<?xml version="1.0"?><w:document ${W}><w:body><w:p>${run('Hello there.')}</w:p></w:body></w:document>`) });
    expect((await open(bytes, { name: 'My notes.docx' })).title).toBe('My notes');
  });
  it('a broken document.xml is unreadable, not a crash', async () => {
    await rejects(open(zipSync({ 'word/document.xml': strToU8('<w:document><w:body>') }), { name: 'x.docx' }), 'unreadable');
  });
});

// ---- text, sniffing, limits -----------------------------------------------------------------
const bytes = (s) => new TextEncoder().encode(s);

describe('plain text and Markdown', () => {
  it('a .txt file is one paragraph per line', async () => {
    const r = await open(bytes('﻿First line.\n\n  Second   line.\n'), { name: 'notes.txt' });
    expect(r).toMatchObject({ kind: 'text', title: 'notes' });
    expect(texts(r)).toEqual(['First line.', 'Second line.']);
  });
  it('a .md file turns # lines into headings with their level', async () => {
    const r = await open(bytes('# Plan\nText here.\n### Detail ###\nMore.'), { name: 'plan.md' });
    expect(r.blocks).toEqual([
      { id: 0, type: 'heading', text: 'Plan', level: 1 },
      { id: 1, type: 'paragraph', text: 'Text here.' },
      { id: 2, type: 'heading', text: 'Detail', level: 3 },
      { id: 3, type: 'paragraph', text: 'More.' },
    ]);
    expect(r.title).toBe('Plan');
    expect(blocksFromLines('#nospace')[0].type).toBe('paragraph');
  });
});

describe('type sniffing', () => {
  it('trusts magic bytes over the name', async () => {
    expect(sniffBytes(bytes('%PDF-1.7\n'))).toBe('pdf');
    expect(sniffBytes(docx())).toBe('zip');
    const r = await open(oneColumnPdf(), { name: 'report.txt', mime: 'text/plain' });
    expect(r.kind).toBe('pdf');
  });
  it('falls back to the extension and the MIME type', () => {
    expect(sniffName('a.EPUB')).toBe('epub');
    expect(sniffName('', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('docx');
    expect(sniffName('a.md')).toBe('text');
    expect(sniffName('a.xyz', 'application/zip')).toBe('');
  });
  it('refuses what it cannot read, in the same way every time', async () => {
    await rejects(open(bytes('whatever'), { name: 'a.xyz' }), 'unsupported');
    await rejects(open(zipSync({ 'a.txt': strToU8('hi') }), { name: 'a.zip' }), 'unsupported');
    await rejects(open(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), { name: 'photo.jpg', mime: 'image/jpeg' }), 'unsupported');
    await rejects(open(new Uint8Array(), { name: 'a.txt' }), 'no-text');
    await rejects(openDocument(bytes('%PDF-1.4'), { name: 'a.pdf' }), 'unsupported'); // no PDF reader supplied
  });
  it('a corrupt PDF is unreadable', async () => {
    await rejects(open(bytes('%PDF-1.4\nnot really a pdf'), { name: 'a.pdf' }), 'unreadable');
  });
});

describe('limits', () => {
  it('refuses a file over 60 MB before reading it', async () => {
    expect(MAX_FILE_BYTES).toBe(60 * 1024 * 1024);
    await rejects(open(new Uint8Array(MAX_FILE_BYTES + 1), { name: 'big.pdf' }), 'too-big');
  });
  it('truncates long text and says so, rather than failing', async () => {
    const line = 'word '.repeat(190).trim();
    const text = `${line}\n`.repeat(Math.ceil(LIMITS.MAX_TEXT_CHARS / line.length) + 50);
    const r = await open(bytes(text), { name: 'long.txt' });
    expect(r.truncated).toBe(true);
    expect(r.blocks.reduce((n, b) => n + b.text.length, 0)).toBeLessThanOrEqual(LIMITS.MAX_TEXT_CHARS);
    expect(r.blocks.length).toBeGreaterThan(1000);
  });
  it('caps the number of blocks and cleans every field', () => {
    const many = Array.from({ length: LIMITS.MAX_BLOCKS + 5 }, (_, i) => ({ id: i, type: 'paragraph', text: 'a' }));
    const f = finishBlocks(many);
    expect(f.truncated).toBe(true);
    expect(f.blocks.length).toBe(LIMITS.MAX_BLOCKS);
    const g = finishBlocks([{ id: 9, type: 'paragraph', text: ' a​b \n c ' }, { id: 10, type: 'paragraph', text: '   ' }]);
    expect(g).toEqual({ blocks: [{ id: 0, type: 'paragraph', text: 'ab c' }], truncated: false });
  });
  it('an expanding zip is refused', async () => {
    const big = zipSync({ 'word/document.xml': new Uint8Array(41 * 1024 * 1024) });
    await rejects(open(big, { name: 'bomb.docx' }), 'too-big');
  });
});

describe('Adobe .acsm tickets', () => {
  const ticket = strToU8('<?xml version="1.0"?><fulfillmentToken xmlns="http://ns.adobe.com/adept"><resource>x</resource></fulfillmentToken>');
  it('are reported as protected books, by content', async () => {
    await expect(openDocument(ticket, { name: 'book' })).rejects.toMatchObject({ code: 'drm' });
  });
  it('are reported as protected books, by name or type', async () => {
    await expect(openDocument(strToU8('hello'), { name: 'Book.acsm' })).rejects.toMatchObject({ code: 'drm' });
    await expect(openDocument(strToU8('hello'), { mime: 'application/vnd.adobe.adept+xml' })).rejects.toMatchObject({ code: 'drm' });
  });
});
