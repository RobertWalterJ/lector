// SPDX-License-Identifier: GPL-3.0-or-later
// Opens a document from its bytes and returns Lector blocks. The type is sniffed from the bytes
// first (so a wrongly named file still opens), then from the extension and MIME type. Every file
// is untrusted: XML goes through DOMParser only, nothing is run, nothing outside the file is
// loaded. Nothing here touches the network.
import { cleanText } from '../extractor/blocks.js';
import { LIMITS } from '../constants.js';
import { DocumentError } from './errors.js';
import { pdfToBlocks } from './pdf-blocks.js';
import { readEpub } from './epub.js';
import { readDocx } from './docx.js';
import { unzipText, utf8 } from './zip.js';

export { DocumentError } from './errors.js';

export const MAX_FILE_BYTES = 60 * 1024 * 1024;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const startsWith = (bytes, sig, at = 0) => sig.every((v, i) => bytes[at + i] === v);

/** An Adobe content server message (.acsm): a small XML ticket for a copy-protected book, not the book. */
export function isAcsm(bytes, name = '', mime = '') {
  if (/\.acsm$/i.test(name) || /vnd\.adobe\.adept\+xml/i.test(mime)) return true;
  if (bytes.length > 64 * 1024) return false;
  const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 2048));
  return /<fulfillmentToken\b/.test(head);
}

/** @returns {'pdf'|'zip'|'text'|''} what the bytes say, not what the name says */
export function sniffBytes(bytes) {
  const head = bytes.subarray(0, 1024);
  for (let i = 0; i + 4 <= head.length; i++) if (startsWith(head, [0x25, 0x50, 0x44, 0x46], i)) return 'pdf'; // %PDF
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return 'zip';
  return '';
}

/** @returns {'pdf'|'epub'|'docx'|'text'|''} from name and MIME type alone */
export function sniffName(name = '', mime = '') {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (ext === 'pdf' || /pdf/i.test(mime)) return 'pdf';
  if (ext === 'epub' || /epub/i.test(mime)) return 'epub';
  if (ext === 'docx' || mime === DOCX_MIME) return 'docx';
  if (ext === 'txt' || ext === 'md' || ext === 'markdown' || /^text\/(plain|markdown)/i.test(mime)) return 'text';
  return '';
}

export function typeLabel(kind) {
  return { pdf: 'PDF', epub: 'EPUB', docx: 'Word', text: 'Text' }[kind] ?? 'Document';
}

function isMarkdown(name, mime) {
  return /\.(md|markdown)$/i.test(name) || /markdown/i.test(mime);
}

/**
 * One block per non-empty line. With `markdown`, lines starting with # become headings of that
 * level (the #s stripped). Not capped here: finishBlocks applies the limits and raises the flag.
 */
export function blocksFromLines(text, { markdown = false } = {}) {
  const blocks = [];
  for (const line of String(text).split(/\n/)) {
    const m = markdown ? /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line) : null;
    const t = cleanText(m ? m[2] : line);
    if (!t) continue;
    blocks.push(m ? { id: blocks.length, type: 'heading', text: t, level: m[1].length } : { id: blocks.length, type: 'paragraph', text: t });
  }
  return blocks;
}

/** Applies the size limits (truncating, with a flag), cleans every field, renumbers ids. */
export function finishBlocks(blocks) {
  const out = [];
  let chars = 0;
  let truncated = false;
  for (const b of blocks) {
    const text = cleanText(String(b.text ?? '')).slice(0, LIMITS.MAX_BLOCK_CHARS);
    if (!text) continue;
    if (chars + text.length > LIMITS.MAX_TEXT_CHARS || out.length >= LIMITS.MAX_BLOCKS) {
      truncated = true;
      break;
    }
    chars += text.length;
    const nb = b.level ? { id: out.length, type: b.type, text, level: b.level } : { id: out.length, type: b.type, text };
    if (b.page) nb.page = b.page;
    if (b.rects?.length) {
      const rects = b.rects.filter((r) => r.start < text.length).map((r) => (r.end > text.length ? { ...r, end: text.length } : r));
      if (rects.length) nb.rects = rects;
    }
    out.push(nb);
  }
  return { blocks: out, truncated };
}

/**
 * @param {Uint8Array} bytes
 * @param {{name?: string, mime?: string, onProgress?: (page: number, total: number) => void,
 *          readPdf?: (bytes: Uint8Array, onProgress?: Function) => Promise<object>}} [o]
 *   readPdf runs PDF.js (in a Web Worker in the app). It is injected so this file never loads PDF.js.
 * @returns {Promise<{title: string, author?: string, blocks: object[], kind: 'pdf'|'epub'|'docx'|'text',
 *   setAside?: object, scanPages?: number[], pages?: number, truncated?: boolean}>}
 */
export async function openDocument(bytes, { name = '', mime = '', onProgress, readPdf } = {}) {
  if (!ArrayBuffer.isView(bytes)) throw new DocumentError('unsupported');
  bytes = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength); // also copes with another realm's Uint8Array
  if (bytes.length > MAX_FILE_BYTES) throw new DocumentError('too-big');
  if (!bytes.length) throw new DocumentError('no-text');

  if (isAcsm(bytes, name, mime)) throw new DocumentError('drm');
  const sniffed = sniffBytes(bytes);
  const byName = sniffName(name, mime);
  const fileTitle = cleanText(name.replace(/\.[^.]+$/, '')).slice(0, LIMITS.MAX_TITLE_CHARS);
  let result;

  if (sniffed === 'pdf') {
    if (!readPdf) throw new DocumentError('unsupported');
    const raw = await readPdf(bytes, onProgress);
    result = { kind: 'pdf', ...pdfToBlocks(raw, { fileName: name }) };
  } else if (sniffed === 'zip') {
    const files = unzipText(bytes);
    const isEpub = utf8(files.mimetype).trim() === 'application/epub+zip' || Boolean(files['META-INF/container.xml']);
    if (isEpub) result = { kind: 'epub', ...readEpub(files) };
    else if (files['word/document.xml']) result = { kind: 'docx', ...(await readDocx(files, bytes)) };
    else throw new DocumentError('unsupported');
  } else if (byName === 'text') {
    const text = utf8(bytes);
    const blocks = blocksFromLines(text, { markdown: isMarkdown(name, mime) });
    result = { kind: 'text', title: blocks.find((b) => b.type === 'heading')?.text ?? '', blocks };
  } else {
    throw new DocumentError('unsupported');
  }

  const fin = finishBlocks(result.blocks);
  if (!fin.blocks.length) throw new DocumentError('no-text');
  const out = {
    kind: result.kind,
    title: cleanText(result.title || '').slice(0, LIMITS.MAX_TITLE_CHARS) || fileTitle || typeLabel(result.kind),
    blocks: fin.blocks,
  };
  const author = cleanText(result.author || '').slice(0, LIMITS.MAX_TITLE_CHARS);
  if (author) out.author = author;
  if (result.setAside) out.setAside = result.setAside;
  if (result.scanPages) out.scanPages = result.scanPages;
  if (result.pages) out.pages = result.pages;
  if (result.pageSizes) out.pageSizes = result.pageSizes;
  if (result.outline) out.outline = result.outline;
  if (fin.truncated || result.truncated) out.truncated = true;
  return out;
}
