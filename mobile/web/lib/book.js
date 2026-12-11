// SPDX-License-Identifier: GPL-3.0-or-later
// Books: EPUB, MOBI/AZW3, FB2 (and FBZ) and CBZ comics, read with foliate-js (MIT, vendored under
// ../vendor/foliate-js at a pinned commit, see mobile/design/v0.7-plan.md). Everything runs on the
// phone; no part of a book is fetched from anywhere. DRM is checked first, with our own code: a
// protected book is refused ('drm') before foliate sees a byte. Lector never decrypts anything.
//
// Load this file only when a book is opened (import('./book.js') from the app: the build gives it
// its own file), so the main bundle does not carry foliate.
//
//   const { openBook, bookBlocks, createBookView } = await import('./book.js');
//   const book = await openBook(bytes, { name, mime });  // {kind, title, author, cover, toc, sections, ...}
//   const { blocks, sectionOf } = await bookBlocks(book);  // for reading aloud
//   const view = await createBookView();  // <foliate-view>; then: await view.open(book.file)
import { cleanText, extractBlocks, neutralise } from '../../../src/extractor/blocks.js';
import { LIMITS } from '../../../src/constants.js';
import { DocumentError } from '../../../src/documents/errors.js';
import { finishBlocks } from '../../../src/documents/index.js';
import { hasDrmMarkers, isDrm } from '../../../src/documents/epub.js';
import { DOC_LIMITS, hasDangerousEntities, markupDepth } from '../../../src/documents/limits.js';
import { assertSafeMarkup, inspectZip, unzipText, utf8 } from '../../../src/documents/zip.js';

export { DocumentError };

export const BOOK_EXTENSIONS = Object.freeze(['epub', 'mobi', 'azw', 'azw3', 'prc', 'fb2', 'fbz', 'fb2.zip', 'cbz']);
export const MAX_BOOK_BYTES = DOC_LIMITS.MAX_BOOK_BYTES;
/** Opening the book's structure (foliate): after this long the book is refused. Turning it into blocks has its own budget. */
export const OPEN_TIMEOUT_MS = 60_000;
export const BLOCKS_BUDGET_MS = 3 * 60_000;

/** Rejects with DocumentError('unreadable') when the promise has not settled in `ms`. */
function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DocumentError('unreadable', 'timeout')), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

const ascii = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));
const startsWith = (bytes, sig) => sig.every((v, i) => bytes[i] === v);

/** Palm database header: type and creator at byte 60 (BOOKMOBI for Kindle books, TEXtREAd for old Palm docs). */
export function isMobiBytes(bytes) {
  return bytes.length > 100 && /^(BOOKMOBI|TEXtREAd)$/.test(ascii(bytes, 60, 68));
}

/**
 * Kindle DRM, read from the file's own header and nothing else: the PalmDOC header in the first
 * record has a 16-bit encryption type (0 none, 1 old Mobipocket, 2 Mobipocket). A KFX container
 * with the DRMION marker is protected as well.
 * @param {Uint8Array} bytes
 */
export function mobiHasDrm(bytes) {
  if (bytes.length > 8 && ascii(bytes, 0, 8) === 'êDRMIONî') return true;
  if (!isMobiBytes(bytes)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(76) < 1) return false;
  const rec0 = view.getUint32(78);
  if (rec0 + 14 > bytes.length) return false;
  return view.getUint16(rec0 + 12) !== 0;
}

/**
 * @param {Uint8Array} bytes
 * @returns {'epub'|'mobi'|'fb2'|'fbz'|'cbz'|''} what the bytes and name say
 */
export function sniffBook(bytes, name = '', mime = '') {
  const ext = /\.(fb2\.zip|[a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    if (ext === 'cbz' || /comicbook/i.test(mime)) return 'cbz';
    if (ext === 'fbz' || ext === 'fb2.zip' || /fb2/i.test(mime)) return 'fbz';
    return 'epub'; // any other zip is checked as an EPUB by openBook
  }
  if (isMobiBytes(bytes) || bytes.length > 8 && ascii(bytes, 0, 8) === 'êDRMIONî') return 'mobi';
  if (ext === 'fb2' || /fictionbook/i.test(mime) || /<FictionBook\b/.test(utf8(bytes.subarray(0, 4096)))) return 'fb2';
  return '';
}

/** Our DRM checks, before anything else reads the book. Throws DocumentError('drm'). */
export function assertNoDrm(bytes, kind) {
  if (kind === 'mobi' && mobiHasDrm(bytes)) throw new DocumentError('drm');
  // Every zip-based kind: entry count, declared sizes and expansion ratio, before foliate expands anything.
  if (kind === 'epub' || kind === 'cbz' || kind === 'fbz') inspectZip(bytes);
  if (kind === 'epub') {
    const files = unzipText(bytes);
    if (!files.mimetype && !files['META-INF/container.xml']) throw new DocumentError('unsupported');
    if (isDrm(files) || hasDrmMarkers(files)) throw new DocumentError('drm');
    assertNoEntityTricks(files);
  }
  if (kind === 'fbz') assertNoEntityTricks(unzipText(bytes));
  if (kind === 'fb2') {
    if (bytes.length > DOC_LIMITS.XML_MAX_CHARS) throw new DocumentError('too-big');
    assertNoEntityTricks({ 'book.fb2': bytes });
  }
}

/**
 * Foliate parses the package and every chapter with DOMParser. No external or recursive entities in any of
 * them; and the small structural files (package, contents, container) are not nested absurdly deep either.
 */
function assertNoEntityTricks(files) {
  for (const [name, part] of Object.entries(files)) {
    if (/\.(opf|ncx|xml|fb2)$/i.test(name)) assertSafeMarkup(utf8(part));
    else if (/\.x?html?$/i.test(name)) {
      const text = utf8(part);
      if (hasDangerousEntities(text)) throw new DocumentError('unreadable', 'entities');
      try {
        markupDepth(text, DOC_LIMITS.HTML_MAX_DEPTH, true);
      } catch {
        throw new DocumentError('unreadable', 'nested too deep');
      }
    }
  }
}

/** foliate's tree to a flat list: [{label, href, level}] */
export function flattenToc(toc, level = 0, out = []) {
  for (const item of toc ?? []) {
    const label = cleanText(String(item?.label ?? ''));
    if (label || item?.href) out.push({ label: label || '(untitled)', href: item.href ?? '', level });
    if (item?.subitems?.length) flattenToc(item.subitems, level + 1, out);
  }
  return out;
}

/** Foliate metadata fields may be strings, language maps or lists of {name}. */
function plain(v) {
  if (v == null) return '';
  if (typeof v === 'string') return cleanText(v);
  if (Array.isArray(v)) return cleanText(v.map(plain).filter(Boolean).join(', '));
  if (typeof v === 'object') return plain(v.name ?? Object.values(v)[0]);
  return cleanText(String(v));
}

/**
 * @param {Uint8Array} bytes
 * @param {{name?: string, mime?: string}} [o]
 * @returns {Promise<{kind: string, title: string, author: string, language: string, cover: Blob|null,
 *   toc: {label: string, href: string, level: number}[], sections: object[], file: File, book: object,
 *   hasText: boolean, destroy: () => void}>}
 */
export async function openBook(bytes, { name = '', mime = '' } = {}) {
  if (!ArrayBuffer.isView(bytes)) throw new DocumentError('unsupported');
  bytes = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length > MAX_BOOK_BYTES) throw new DocumentError('too-big');
  if (!bytes.length) throw new DocumentError('no-text');
  const kind = sniffBook(bytes, name, mime);
  if (!kind) throw new DocumentError('unsupported');
  assertNoDrm(bytes, kind); // ours, first

  const fileName = name || `book.${kind === 'mobi' ? 'mobi' : kind}`;
  const file = new File([bytes], fileName, { type: mime });
  let book;
  try {
    const { makeBook } = await import('../vendor/foliate-js/view.js');
    book = await withTimeout(makeBook(file), OPEN_TIMEOUT_MS);
  } catch (e) {
    if (e instanceof DocumentError) throw e;
    throw new DocumentError(e?.name === 'UnsupportedTypeError' ? 'unsupported' : 'unreadable', e?.message);
  }
  let cover = null;
  try {
    cover = (await book.getCover?.()) ?? null;
    if (cover && !(typeof cover.size === 'number' && typeof cover.slice === 'function')) cover = null; // a Blob, from any realm
  } catch {
    cover = null; // a missing or broken cover is not an error
  }
  const md = book.metadata ?? {};
  const sections = book.sections ?? [];
  return {
    kind: kind === 'fbz' ? 'fb2' : kind,
    title: plain(md.title),
    author: plain(md.author),
    language: plain(md.language),
    cover,
    toc: flattenToc(book.toc),
    sections,
    file,
    book,
    hasText: sections.some((s) => typeof s.createDocument === 'function'),
    destroy: () => book.destroy?.(),
  };
}

const isTocNav = (doc) =>
  [...doc.getElementsByTagName('nav')].some((n) => /(^|\s)toc(\s|$)/.test(n.getAttribute('epub:type') ?? n.getAttributeNS?.('http://www.idpf.org/2007/ops', 'type') ?? ''));

/**
 * Lector blocks for reading aloud, from the book's sections, through the same neutralise and
 * extractBlocks as a web page or an EPUB opened as a document (so the text view and the Pages view
 * share sentence offsets). `sectionOf[i]` is the section index that block i came from; within a
 * section, blocks come in document order, so the k-th block of a section is the k-th text block
 * of that section's body. The contents page (nav toc) is skipped, as in the document reader.
 * A comic (CBZ) has no text: it gives an empty list, and the UI can offer "Read scanned pages".
 * @param {Awaited<ReturnType<typeof openBook>>} opened
 * @param {{onProgress?: (done: number, total: number) => void}} [o]
 * @returns {Promise<{blocks: object[], sectionOf: number[], truncated: boolean}>}
 */
export async function bookBlocks(opened, { onProgress } = {}) {
  const all = [];
  const sectionOf = [];
  let chars = 0;
  let truncated = false;
  const { sections } = opened;
  const deadline = Date.now() + BLOCKS_BUDGET_MS;
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    onProgress?.(i, sections.length);
    if (Date.now() > deadline) {
      truncated = true; // out of time: what is read so far is kept
      break;
    }
    if (typeof s.createDocument !== 'function') continue;
    const remaining = LIMITS.MAX_TEXT_CHARS - chars;
    if (remaining <= 0 || all.length >= LIMITS.MAX_BLOCKS) {
      truncated = true;
      break;
    }
    let res;
    try {
      const doc = await withTimeout(s.createDocument(), 30_000);
      if (!doc?.body || isTocNav(doc)) continue;
      res = extractBlocks(neutralise(doc).body, { maxChars: remaining });
    } catch {
      continue; // one broken chapter should not lose the book
    } finally {
      try { s.unload?.(); } catch { /* nothing to free */ }
    }
    for (const b of res.blocks) {
      chars += b.text.length;
      all.push({ ...b, id: all.length });
      sectionOf.push(i);
    }
    if (res.truncatedAt !== undefined) {
      truncated = true;
      break;
    }
  }
  onProgress?.(sections.length, sections.length);
  const fin = finishBlocks(all);
  return { blocks: fin.blocks, sectionOf: sectionOf.slice(0, fin.blocks.length), truncated: truncated || fin.truncated };
}

/**
 * The paginated "Pages" view element. Importing this registers <foliate-view>. The UI appends it,
 * then calls `await view.open(opened.file)` (or `view.open(opened.book)`), `view.renderer.setStyles?.(css)`,
 * `view.goTo(href)`, `view.next()`, `view.prev()`, and listens for the `relocate` event
 * (detail: {fraction, location, tocItem, cfi, range}).
 * @returns {Promise<HTMLElement>}
 */
export async function createBookView() {
  await import('../vendor/foliate-js/view.js');
  return document.createElement('foliate-view');
}
