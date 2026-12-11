// SPDX-License-Identifier: GPL-3.0-or-later
// EPUB: container.xml -> OPF -> spine order; each chapter goes through the same neutralise and
// extractBlocks as a web page. DRM-free books only (see isDrm).
import { cleanText, extractBlocks, neutralise } from '../extractor/blocks.js';
import { LIMITS } from '../constants.js';
import { DocumentError } from './errors.js';
import { DOC_LIMITS, hasDangerousEntities, markupDepth } from './limits.js';
import { all, first, kids, parseXml, utf8 } from './zip.js';

// Font obfuscation is not DRM: books ship with it for their own fonts.
const FONT_ALGOS = /^(http:\/\/www\.idpf\.org\/2008\/embedding|http:\/\/ns\.adobe\.com\/pdf\/enc#RC)$/;

// Files that only rights-managed books carry: Adobe ADEPT, Readium LCP, Apple FairPlay.
const DRM_MARKERS = ['META-INF/rights.xml', 'META-INF/license.lcpl', 'META-INF/sinf.xml'];

// Lector only ever reads a copy of the bytes it is given. It never writes to the original file,
// never contacts a rights server and never tries to decrypt anything.
export function isDrm(files) {
  const raw = files['META-INF/encryption.xml'];
  if (!raw) return false;
  let doc;
  try {
    doc = parseXml(utf8(raw));
  } catch {
    return true; // cannot tell what is encrypted: do not guess
  }
  return all(doc.documentElement, 'EncryptedData').some((d) => {
    const m = all(d, 'EncryptionMethod')[0];
    return !FONT_ALGOS.test(m?.getAttribute('Algorithm') ?? '');
  });
}

/** True when a rights file only a protected book carries is present (used before opening a book). */
export const hasDrmMarkers = (files) => DRM_MARKERS.some((f) => files[f]);

/** Encrypted bytes decode to replacement and control characters, never to markup. */
function looksEncrypted(text) {
  const sample = text.slice(0, 4000);
  if (!sample.length) return false;
  let bad = 0;
  for (const ch of sample) {
    const c = ch.charCodeAt(0);
    if (c === 0xfffd || (c < 32 && c !== 9 && c !== 10 && c !== 13)) bad += 1;
  }
  return bad / sample.length > 0.05;
}

function resolve(baseDir, href) {
  let clean = href.split('#')[0].split('?')[0];
  try {
    clean = decodeURI(clean);
  } catch {
    /* a stray % in a name: use it as written */
  }
  const parts = (baseDir + clean).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
}

function parseChapter(text) {
  let doc = null;
  try {
    // XHTML is parsed as XML only when it is safe to: no external or recursive entities, not nested
    // absurdly deep. Otherwise it goes to the HTML parser, which ignores entity declarations.
    if (text.length > DOC_LIMITS.XML_MAX_CHARS || hasDangerousEntities(text)) throw new Error('unsafe');
    markupDepth(text);
    const d = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    if (d.documentElement && !d.getElementsByTagName('parsererror').length && d.body) doc = d;
  } catch {
    /* fall back below */
  }
  if (!doc) {
    try {
      markupDepth(text, DOC_LIMITS.HTML_MAX_DEPTH, true);
    } catch {
      throw new DocumentError('unreadable', 'nested too deep');
    }
    doc = new DOMParser().parseFromString(text, 'text/html');
  }
  return neutralise(doc);
}

/** @param {Record<string, Uint8Array>} files from unzipText */
export function readEpub(files) {
  if (isDrm(files)) throw new DocumentError('drm');
  const container = files['META-INF/container.xml'];
  if (!container) throw new DocumentError('unreadable', 'no container.xml');
  const rootfile = all(parseXml(utf8(container)).documentElement, 'rootfile')[0];
  const opfPath = rootfile?.getAttribute('full-path');
  if (!opfPath || !files[opfPath]) throw new DocumentError('unreadable', 'no package file');
  const opf = parseXml(utf8(files[opfPath])).documentElement;
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';

  const meta = first(opf, 'metadata');
  const dc = (name) => cleanText(meta ? all(meta, name)[0]?.textContent ?? '' : '');
  const manifest = new Map();
  for (const it of kids(first(opf, 'manifest') ?? opf, 'item')) manifest.set(it.getAttribute('id'), it);
  const spine = kids(first(opf, 'spine') ?? opf, 'itemref');

  const blocks = [];
  let encrypted = 0;
  let chars = 0;
  let truncated = false;
  for (const ref of spine) {
    const item = manifest.get(ref.getAttribute('idref'));
    if (!item) continue;
    if (/(^|\s)nav(\s|$)/.test(item.getAttribute('properties') ?? '')) continue;
    if (!/x?html/i.test(item.getAttribute('media-type') ?? '')) continue;
    const file = files[resolve(dir, item.getAttribute('href') ?? '')];
    if (!file) continue;
    const remaining = LIMITS.MAX_TEXT_CHARS - chars;
    if (remaining <= 0 || blocks.length >= LIMITS.MAX_BLOCKS) {
      truncated = true;
      break;
    }
    const text = utf8(file);
    if (looksEncrypted(text)) {
      encrypted += 1;
      continue;
    }
    let res;
    try {
      res = extractBlocks(parseChapter(text).body, { maxChars: remaining });
    } catch {
      continue; // one broken chapter should not lose the book
    }
    for (const b of res.blocks) {
      chars += b.text.length;
      blocks.push({ ...b, id: blocks.length });
    }
    if (res.truncatedAt !== undefined || (res.blocks.length && chars >= LIMITS.MAX_TEXT_CHARS)) {
      truncated = true;
      break;
    }
  }
  // A rights file plus no readable text means the chapters are encrypted in a way encryption.xml
  // did not declare (Adobe, Readium LCP, Apple, Kobo). Say so plainly rather than "unreadable".
  if (!blocks.length && (encrypted || hasDrmMarkers(files))) throw new DocumentError('drm');
  return { title: dc('title'), author: dc('creator'), blocks, truncated };
}
