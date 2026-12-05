// SPDX-License-Identifier: GPL-3.0-or-later
// Unzips only the text parts of an EPUB or Word file (fflate, no network). Pictures, fonts and
// anything large are never expanded, and a file that would expand past the cap is refused.
import { unzipSync } from 'fflate';
import { DocumentError } from './errors.js';

export const MAX_PART_BYTES = 40 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const WANTED = /(^mimetype$|\.(x?html?|xml|opf|ncx|rels)$)/i;

/** @param {Uint8Array} bytes @returns {Record<string, Uint8Array>} */
export function unzipText(bytes) {
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter(f) {
        if (!WANTED.test(f.name)) return false;
        if (f.originalSize > MAX_PART_BYTES) throw new DocumentError('too-big');
        total += f.originalSize;
        if (total > MAX_TOTAL_BYTES) throw new DocumentError('too-big');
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

/** XML to a Document with DOMParser; a parse error is an unreadable file. */
export function parseXml(text, type = 'application/xml') {
  const doc = new DOMParser().parseFromString(text, type);
  if (!doc.documentElement || doc.getElementsByTagName('parsererror').length) throw new DocumentError('unreadable', 'xml');
  return doc;
}

/** Direct element children by local name (namespace prefixes vary). */
export const kids = (el, name) => [...el.children].filter((c) => c.localName === name);
export const first = (el, name) => kids(el, name)[0] ?? null;
export const all = (el, name) => [...el.getElementsByTagName('*')].filter((c) => c.localName === name);
