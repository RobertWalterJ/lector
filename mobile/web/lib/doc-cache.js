// SPDX-License-Identifier: GPL-3.0-or-later
// Opened documents, kept on the phone so a PDF or EPUB that took a while to read opens again at
// once. Stores whatever openFileBytes returns (structured-clone safe), keyed by a SHA-256 of the
// file's bytes. Capped at about 150 MB; the least recently used goes first. Never leaves the phone.

import { lazyOpen } from './idb-open.js';

export const DOC_CACHE = Object.freeze({ DB: 'lector-docs', STORE: 'docs', MAX_BYTES: 150 * 1024 * 1024 });

/** Rough size in bytes of a structured-clone value (strings count as two bytes a character). */
export function sizeOf(value) {
  const seen = new Set();
  const walk = (v) => {
    if (typeof v === 'string') return v.length * 2;
    if (typeof v === 'number') return 8;
    if (typeof v === 'boolean' || v == null) return 4;
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return v.byteLength;
    if (typeof v !== 'object' || seen.has(v)) return 0;
    seen.add(v);
    let n = 16;
    for (const k of Array.isArray(v) ? v.keys() : Object.keys(v)) n += (Array.isArray(v) ? 0 : String(k).length * 2) + walk(v[k]);
    return n;
  };
  return walk(value);
}

/** True for something that can be opened as a document: a list of blocks that each carry text. */
export function validDoc(d) {
  return Boolean(d) && typeof d === 'object'
    && Array.isArray(d.blocks) && d.blocks.length > 0 && d.blocks.every((b) => b && typeof b === 'object' && typeof b.text === 'string');
}

/**
 * IndexedDB-backed cache. `idb` is injectable for tests.
 * @param {IDBFactory} [idb]
 * @param {{maxBytes?: number}} [opts]
 */
export function createDocCache(idb = globalThis.indexedDB, { maxBytes = DOC_CACHE.MAX_BYTES } = {}) {
  const db = lazyOpen(idb, DOC_CACHE.DB, 1, (d) => d.createObjectStore(DOC_CACHE.STORE, { keyPath: 'key' }));
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(DOC_CACHE.STORE, mode);
      const out = fn(t.objectStore(DOC_CACHE.STORE));
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  // Rows read back are checked: a damaged one (no size, no time) is mended so the size sums stay numbers.
  const all = async () => {
    const rows = await tx('readonly', (s) => s.getAll());
    return (Array.isArray(rows) ? rows : [])
      .filter((r) => r && typeof r === 'object' && typeof r.key === 'string')
      .map((r) => ({ ...r, size: Number.isFinite(r.size) && r.size >= 0 ? r.size : 0, lastUsed: Number.isFinite(r.lastUsed) ? r.lastUsed : 0 }));
  };

  async function evict(keep) {
    const rows = await all();
    let total = rows.reduce((n, r) => n + r.size, 0);
    if (total <= maxBytes) return;
    const oldestFirst = rows.filter((r) => r.key !== keep).sort((a, b) => a.lastUsed - b.lastUsed);
    const drop = [];
    for (const r of oldestFirst) {
      if (total <= maxBytes) break;
      drop.push(r.key);
      total -= r.size;
    }
    if (drop.length) await tx('readwrite', (s) => drop.forEach((k) => s.delete(k)));
  }

  return {
    /** SHA-256 of the file's bytes, as lower-case hex. */
    async keyFor(bytes) {
      const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    },
    /** The cached document, or null. Counts as a use. */
    async get(key, now = Date.now()) {
      const row = await tx('readonly', (s) => s.get(key));
      if (!row) return null;
      // A cached document that is not the shape of one (partial write, older version) is thrown away, and the file is read again.
      if (!validDoc(row.doc)) {
        await tx('readwrite', (s) => s.delete(key)).catch(() => {});
        return null;
      }
      await tx('readwrite', (s) => s.put({ ...row, lastUsed: now })).catch(() => {});
      return row.doc;
    },
    /** Stores a document. A document larger than the whole cap is not kept. Returns true if kept. */
    async put(key, doc, now = Date.now()) {
      const size = sizeOf(doc);
      if (size > maxBytes) return false;
      await tx('readwrite', (s) => s.put({ key, doc, size, lastUsed: now }));
      await evict(key);
      return true;
    },
    async remove(key) {
      await tx('readwrite', (s) => s.delete(key));
    },
    async clear() {
      await tx('readwrite', (s) => s.clear());
    },
    /** @returns {Promise<{count: number, bytes: number}>} */
    async stats() {
      const rows = await all();
      return { count: rows.length, bytes: rows.reduce((n, r) => n + r.size, 0) };
    },
  };
}
