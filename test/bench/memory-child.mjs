// SPDX-License-Identifier: GPL-3.0-or-later
// One open in a fresh process, so the peak resident set size (maxRSS) belongs to that open alone.
// Usage: node --expose-gc memory-child.mjs <kind> <size>   prints one JSON line.
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { JSDOM } from 'jsdom';
import { openDocument } from '../../src/documents/index.js';
import { readPdf } from '../../src/documents/pdf.js';
import { buildDocument } from '../../src/playback/document-model.js';
import { prose, docx, epub, paragraphs } from './lib.mjs';
import { pdfPages } from '../robust/corpus.mjs';

const w = new JSDOM('<!doctype html><body></body>', { url: 'https://localhost/' }).window;
for (const k of Object.getOwnPropertyNames(w)) if (!k.startsWith('_') && !(k in globalThis)) { try { globalThis[k] = w[k]; } catch { /* read-only */ } }
globalThis.window = globalThis; globalThis.document = w.document;

const [kind, sizeArg] = process.argv.slice(2);
const size = Number(sizeArg);
const MAKE = {
  text: () => ({ bytes: new TextEncoder().encode(prose(size)), name: 'a.txt' }),
  docx: () => ({ bytes: docx(paragraphs(size)), name: 'a.docx' }),
  epub: () => ({ bytes: epub(Array.from({ length: Math.max(1, Math.round(size / 40_000)) }, (_, i) => paragraphs(40_000).map((p) => `<p>${p}</p>`).join(''))), name: 'a.epub' }),
  pdf: () => ({ bytes: pdfPages(size), name: 'a.pdf' }),
};
const { bytes, name } = MAKE[kind]();
const fileKB = Math.round(bytes.length / 1024); // before the open: the PDF reader takes the buffer
global.gc();
const base = process.resourceUsage().maxRSS;
const d = await openDocument(bytes, { name, readPdf: (b, p) => readPdf(b, { getDocument, OPS }, p) });
buildDocument(d.blocks);
global.gc();
console.log(JSON.stringify({ kind, size, fileKB, baseRssMB: +(base / 1024).toFixed(0), peakRssMB: +(process.resourceUsage().maxRSS / 1024).toFixed(0), heapMB: +(process.memoryUsage().heapUsed / 2 ** 20).toFixed(1), blocks: d.blocks.length }));
