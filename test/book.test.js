// @vitest-environment jsdom
// Books (mobile/web/lib/book.js): DRM checks run first, blocks for reading aloud match the document
// reader, the contents and cover come through. Fixtures are built here; no real book is committed.
import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { openBook, bookBlocks, sniffBook, mobiHasDrm, isMobiBytes, flattenToc, DocumentError } from '../mobile/web/lib/book.js';
import { openDocument } from '../src/documents/index.js';

const XHTML = (body) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>x</title></head><body>${body}</body></html>`;
// 1x1 PNG
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

function epub({ extra = {}, nav = true } = {}) {
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:1</dc:identifier><dc:title>The Test Book</dc:title><dc:creator>Ada Example</dc:creator><dc:language>en</dc:language><meta name="cover" content="cover"/></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/><item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="nav"/><itemref idref="c1"/><itemref idref="c2"/></spine></package>`;
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(XHTML('<nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a><ol><li><a href="c2.xhtml">Two</a></li></ol></li></ol></nav>')),
    'OEBPS/c1.xhtml': strToU8(XHTML('<h1>One</h1><p>It was a quiet morning. The kettle sang.</p><p>Nobody came.</p>')),
    'OEBPS/c2.xhtml': strToU8(XHTML('<h2>Two</h2><p>Then somebody did.</p><ul><li>Tea</li><li>Toast</li></ul>')),
    'OEBPS/cover.png': PNG,
    ...extra,
  });
}

const rejects = async (p, code) => {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(DocumentError);
  expect(e.code).toBe(code);
};

describe('sniffing and DRM', () => {
  it('knows the formats from bytes and names', () => {
    expect(sniffBook(epub(), 'a.epub')).toBe('epub');
    expect(sniffBook(zipSync({ 'a.jpg': PNG }), 'x.cbz')).toBe('cbz');
    expect(sniffBook(zipSync({ 'a.fb2': strToU8('x') }), 'x.fb2.zip')).toBe('fbz');
    expect(sniffBook(strToU8('<?xml version="1.0"?><FictionBook xmlns="x"></FictionBook>'), 'x.xml')).toBe('fb2');
    expect(sniffBook(strToU8('just text'), 'x.txt')).toBe('');
  });

  function mobi(encryption) {
    const b = new Uint8Array(400);
    b.set(strToU8('BOOKMOBI'), 60);
    const v = new DataView(b.buffer);
    v.setUint16(76, 1);
    v.setUint32(78, 120); // record 0 starts at 120
    v.setUint16(120 + 12, encryption);
    return b;
  }
  it('reads the Kindle encryption type from the header', () => {
    expect(isMobiBytes(mobi(0))).toBe(true);
    expect(mobiHasDrm(mobi(0))).toBe(false);
    expect(mobiHasDrm(mobi(1))).toBe(true);
    expect(mobiHasDrm(mobi(2))).toBe(true);
    expect(mobiHasDrm(Uint8Array.from([0xea, 0x44, 0x52, 0x4d, 0x49, 0x4f, 0x4e, 0xee, 0, 0]))).toBe(true);
  });
  it('refuses a protected Kindle book before foliate sees it', async () => {
    await rejects(openBook(mobi(2), { name: 'a.azw3' }), 'drm');
  });
  it('refuses EPUBs with encrypted content or rights files', async () => {
    const enc = `<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="OEBPS/c1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>`;
    await rejects(openBook(epub({ extra: { 'META-INF/encryption.xml': strToU8(enc) } }), { name: 'a.epub' }), 'drm');
    await rejects(openBook(epub({ extra: { 'META-INF/rights.xml': strToU8('<rights/>') } }), { name: 'a.epub' }), 'drm');
  });
  it('rejects unknown files', async () => {
    await rejects(openBook(strToU8('hello'), { name: 'a.txt' }), 'unsupported');
  });
});

describe('contents', () => {
  it('flattens a table of contents with levels', () => {
    expect(flattenToc([{ label: ' A ', href: 'a', subitems: [{ label: 'B', href: 'b' }] }, { label: 'C', href: 'c' }])).toEqual([
      { label: 'A', href: 'a', level: 0 },
      { label: 'B', href: 'b', level: 1 },
      { label: 'C', href: 'c', level: 0 },
    ]);
  });
});

describe('an EPUB through foliate', () => {
  it('gives title, author, contents, cover and sections', async () => {
    const b = await openBook(epub(), { name: 'test.epub', mime: 'application/epub+zip' });
    expect(b.kind).toBe('epub');
    expect(b.title).toBe('The Test Book');
    expect(b.author).toBe('Ada Example');
    expect(b.toc.map((t) => [t.label, t.level])).toEqual([['One', 0], ['Two', 1]]);
    expect(b.sections.length).toBe(3);
    expect(b.cover).toBeInstanceOf(Blob);
    expect(b.cover.type).toBe('image/png');
    expect(b.hasText).toBe(true);
    b.destroy();
  });

  it('reads blocks for reading aloud that match the document reader, with sections', async () => {
    const bytes = epub();
    const b = await openBook(bytes, { name: 'test.epub' });
    const { blocks, sectionOf, truncated } = await bookBlocks(b);
    const doc = await openDocument(bytes, { name: 'test.epub' });
    expect(truncated).toBe(false);
    expect(blocks.map((x) => [x.type, x.text])).toEqual(doc.blocks.map((x) => [x.type, x.text]));
    expect(blocks.map((x) => x.text)).toContain('Nobody came.');
    expect(blocks.map((x) => x.text)).not.toContain('One'.repeat(2)); // the contents page is skipped
    expect(sectionOf.length).toBe(blocks.length);
    expect(sectionOf[0]).toBe(1); // spine item 0 is the contents page
    expect(sectionOf.at(-1)).toBe(2);
    b.destroy();
  });
});

describe('other formats', () => {
  const fb2 = `<?xml version="1.0" encoding="utf-8"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0"><description><title-info><genre>prose</genre><author><first-name>Ada</first-name><last-name>Example</last-name></author><book-title>Small Tale</book-title><lang>en</lang></title-info></description><body><section><title><p>Chapter One</p></title><p>The river was wide.</p><p>The boat was small.</p></section></body></FictionBook>`;
  it('opens FB2 and reads its text', async () => {
    const b = await openBook(strToU8(fb2), { name: 'tale.fb2' });
    expect(b.kind).toBe('fb2');
    expect(b.title).toBe('Small Tale');
    expect(b.author).toContain('Example');
    const { blocks } = await bookBlocks(b);
    expect(blocks.map((x) => x.text)).toEqual(expect.arrayContaining(['The river was wide.', 'The boat was small.']));
  });
  it('opens a CBZ comic: pages, no text', async () => {
    const b = await openBook(zipSync({ '1.png': PNG, '2.png': PNG }), { name: 'strip.cbz' });
    expect(b.kind).toBe('cbz');
    expect(b.sections.length).toBe(2);
    expect(b.hasText).toBe(false);
    expect(b.cover.size).toBeGreaterThan(0);
    expect((await bookBlocks(b)).blocks).toEqual([]);
  });
});
