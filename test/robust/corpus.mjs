// SPDX-License-Identifier: GPL-3.0-or-later
// Generated documents for the browser guards. Nothing here is a real document and nothing is saved to disk:
// every file is built in memory by code, so no copyrighted text is ever committed.
import { zipSync } from 'fflate';
import { makePdf } from '../fixtures/make-pdf.js';

const enc = (s) => new TextEncoder().encode(s);
const SENT = 'The committee reviewed the waterfront plan and asked staff to report back in the spring. ';
const XHTML = (body) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;

export const pdfPages = (n, title = `Generated ${n} pages`) => makePdf(
  Array.from({ length: n }, (_, p) => [
    { x: 72, y: 740, size: 20, bold: true, text: `Page ${p + 1} heading` },
    ...Array.from({ length: 30 }, (_, l) => ({ x: 72, y: 710 - l * 14, size: 11, text: `Line ${l + 1} of page ${p + 1} carries a sentence that is long enough to read aloud without trouble.` })),
  ]),
  { title },
);

function epub(chapters) {
  const names = Object.keys(chapters);
  return zipSync({
    mimetype: [enc('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': enc('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OEBPS/content.opf': enc(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:1</dc:identifier><dc:title>Generated book</dc:title><dc:creator>Nobody</dc:creator><dc:language>en</dc:language></metadata><manifest>${names.map((n, i) => `<item id="c${i}" href="${n}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${names.map((n, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`),
    ...Object.fromEntries(Object.entries(chapters).map(([n, x]) => [`OEBPS/${n}`, enc(x)])),
  });
}

function docx(body) {
  return zipSync({
    '[Content_Types].xml': enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': enc(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  });
}
const wp = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;

/**
 * Each entry: name, mime, bytes (made on demand so a run holds one at a time), budgetMs to open, and `ok`:
 * true = must open and be readable, false = must end in a plain error, 'either' = opening or a plain error are both fine.
 */
export const CORPUS = [
  { name: 'big-text.txt', mime: 'text/plain', ok: true, budgetMs: 20000, make: () => enc(SENT.repeat(Math.ceil(2_000_000 / SENT.length))) },
  { name: 'one-giant-paragraph.txt', mime: 'text/plain', ok: true, budgetMs: 20000, make: () => enc(`${'word '.repeat(150_000)}end.`) },
  { name: 'one-megabyte-word.txt', mime: 'text/plain', ok: 'either', budgetMs: 20000, make: () => enc('a'.repeat(1_000_000)) },
  { name: 'no-punctuation.txt', mime: 'text/plain', ok: true, budgetMs: 20000, make: () => enc('lorem ipsum dolor sit amet '.repeat(40_000)) },
  { name: 'many-short-lines.txt', mime: 'text/plain', ok: true, budgetMs: 20000, make: () => enc(Array.from({ length: 60_000 }, (_, i) => `Line ${i}.`).join('\n')) },
  { name: 'rtl-and-emoji.txt', mime: 'text/plain', ok: true, budgetMs: 10000, make: () => enc(`${'مرحبا بالعالم. \u{1F600}\u{1F680} Hello there. ‮ reversed ‬. '.repeat(500)}`) },
  { name: 'control-chars.txt', mime: 'text/plain', ok: 'either', budgetMs: 10000, make: () => enc(`${'A line.\u0000\u0007\u001b[31m ﻿​  Another one.\r\r\n'.repeat(2000)}`) },
  { name: 'markdown-heading-flood.md', mime: 'text/markdown', ok: true, budgetMs: 20000, make: () => enc(Array.from({ length: 20_000 }, (_, i) => `## Heading ${i}\n\nBody for section ${i}. It has two sentences.\n`).join('\n')) },
  { name: 'many-page.pdf', mime: 'application/pdf', ok: true, budgetMs: 40000, make: () => pdfPages(300) },
  { name: 'one-page.pdf', mime: 'application/pdf', ok: true, budgetMs: 10000, make: () => pdfPages(1) },
  { name: 'not-a-pdf.pdf', mime: 'application/pdf', ok: false, budgetMs: 10000, make: () => enc('%PDF-1.4\nthis is not really a pdf\n%%EOF') },
  { name: 'truncated.pdf', mime: 'application/pdf', ok: 'either', budgetMs: 15000, make: () => pdfPages(20).subarray(0, 900) },
  { name: 'deep-nesting.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ok: 'either', budgetMs: 20000, make: () => docx(`${'<w:tbl><w:tr><w:tc>'.repeat(60)}${wp('Deep in a table.')}${'</w:tc></w:tr></w:tbl>'.repeat(60)}${wp('After the tables.')}`) },
  { name: 'many-paragraphs.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ok: true, budgetMs: 25000, make: () => docx(Array.from({ length: 30_000 }, (_, i) => wp(`Paragraph ${i}. Two short sentences.`)).join('')) },
  { name: 'many-chapters.epub', mime: 'application/epub+zip', ok: true, budgetMs: 30000, make: () => epub(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`c${i}.xhtml`, XHTML(`<h1>Chapter ${i}</h1><p>${SENT.repeat(20)}</p>`)]))) },
  { name: 'deep-markup.epub', mime: 'application/epub+zip', ok: 'either', budgetMs: 25000, make: () => epub({ 'c0.xhtml': XHTML(`${'<div>'.repeat(3000)}<p>Buried text. It has two sentences.</p>${'</div>'.repeat(3000)}`) }) },
  { name: 'empty.txt', mime: 'text/plain', ok: 'either', budgetMs: 5000, make: () => new Uint8Array(0) },
  { name: 'whitespace-only.txt', mime: 'text/plain', ok: 'either', budgetMs: 5000, make: () => enc(' \n\t \n  ') },
  { name: 'binary-noise.txt', mime: 'text/plain', ok: 'either', budgetMs: 15000, make: () => { const b = new Uint8Array(500_000); let s = 1; for (let i = 0; i < b.length; i++) { s = (s * 1103515245 + 12345) >>> 0; b[i] = s >>> 24; } return b; } },
];
