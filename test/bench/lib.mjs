// SPDX-License-Identifier: GPL-3.0-or-later
// Shared pieces of the benchmark suite: statistics, machine description, deterministic document generators,
// and the result writers (JSON and a markdown table).
import { Bench } from 'tinybench';
import os from 'node:os';
import { zipSync } from 'fflate';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const RESULTS = join(HERE, 'results');
export const enc = (s) => new TextEncoder().encode(s);

// ---- statistics ---------------------------------------------------------------------------------------------------
export function stats(samples) {
  const a = [...samples].sort((x, y) => x - y);
  const n = a.length;
  const q = (p) => a[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))];
  const mean = a.reduce((s, x) => s + x, 0) / n;
  const sd = n > 1 ? Math.sqrt(a.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, median: q(0.5), p95: q(0.95), mean, sd, min: a[0], max: a[n - 1] };
}

export function machine() {
  const cpus = os.cpus();
  return { cpu: cpus[0]?.model?.trim() ?? 'unknown', cores: cpus.length, memGB: +(os.totalmem() / 2 ** 30).toFixed(1), os: `${os.type()} ${os.release()}`, node: process.version, date: new Date().toISOString() };
}

/**
 * Runs `fn` with tinybench and returns the statistics in milliseconds.
 * @param {string} name
 * @param {() => any} fn
 * @param {{iterations?: number, warmup?: number, size?: number, unit?: string}} o
 *   size: bytes (or units) processed per call, to report throughput.
 */
export async function measure(name, fn, { iterations = 15, warmup = 3, size = 0, unit = 'MB/s', group = '', note = '' } = {}) {
  const bench = new Bench({ time: 0, iterations, warmupIterations: warmup, warmupTime: 0, retainSamples: true });
  bench.add(name, fn);
  await bench.run();
  const r = bench.tasks[0].result;
  if (r.state !== 'completed') throw new Error(`${name}: ${r.state} ${r.error?.message ?? ''}`);
  const s = stats(r.latency.samples);
  const row = { group, name, ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, k === 'n' ? v : +v.toFixed(3)])), note };
  if (size) {
    row.throughput = +(size / 1e6 / (s.median / 1000)).toFixed(2);
    row.unit = unit;
  }
  return row;
}

// ---- generators (deterministic; nothing copyrighted) --------------------------------------------------------------
const WORDS = 'the council reviewed waterfront plan harbour staff report spring committee budget transit street housing policy zoning permit review cycling bridge river library school heritage district'.split(' ');
export function prose(bytes, seed = 1) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let out = '';
  while (out.length < bytes) {
    const n = 8 + Math.floor(rnd() * 14);
    const words = Array.from({ length: n }, () => WORDS[Math.floor(rnd() * WORDS.length)]);
    words[0] = words[0][0].toUpperCase() + words[0].slice(1);
    out += `${words.join(' ')}${rnd() < 0.08 ? '?' : '.'} ${rnd() < 0.12 ? 'Dr. Smith said so. ' : ''}${rnd() < 0.1 ? '\n\n' : ''}`;
  }
  return out.slice(0, bytes);
}

export function docx(paragraphs) {
  const body = paragraphs.map((t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`).join('');
  return zipSync({
    '[Content_Types].xml': enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': enc(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  });
}

export function epub(chapters) {
  return zipSync({
    mimetype: [enc('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': enc('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OEBPS/content.opf': enc(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:1</dc:identifier><dc:title>Bench</dc:title><dc:creator>Nobody</dc:creator><dc:language>en</dc:language></metadata><manifest>${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`),
    ...Object.fromEntries(chapters.map((x, i) => [`OEBPS/c${i}.xhtml`, enc(`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><h1>Chapter ${i + 1}</h1>${x}</body></html>`)])),
  });
}

/** An EPUB or DOCX of about `bytes` of text, in paragraphs of ~600 characters. */
export function paragraphs(bytes) {
  const text = prose(bytes);
  const out = [];
  for (let i = 0; i < text.length; i += 600) out.push(text.slice(i, i + 600).replace(/\s+/g, ' ').replace(/[<>&]/g, ''));
  return out;
}

export function toMarkdown(rows, machineInfo) {
  const f = (n) => (n === undefined ? '' : n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2));
  const lines = [`Machine: ${machineInfo.cpu}, ${machineInfo.cores} cores, ${machineInfo.memGB} GB, ${machineInfo.os}, Node ${machineInfo.node}. Generated ${machineInfo.date}.`, ''];
  let group = null;
  for (const r of rows) {
    if (r.group !== group) {
      group = r.group;
      lines.push('', `### ${group}`, '', '| Benchmark | Median (ms) | p95 (ms) | Std dev (ms) | Runs | Throughput |', '|---|---:|---:|---:|---:|---:|');
    }
    lines.push(`| ${r.name} | ${f(r.median)} | ${f(r.p95)} | ${f(r.sd)} | ${r.n} | ${r.throughput !== undefined ? `${f(r.throughput)} ${r.unit}` : ''}${r.note ? ` ${r.note}` : ''} |`);
  }
  return `${lines.join('\n')}\n`;
}

export function writeResults(rows, extra = {}) {
  mkdirSync(RESULTS, { recursive: true });
  const m = machine();
  const json = { machine: m, rows, ...extra };
  writeFileSync(join(RESULTS, 'latest.json'), `${JSON.stringify(json, null, 2)}\n`);
  writeFileSync(join(RESULTS, 'latest.md'), toMarkdown(rows, m) + (extra.memory ? memoryTable(extra.memory) : ''));
  return json;
}

function memoryTable(mem) {
  return `\n### Memory peak per open (separate process per file, peak RSS)\n\n| Document | File size | Peak RSS (MB) | Before the open (MB) | Added by the open (MB) | JS heap after (MB) |\n|---|---:|---:|---:|---:|---:|\n${mem.map((m) => `| ${m.name} | ${m.sizeKB} KB | ${m.peakRssMB} | ${m.baseRssMB} | ${m.peakRssMB - m.baseRssMB} | ${m.heapMB} |`).join('\n')}\n\nThe "before" figure includes Node, the DOM shim and PDF.js, so it is higher than the phone's WebView; read the "added" column.\n`;
}
