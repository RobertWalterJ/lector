// SPDX-License-Identifier: GPL-3.0-or-later
// Unzips only the text parts of an EPUB or Word file (fflate, no network). Pictures, fonts and
// anything large are never expanded, and a file that would expand past a cap is refused. Nothing
// here writes to disk, so a name like ../../x cannot land anywhere; such names are dropped anyway,
// so they cannot stand in for a real part (a fake META-INF/container.xml, say).
import { unzipSync } from 'fflate';
import { DocumentError } from './errors.js';
import { DOC_LIMITS, hasDangerousEntities, markupDepth } from './limits.js';

export const MAX_PART_BYTES = DOC_LIMITS.ZIP_MAX_PART_BYTES;
export const MAX_TOTAL_BYTES = DOC_LIMITS.ZIP_MAX_TOTAL_BYTES;
const WANTED = /(^mimetype$|\.(x?html?|xml|opf|ncx|rels|fb2)$)/i;

/** A zip entry name that stays inside the archive: no "..", no absolute path, no backslash, no control characters. */
export function isSafeEntryName(name) {
  if (typeof name !== 'string' || !name || name.length > DOC_LIMITS.ZIP_MAX_NAME) return false;
  if (/[\\\0-\x1f\x7f]/.test(name)) return false;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  return !name.split('/').some((p) => p === '..');
}

/**
 * Looks at every entry's header without expanding anything and refuses a zip that is a bomb: too
 * many entries, an entry or total that declares too much, or an entry that expands far too much.
 * Returns the names that are safe to read.
 * @param {Uint8Array} bytes
 * @returns {{names: string[], entries: number}}
 */
export function inspectZip(bytes) {
  const names = [];
  let entries = 0;
  let declared = 0;
  try {
    unzipSync(bytes, {
      filter(f) {
        entries += 1;
        if (entries > DOC_LIMITS.ZIP_MAX_ENTRIES) throw new DocumentError('too-big', 'entries');
        declared += f.originalSize;
        if (declared > DOC_LIMITS.ZIP_MAX_DECLARED_BYTES) throw new DocumentError('too-big', 'declared');
        if (f.originalSize > DOC_LIMITS.ZIP_MAX_PART_BYTES * 4) throw new DocumentError('too-big', 'part');
        if (f.originalSize > DOC_LIMITS.ZIP_RATIO_FLOOR && f.originalSize / Math.max(1, f.size) > DOC_LIMITS.ZIP_MAX_RATIO) throw new DocumentError('too-big', 'ratio');
        if (isSafeEntryName(f.name)) names.push(f.name);
        return false; // nothing is expanded here
      },
    });
  } catch (e) {
    if (e instanceof DocumentError) throw e;
    throw new DocumentError('unreadable', e?.message);
  }
  return { names, entries };
}

/** @param {Uint8Array} bytes @returns {Record<string, Uint8Array>} */
export function unzipText(bytes) {
  let total = 0;
  let entries = 0;
  let declared = 0;
  try {
    return unzipSync(bytes, {
      filter(f) {
        entries += 1;
        if (entries > DOC_LIMITS.ZIP_MAX_ENTRIES) throw new DocumentError('too-big', 'entries');
        declared += f.originalSize;
        if (declared > DOC_LIMITS.ZIP_MAX_DECLARED_BYTES) throw new DocumentError('too-big', 'declared');
        if (f.originalSize > DOC_LIMITS.ZIP_RATIO_FLOOR && f.originalSize / Math.max(1, f.size) > DOC_LIMITS.ZIP_MAX_RATIO) throw new DocumentError('too-big', 'ratio');
        if (!WANTED.test(f.name) || !isSafeEntryName(f.name)) return false;
        if (f.originalSize > MAX_PART_BYTES) throw new DocumentError('too-big', 'part');
        total += f.originalSize;
        if (total > MAX_TOTAL_BYTES) throw new DocumentError('too-big', 'total');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof DocumentError) throw e;
    throw new DocumentError('unreadable', e?.message);
  }
}

const decoder = new TextDecoder('utf-8');
export const utf8 = (u8) => decoder.decode(u8 ?? new Uint8Array()).replace(/^﻿/, '');

/**
 * Checks one XML or XHTML text before it is parsed: not absurdly long, not nested too deeply, no
 * external or recursive entities. Throws DocumentError('unreadable') or ('too-big').
 */
export function assertSafeMarkup(text) {
  if (text.length > DOC_LIMITS.XML_MAX_CHARS) throw new DocumentError('too-big', 'xml');
  if (hasDangerousEntities(text)) throw new DocumentError('unreadable', 'entities');
  try {
    markupDepth(text);
  } catch {
    throw new DocumentError('unreadable', 'depth');
  }
}

/** XML to a Document with DOMParser; a parse error is an unreadable file. */
export function parseXml(text, type = 'application/xml') {
  assertSafeMarkup(text);
  const doc = new DOMParser().parseFromString(text, type);
  if (!doc.documentElement || doc.getElementsByTagName('parsererror').length) throw new DocumentError('unreadable', 'xml');
  return doc;
}

/** Direct element children by local name (namespace prefixes vary). */
export const kids = (el, name) => [...el.children].filter((c) => c.localName === name);
export const first = (el, name) => kids(el, name)[0] ?? null;
export const all = (el, name) => [...el.getElementsByTagName('*')].filter((c) => c.localName === name);
