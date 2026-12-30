// SPDX-License-Identifier: GPL-3.0-or-later
// Benchmarks: text pipeline throughput, document parsing, search, library list, browser startup, memory per open.
// Results go to test/bench/results/latest.json and latest.md (a markdown table). Compare with a baseline using
// scripts/bench-compare.mjs. Run: npm run bench   (options: --quick, --no-browser, --only <substring>)
import { JSDOM } from 'jsdom';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { measure, prose, docx, epub, paragraphs, writeResults, stats, HERE } from './lib.mjs';

const argv = process.argv.slice(2);
const QUICK = argv.includes('--quick');
const NO_BROWSER = argv.includes('--no-browser');
const ONLY = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : '';
const want = (s) => !ONLY || s.toLowerCase().includes(ONLY.toLowerCase());
const it = (n) => (QUICK ? Math.max(3, Math.floor(n / 4)) : n);

// The document readers need a DOM (DOMParser): borrow jsdom's, as the hostile corpus runner does.
const w = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://localhost/' }).window;
for (const k of Object.getOwnPropertyNames(w)) if (!k.startsWith('_') && !(k in globalThis)) { try { globalThis[k] = w[k]; } catch { /* read-only */ } }
globalThis.window = globalThis;
globalThis.document = w.document;

const { splitSentences } = await import('../../src/playback/sentences.js');
const { splitToLimit } = await import('../../src/playback/chunker.js');
const { decodeText, openDocument } = await import('../../src/documents/index.js');
const { textBlocks } = await import('../../src/extractor/blocks.js');
const { buildDocument } = await import('../../src/playback/document-model.js');
const { findInDocument } = await import('../../mobile/web/lib/search.js');
const { readPdf } = await import('../../src/documents/pdf.js');
const { extractPages } = await import('../../src/documents/pdf-extract.js');
const { layout } = await import('../../src/documents/pdf-layout.js');
const { applySelection, stateCounts, shelfStats } = await import('../../mobile/web/lib/library-filter.js');
const { pdfPages } = await import('../robust/corpus.mjs');
const { compileRules, applyPronunciations } = await import('../../src/pronunciation/dictionary.js');

let _s, _b;
const rows = [];
const add = async (group, name, fn, o = {}) => {
  if (!want(`${group} ${name}`)) return;
  process.stderr.write(`  ${group}: ${name}\n`);
  rows.push(await measure(name, fn, { group, iterations: it(o.iterations ?? 15), warmup: o.warmup ?? 2, ...o }));
};

// ---- 1. text pipeline -------------------------------------------------------------------------------------------
const TEXT_1MB = prose(1_000_000);
const TEXT_100K = prose(100_000);
const bytes1MB = new TextEncoder().encode(TEXT_1MB);
await add('Text pipeline', 'Sentence splitting, 1 MB prose', () => splitSentences(TEXT_1MB), { size: 1_000_000, iterations: 12 });
await add('Text pipeline', 'Sentence splitting, 100 KB prose', () => splitSentences(TEXT_100K), { size: 100_000, iterations: 30 });
await add('Text pipeline', 'Chunker splitToLimit (limit 200), 1 MB one string', () => splitToLimit(TEXT_1MB, 200), { size: 1_000_000, iterations: 12 });
await add('Text pipeline', 'Chunker per sentence (limit 40, forces splits), 1 MB', () => { for (const s of sentences1MB()) splitToLimit(s, 40); }, { size: 1_000_000, iterations: 8 });
await add('Text pipeline', 'Text decode (UTF-8), 1 MB', () => decodeText(bytes1MB), { size: 1_000_000, iterations: 25 });
await add('Text pipeline', 'Pasted text to blocks (textBlocks), 1 MB', () => textBlocks(TEXT_1MB), { size: 1_000_000, iterations: 10 });
await add('Text pipeline', 'buildDocument (blocks to sentences), 1 MB', () => buildDocument(BLOCKS_1MB()), { size: 1_000_000, iterations: 8 });
// rules.js imports the packs as JSON modules (fine for the bundler, not for plain Node), so read them here.
const PACKS = join(HERE, '../../src/pronunciation/packs');
const allPacks = compileRules(readdirSync(PACKS).filter((f) => f.endsWith('.json')).map((f) => { const j = JSON.parse(readFileSync(join(PACKS, f), 'utf8')); return j.entries ?? j; }));
await add('Text pipeline', 'Pronunciation rules (all packs), 100 KB', () => applyPronunciations(TEXT_100K, allPacks), { size: 100_000, iterations: 20 });
function sentences1MB() { return (_s ??= splitSentences(TEXT_1MB).map((s) => TEXT_1MB.slice(s.start, s.end))); }
function BLOCKS_1MB() { return (_b ??= textBlocks(TEXT_1MB).blocks); }

// ---- 2. search --------------------------------------------------------------------------------------------------
if (want('Search')) {
  const doc = buildDocument(BLOCKS_1MB());
  await add('Search over a 1 MB document', 'Common word (capped at 500 hits)', () => findInDocument(doc, 'council'), { iterations: 25 });
  await add('Search over a 1 MB document', 'Rare phrase (no hits, full scan)', () => findInDocument(doc, 'zzz not here'), { iterations: 25 });
  await add('Search over a 1 MB document', 'Accented query (folding)', () => findInDocument(doc, 'caf\u00e9'), { iterations: 25 });
}

// ---- 3. library list --------------------------------------------------------------------------------------------
if (want('Library')) {
  const items = Array.from({ length: 2000 }, (_, i) => ({ id: `i${i}`, kind: ['text', 'url', 'document'][i % 3], title: `Item ${i}`, position: i % 7 === 0 ? 40 : 0, sentences: 400, openedAt: i, addedAt: i, pages: i % 5 === 0 ? 120 : undefined, cover: i % 4 === 0 ? 'data:image/jpeg;base64,AA' : '' }));
  const recs = new Map(items.map((x, i) => [x.id, { state: i % 11 === 0 ? 'finished' : i % 13 === 0 ? 'unread' : undefined, collections: i % 3 === 0 ? ['a'] : i % 5 === 0 ? ['b', 'a'] : [] }]));
  const recOf = (x) => recs.get(x.id) ?? null;
  await add('Library list, 2,000 items', 'Filter by reading state', () => applySelection(items, { scope: 'all', shelf: '', state: 'reading' }, recOf), { iterations: 60 });
  await add('Library list, 2,000 items', 'Counts per state', () => stateCounts(items, recOf), { iterations: 60 });
  await add('Library list, 2,000 items', 'Shelf statistics (2 shelves)', () => shelfStats(items, [{ id: 'a' }, { id: 'b' }], recOf), { iterations: 60 });
}

// ---- 4. documents: parse time against size -----------------------------------------------------------------------
const open = (b, name, o = {}) => openDocument(b, { name, ...o });
const sizes = QUICK ? [100_000, 1_000_000] : [100_000, 1_000_000, 5_000_000];
for (const s of sizes) {
  const label = s >= 1_000_000 ? `${s / 1_000_000} MB` : `${s / 1000} KB`;
  const d = docx(paragraphs(s));
  const e = epub(Array.from({ length: Math.max(1, Math.round(s / 40_000)) }, () => paragraphs(40_000).map((p) => `<p>${p}</p>`).join('')));
  await add('Document open (parse to blocks)', `DOCX, ${label} of text (file ${(d.length / 1024).toFixed(0)} KB)`, () => open(d, 'a.docx'), { size: s, iterations: s > 1e6 ? 5 : 10 });
  await add('Document open (parse to blocks)', `EPUB, ${label} of text (file ${(e.length / 1024).toFixed(0)} KB)`, () => open(e, 'a.epub'), { size: s, iterations: s > 1e6 ? 5 : 10 });
  await add('Document open (parse to blocks)', `Plain text, ${label}`, () => open(new TextEncoder().encode(prose(s)), 'a.txt'), { size: s, iterations: 10 });
}

// ---- 5. PDF: text extraction and layout ordering ------------------------------------------------------------------
for (const pages of QUICK ? [10, 100] : [10, 100, 300]) {
  const pdf = pdfPages(pages);
  const group = `PDF, ${pages} generated pages (${(pdf.length / 1024).toFixed(0)} KB, 30 lines per page)`;
  const iterations = pages >= 300 ? 3 : pages >= 100 ? 5 : 10;
  if (want(`PDF ${pages}`) || want('PDF')) {
    // Extract once to a raw page list so layout ordering is timed alone.
    const task0 = getDocument({ data: pdf.slice(), isEvalSupported: false, verbosity: 0 });
    const raw = await extractPages(await task0.promise, { OPS });
    await task0.destroy();
    await add(group, 'Text extraction (PDF.js)', async () => { const t = getDocument({ data: pdf.slice(), isEvalSupported: false, verbosity: 0 }); await extractPages(await t.promise, { OPS }); await t.destroy(); }, { iterations, warmup: 1 });
    await add(group, 'Layout and reading order', () => layout(raw), { iterations: iterations * 2, warmup: 1 });
    await add(group, 'Whole open (extract + layout + blocks)', () => open(pdf.slice(), 'a.pdf', { readPdf: (b, p) => readPdf(b, { getDocument, OPS }, p) }), { iterations, warmup: 1 });
  }
}

// ---- 6. memory peak per open (separate process per document) ------------------------------------------------------
let memory = [];
if (want('Memory')) {
  const cases = [['text', 1_000_000, 'Text 1 MB'], ['text', 20_000_000, 'Text 20 MB'], ['docx', 1_000_000, 'DOCX 1 MB of text'], ['epub', 5_000_000, 'EPUB 5 MB of text'], ['pdf', 100, 'PDF 100 pages'], ['pdf', 300, 'PDF 300 pages']];
  for (const [kind, size, name] of cases) {
    process.stderr.write(`  memory: ${name}\n`);
    const peaks = [];
    let last;
    for (let k = 0; k < (QUICK ? 1 : 3); k++) {
      last = JSON.parse(execFileSync(process.execPath, ['--expose-gc', join(HERE, 'memory-child.mjs'), kind, String(size)], { encoding: 'utf8', timeout: 240_000 }).trim().split('\n').pop());
      peaks.push(last.peakRssMB);
    }
    memory.push({ name, sizeKB: last.fileKB, peakRssMB: stats(peaks).median, heapMB: last.heapMB, baseRssMB: last.baseRssMB });
  }
}

// ---- 7. browser: startup to first paint, CPU throttled 4x ---------------------------------------------------------
let browserRows = [];
if (!NO_BROWSER && want('Startup')) {
  const { serve, launch } = await import('../robust/lib.mjs');
  const { url, close } = await serve();
  const browser = await launch();
  const N = QUICK ? 5 : 15;
  async function startup(seedItems) {
    const paint = [], ready = [];
    for (let i = 0; i < N + 1; i++) {
      const ctx = await browser.newContext({ viewport: { width: 400, height: 800 }, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      if (seedItems) await page.addInitScript(seedHistory, seedItems);
      await page.addInitScript(() => { window.__paint = {}; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__paint[e.name] = e.startTime; }).observe({ type: 'paint', buffered: true }); });
      const t0 = Date.now();
      await page.goto(url, { waitUntil: 'commit' });
      await page.waitForFunction(() => document.querySelector('#app .screen') && window.__paint['first-contentful-paint'] !== undefined, null, { timeout: 60000 });
      const t = await page.evaluate(() => ({ fcp: window.__paint['first-contentful-paint'], fp: window.__paint['first-paint'], nav: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd }));
      const ms = Date.now() - t0;
      if (i > 0) { paint.push(t.fcp); ready.push(ms); } // the first run warms the disk cache and the browser: dropped
      await ctx.close();
    }
    return { paint, ready };
  }
  async function seedHistory(n) {
    // Runs in the page before any script: fills the library database with n small items (as a backup restore would).
    const open = indexedDB.open('lector-history', 1);
    await new Promise((res) => { open.onupgradeneeded = () => { if (!open.result.objectStoreNames.contains('items')) open.result.createObjectStore('items', { keyPath: 'id' }); }; open.onsuccess = () => { const tx = open.result.transaction('items', 'readwrite'); const st = tx.objectStore('items'); for (let i = 0; i < n; i++) st.put({ id: `seed${i}`, kind: ['text', 'url', 'document'][i % 3], url: '', title: `Seeded item ${i}`, source: '', blocks: [{ id: 0, type: 'paragraph', text: `Seeded text ${i}. Another sentence.` }], position: 0, sentences: 2, addedAt: i, openedAt: i }); tx.oncomplete = () => { open.result.close(); res(); }; }; open.onerror = res; });
  }
  for (const [name, seed] of [['Empty library', 0], ['Library of 2,000 items', 2000]]) {
    process.stderr.write(`  startup: ${name}\n`);
    const { paint, ready } = await startup(seed);
    for (const [label, s] of [['first contentful paint', paint], ['app screen ready (wall clock)', ready]]) {
      const st = stats(s);
      browserRows.push({ group: 'Browser startup (Chromium, CPU throttled 4x)', name: `${name}: ${label}`, ...Object.fromEntries(Object.entries(st).map(([k, v]) => [k, k === 'n' ? v : +v.toFixed(1)])), note: '' });
    }
  }
  await browser.close();
  await close();
  rows.push(...browserRows);
}

const json = writeResults(rows, { memory, quick: QUICK });
console.log(`\nWrote test/bench/results/latest.json and latest.md (${rows.length} benchmarks, ${memory.length} memory cases).`);
void json;
