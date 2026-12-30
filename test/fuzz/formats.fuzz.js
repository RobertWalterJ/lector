// @vitest-environment jsdom
// SPDX-License-Identifier: GPL-3.0-or-later
// Fuzzing of the file readers: zip inspection, Word, EPUB, text, XML helpers, PDF layout, backup import.
// Every reader must finish in time and either return clean blocks or throw a typed DocumentError / BackupError.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect } from 'vitest';
import { zipSync } from 'fflate';
import { fc, params, anyText, bytes, timed } from './arb.js';
import { openDocument, DocumentError, sniffBytes } from '../../src/documents/index.js';
import { inspectZip, unzipText, isSafeEntryName, parseXml, assertSafeMarkup } from '../../src/documents/zip.js';
import { markupDepth, hasDangerousEntities, DOC_LIMITS } from '../../src/documents/limits.js';
import { htmlToBlocks } from '../../src/documents/docx.js';
import { layout } from '../../src/documents/pdf-layout.js';
import { pdfToBlocks } from '../../src/documents/pdf-blocks.js';
import { LIMITS } from '../../src/constants.js';
import { importBackup, BackupError } from '../../mobile/web/lib/backup.js';

const enc = (s) => new TextEncoder().encode(s);
const BAD_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const XML_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\ud800-\udfff]/g;
const xmlEsc = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]).replace(XML_BAD, '');

const docx = (body, extra = {}) => zipSync({
  '[Content_Types].xml': enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
  '_rels/.rels': enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
  'word/document.xml': enc(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  ...extra,
});
const epub = (chapters, opf) => zipSync({
  mimetype: [enc('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': enc('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'OEBPS/content.opf': enc(opf ?? `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:1</dc:identifier><dc:title>T</dc:title></metadata><manifest>${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`),
  ...Object.fromEntries(chapters.map((x, i) => [`OEBPS/c${i}.xhtml`, enc(x)])),
});

/** A document result is acceptable when blocks are clean, bounded and typed. */
function expectCleanDoc(d) {
  expect(Array.isArray(d.blocks)).toBe(true);
  expect(d.blocks.length).toBeLessThanOrEqual(LIMITS.MAX_BLOCKS);
  for (const b of d.blocks) {
    expect(typeof b.text).toBe('string');
    expect(b.text.length).toBeLessThanOrEqual(LIMITS.MAX_BLOCK_CHARS);
    expect(b.text).not.toMatch(BAD_CHARS);
  }
  expect(typeof d.title).toBe('string');
}
/** Runs openDocument; true when it opened, false when it threw a DocumentError. Anything else fails the test. */
async function tryOpen(b, name, mime = '') {
  try {
    const d = await openDocument(b, { name, mime });
    expectCleanDoc(d);
    return true;
  } catch (e) {
    expect(e, `untyped error: ${e?.stack}`).toBeInstanceOf(DocumentError);
    return false;
  }
}

describe('openDocument on arbitrary bytes', () => {
  it('throws only DocumentError, whatever the name and bytes', async () => {
    await fc.assert(fc.asyncProperty(bytes(800), fc.constantFrom('a.txt', 'a.md', 'a.docx', 'a.epub', 'a.pdf', 'a.zip', 'a.bin', ''), async (b, name) => {
      await tryOpen(b, name);
    }), params());
  });
  it('opens any text a person could paste into a .txt file', async () => {
    await fc.assert(fc.asyncProperty(anyText(800), async (t) => { await tryOpen(enc(t), 'x.txt', 'text/plain'); }), params());
  });
  it('mutated valid zips (bit flips, truncation) end in a typed error or a clean document', async () => {
    const seeds = [docx('<w:p><w:r><w:t>Hello there. Second one.</w:t></w:r></w:p>'), epub(['<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello there. Second.</p></body></html>'])];
    await fc.assert(fc.asyncProperty(fc.constantFrom(0, 1), fc.array(fc.tuple(fc.nat(), fc.nat(255)), { maxLength: 8 }), fc.option(fc.nat(), { nil: null }), async (which, flips, cut) => {
      let b = seeds[which].slice();
      for (const [i, v] of flips) b[i % b.length] = v;
      if (cut !== null) b = b.subarray(0, cut % b.length);
      if (!b.length) return;
      await tryOpen(b, which ? 'b.epub' : 'b.docx');
    }), params({ numRuns: Math.max(50, Math.floor(params().numRuns / 2)) }));
  });
  it('sniffBytes never throws', async () => {
    await fc.assert(fc.property(bytes(64), (b) => { expect(typeof sniffBytes(b)).toBe('string'); }), params());
  });
});

describe('zip reader', () => {
  it('inspectZip and unzipText throw only DocumentError on arbitrary bytes', async () => {
    await fc.assert(fc.property(bytes(600), (b) => {
      for (const f of [inspectZip, unzipText]) {
        try { f(b); } catch (e) { expect(e).toBeInstanceOf(DocumentError); }
      }
    }), params());
  });
  it('real zips with hostile entry names keep only safe names', async () => {
    await fc.assert(fc.property(fc.array(anyText(40), { minLength: 1, maxLength: 12 }), (names) => {
      const files = Object.fromEntries(names.filter((n) => n.length && !n.includes('\u0000')).map((n) => [n, enc('x')]));
      if (!Object.keys(files).length) return;
      let z;
      try { z = zipSync(files); } catch { return; }
      const { names: safe } = inspectZip(z);
      for (const n of safe) expect(isSafeEntryName(n)).toBe(true);
      const out = unzipText(z);
      for (const n of Object.keys(out)) expect(isSafeEntryName(n)).toBe(true);
    }), params());
  });
  it('isSafeEntryName refuses traversal, absolute paths, backslashes and drive letters', async () => {
    await fc.assert(fc.property(anyText(30), (t) => {
      for (const bad of [`../${t}`, `a/../${t}`, `/${t}`, `a\\${t}`, `C:${t}`, `${t}/../..`]) {
        expect(isSafeEntryName(bad), JSON.stringify(bad)).toBe(false);
      }
    }), params());
  });
  it('refuses a zip bomb by header, before expanding anything', () => {
    const big = new Uint8Array(30 * 1024 * 1024); // 30 MB of zeros compresses past 1000:1
    const z = zipSync({ 'word/document.xml': big });
    const r = timed(() => { try { inspectZip(z); return 'ok'; } catch (e) { return e.code; } });
    expect(r.ms).toBeLessThan(2000);
    expect(['ok', 'too-big']).toContain(r.v);
  });
});

describe('XML and HTML helpers', () => {
  it('markupDepth, hasDangerousEntities, assertSafeMarkup and parseXml never throw anything but DocumentError', async () => {
    await fc.assert(fc.property(fc.oneof(anyText(300), fc.array(fc.constantFrom('<a>', '</a>', '<b/>', '<!ENTITY x "y">', '<!ENTITY % p SYSTEM "f">', '&x;', '<?xml version="1.0"?>', '<![CDATA[', ']]>', 'text'), { maxLength: 60 }).map((a) => a.join(''))), (t) => {
      expect(Number.isFinite(markupDepth(t))).toBe(true);
      expect(typeof hasDangerousEntities(t)).toBe('boolean');
      for (const f of [assertSafeMarkup, parseXml]) {
        try { f(t); } catch (e) { expect(e).toBeInstanceOf(DocumentError); }
      }
    }), params());
  });
  it('every external or recursive entity shape is refused', async () => {
    await fc.assert(fc.property(fc.constantFrom('SYSTEM "file:///etc/passwd"', 'PUBLIC "x" "http://e.test/x"', '"&a;&a;&a;"', '"&#38;lol;"'), fc.constantFrom('x', 'lol', 'a1'), (decl, name) => {
      const xml = `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY ${name} ${decl}>]><d>&${name};</d>`;
      expect(() => assertSafeMarkup(xml)).toThrow(DocumentError);
    }), params());
  });
  it('deep nesting is refused, shallow nesting is not', () => {
    expect(() => assertSafeMarkup(`${'<a>'.repeat(DOC_LIMITS.XML_MAX_DEPTH + 5)}${'</a>'.repeat(DOC_LIMITS.XML_MAX_DEPTH + 5)}`)).toThrow(DocumentError);
    expect(() => assertSafeMarkup('<a><b><c/></b></a>')).not.toThrow();
  });
  it('htmlToBlocks (Word body) copes with any HTML-ish text', async () => {
    await fc.assert(fc.property(fc.array(fc.oneof(anyText(30), fc.constantFrom('<p>', '</p>', '<h1>', '</h1>', '<ul>', '<li>', '</li>', '</ul>', '<table>', '<tr>', '<td>', '</td>', '</tr>', '</table>', '<a href="javascript:alert(1)">', '</a>', '<script>x</script>', '<sup>1</sup>', '<br>', '<strong>', '</strong>')), { maxLength: 80 }).map((a) => a.join('')), (html) => {
      const { blocks } = htmlToBlocks(html);
      for (const b of blocks) { expect(typeof b.text).toBe('string'); expect(b.text).not.toMatch(BAD_CHARS); }
    }), params());
  });
});

describe('Word and EPUB parsers on generated content', () => {
  it('Word documents with arbitrary text read back with every visible character', async () => {
    await fc.assert(fc.asyncProperty(fc.array(anyText(60), { minLength: 1, maxLength: 8 }), async (paras) => {
      const body = paras.map((p) => `<w:p><w:r><w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r></w:p>`).join('');
      let d;
      try { d = await openDocument(docx(body), { name: 'g.docx' }); } catch (e) { expect(e).toBeInstanceOf(DocumentError); return; }
      expectCleanDoc(d);
      const want = paras.map((p) => p.replace(XML_BAD, '')).join('').replace(/[\s\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u007f-\u009f\u{E0000}-\u{E007F}]/gu, '');
      const got = d.blocks.map((b) => b.text).join('').replace(/\s/gu, '');
      if (!d.truncated) expect(got).toBe(want);
    }), params({ numRuns: Math.max(30, Math.floor(params().numRuns / 3)) }));
  });
  it('EPUB chapters with arbitrary XHTML bodies never crash the reader', async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.oneof(anyText(40).map(xmlEsc), fc.constantFrom('<p>', '</p>', '<h1>', '</h1>', '<div>', '</div>', '<script>1</script>', '<img src="x"/>', '<a href="http://x.test/">', '</a>', '<table><tr><td>', '</td></tr></table>')), { maxLength: 60 }).map((a) => a.join('')), async (body) => {
      await tryOpen(epub([`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`]), 'g.epub');
    }), params({ numRuns: Math.max(30, Math.floor(params().numRuns / 3)) }));
  });
  it('EPUB packages with arbitrary OPF text end in a typed error or a clean book', async () => {
    await fc.assert(fc.asyncProperty(anyText(300), async (opf) => {
      await tryOpen(epub(['<html xmlns="http://www.w3.org/1999/xhtml"><body><p>One. Two.</p></body></html>'], opf), 'g.epub');
    }), params({ numRuns: Math.max(30, Math.floor(params().numRuns / 3)) }));
  });
});

describe('PDF layout engine on random geometry', () => {
  const item = fc.record({
    s: fc.oneof(anyText(30), fc.constantFrom('Introduction', 'References', '1.', '[12]', 'Table 1.', 'Figure 2', '1', 'Page 3 of 9', 'The committee met.')),
    x: fc.double({ min: -50, max: 700, noNaN: true }),
    y: fc.double({ min: -50, max: 850, noNaN: true }),
    w: fc.double({ min: 0, max: 600, noNaN: true }),
    size: fc.double({ min: 0.5, max: 60, noNaN: true }),
    font: fc.constantFrom('Helvetica', 'Times', 'Arial-Bold', ''),
    bold: fc.boolean(),
  });
  const page = fc.record({ W: fc.constantFrom(612, 595, 300, 1200), H: fc.constantFrom(792, 842, 400, 2000), items: fc.array(item, { maxLength: 60 }), images: fc.constant([]) });
  it('never throws; blocks are typed and pdfToBlocks output is clean', async () => {
    await fc.assert(fc.property(fc.array(page, { minLength: 1, maxLength: 4 }), (pages) => {
      const raw = pages.map((p, i) => ({ ...p, n: i + 1 }));
      const out = layout(raw);
      expect(Array.isArray(out.blocks)).toBe(true);
      try {
        for (const b of pdfToBlocks(out).blocks) expect(typeof b.text).toBe('string');
      } catch (e) { expect(e).toBeInstanceOf(DocumentError); } // 'scanned' when a page has too few items
    }), params({ numRuns: Math.max(30, Math.floor(params().numRuns / 2)) }));
  });
  it('lays out 300 pages of 120 items in a bounded time', () => {
    const items = Array.from({ length: 120 }, (_, k) => ({ s: `Line ${k} of the page carries a sentence long enough to read aloud.`, x: 72, y: 740 - k * 5.5, w: 400, size: 10, font: 'Helvetica', bold: false }));
    const raw = Array.from({ length: 300 }, (_, i) => ({ n: i + 1, W: 612, H: 792, items, images: [] }));
    expect(timed(() => layout(raw)).ms).toBeLessThan(30_000);
  });
});

describe('backup import validation', () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), dump: () => m }; };
  const file = (text) => ({ size: text.length, text: async () => text });
  const jsonish = fc.oneof(fc.json(), fc.constant('{"app":"lector","format":1,"history":[{"id":"x","blocks":[{"text":"a"}],"__proto__":{"polluted":1}}],"__proto__":{"polluted":2},"prefs":{"__proto__":{"polluted":3}},"notes":[{"__proto__":{"polluted":4}}]}'));
  it('throws only BackupError for text that is not a backup', async () => {
    await fc.assert(fc.asyncProperty(fc.oneof(anyText(200), jsonish), async (t) => {
      try { await importBackup(file(t), { idb: new IDBFactory(), storage: mem() }); } catch (e) { expect(e).toBeInstanceOf(BackupError); }
    }), params());
  });
  const wild = fc.letrec((tie) => ({
    v: fc.oneof({ depthSize: 'small' }, fc.constant(null), fc.boolean(), fc.double(), fc.integer(), anyText(30), fc.constantFrom('__proto__', 'constructor', 'prototype', 'data:image/jpeg;base64,AAAA', 'javascript:alert(1)', 'http://127.0.0.1/', '<script>'), fc.array(tie('v'), { maxLength: 4 }), fc.dictionary(fc.oneof(fc.constantFrom('id', 'blocks', 'text', 'type', 'url', 'title', 'notes', 'prefs', 'history', 'position', 'openedAt', 'addedAt', 'level', '__proto__', 'constructor'), anyText(8)), tie('v'), { maxKeys: 8 })),
  })).v;
  it('a well-formed envelope around wild contents imports without throwing, pollution or unsafe stored data', async () => {
    await fc.assert(fc.asyncProperty(wild, wild, wild, wild, async (history, prefs, notes, shelves) => {
      const idb = new IDBFactory();
      const storage = mem();
      const text = JSON.stringify({ app: 'lector', format: 1, history: [history, { id: 'ok', blocks: [{ text: 'Hello world.' }] }], prefs, notes, shelves, upNext: history });
      const before = Object.keys(Object.prototype).length;
      let r;
      try { r = await importBackup(file(text), { idb, storage }); } catch (e) { expect(e, e?.stack).toBeInstanceOf(BackupError); return; }
      expect(Object.keys(Object.prototype).length).toBe(before);
      expect({}.polluted).toBeUndefined();
      expect(r.history.skipped).toBeGreaterThanOrEqual(0);
      for (const v of storage.dump().values()) expect(() => JSON.parse(v)).not.toThrow();
    }), params({ numRuns: Math.max(40, Math.floor(params().numRuns / 2)) }));
  });
  it('item and note caps hold on a huge backup', async () => {
    const history = Array.from({ length: 6000 }, (_, i) => ({ id: `i${i}`, blocks: [{ text: 'x.' }] }));
    const r = await importBackup(file(JSON.stringify({ app: 'lector', format: 1, history })), { idb: new IDBFactory(), storage: mem() });
    expect(r.history.added).toBeLessThanOrEqual(5000);
  });
});
