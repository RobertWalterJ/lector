// SPDX-License-Identifier: GPL-3.0-or-later
// EPUB: container.xml -> OPF -> spine order; each chapter goes through the same neutralise and
// extractBlocks as a web page. DRM-free books only (see isDrm).
import { cleanText, extractBlocks, neutralise } from '../extractor/blocks.js';
import { LIMITS } from '../constants.js';
import { DocumentError } from './errors.js';
import { all, first, kids, parseXml, utf8 } from './zip.js';

// Font obfuscation is not DRM: books ship with it for their own fonts.
const FONT_ALGOS = /^(http:\/\/www\.idpf\.org\/2008\/embedding|http:\/\/ns\.adobe\.com\/pdf\/enc#RC)$/;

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

function resolve(baseDir, href) {
  const clean = decodeURI(href.split('#')[0].split('?')[0]);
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
    const d = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    if (d.documentElement && !d.getElementsByTagName('parsererror').length && d.body) doc = d;
  } catch {
    /* fall back below */
  }
  doc ??= new DOMParser().parseFromString(text, 'text/html');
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
    let res;
    try {
      res = extractBlocks(parseChapter(utf8(file)).body, { maxChars: remaining });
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
  return { title: dc('title'), author: dc('creator'), blocks, truncated };
}
