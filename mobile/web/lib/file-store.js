// SPDX-License-Identifier: GPL-3.0-or-later
// The original bytes of PDFs, kept on the phone so Pages view can draw the real pages. Keyed by the
// same SHA-256 as the opened-document cache. Capped at about 300 MB; the least recently used goes
// first. Removed with the library item. Never leaves the phone.
// Two stores in one database: 'files' holds the bytes, 'index' holds the small size and last-used
// rows, so working out what to evict never has to read a whole PDF.

export const FILE_STORE = Object.freeze({ DB: 'lector-files', FILES: 'files', INDEX: 'index', MAX_BYTES: 300 * 1024 * 1024 });

/** @param {IDBFactory} [idb] @param {{maxBytes?: number}} [opts] */
export function createFileStore(idb = globalThis.indexedDB, { maxBytes = FILE_STORE.MAX_BYTES } = {}) {
  let dbp = null;
  const db = () =>
    (dbp ??= new Promise((resolve, reject) => {
      const req = idb.open(FILE_STORE.DB, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(FILE_STORE.FILES, { keyPath: 'key' });
        req.result.createObjectStore(FILE_STORE.INDEX, { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  /** Runs fn(files, index) in one transaction; resolves with fn's returned request's result, if any. */
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction([FILE_STORE.FILES, FILE_STORE.INDEX], mode);
      const out = fn(t.objectStore(FILE_STORE.FILES), t.objectStore(FILE_STORE.INDEX));
      t.oncomplete = () => resolve(out && typeof out === 'object' && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  const rows = async () => {
    const r = await tx('readonly', (_f, i) => i.getAll());
    return Array.isArray(r) ? r : [];
  };
  const drop = (keys) => tx('readwrite', (f, i) => keys.forEach((k) => { f.delete(k); i.delete(k); }));

  async function evict(keep) {
    const all = await rows();
    let total = all.reduce((n, r) => n + r.size, 0);
    if (total <= maxBytes) return;
    const gone = [];
    for (const r of all.filter((x) => x.key !== keep).sort((a, b) => a.lastUsed - b.lastUsed)) {
      if (total <= maxBytes) break;
      gone.push(r.key);
      total -= r.size;
    }
    if (gone.length) await drop(gone);
  }

  return {
    /** Keeps a file. Returns false when it is bigger than the whole cap. */
    async put(key, bytes, now = Date.now()) {
      if (bytes.byteLength > maxBytes) return false;
      await tx('readwrite', (f, i) => {
        f.put({ key, bytes });
        i.put({ key, size: bytes.byteLength, lastUsed: now });
      });
      await evict(key);
      return true;
    },
    /** The file's bytes (Uint8Array) or null. Counts as a use. */
    async get(key, now = Date.now()) {
      const row = await tx('readonly', (f) => f.get(key));
      if (!row) return null;
      tx('readwrite', (_f, i) => i.put({ key, size: row.bytes.byteLength, lastUsed: now })).catch(() => {});
      return row.bytes instanceof Uint8Array ? row.bytes : new Uint8Array(row.bytes);
    },
    async has(key) {
      return Boolean(await tx('readonly', (_f, i) => i.get(key)));
    },
    async remove(key) {
      await drop([key]);
    },
    /** Drops every file whose key is not in `keep` (its library item is gone). Returns how many. */
    async keepOnly(keep) {
      const set = new Set(keep);
      const gone = (await rows()).filter((r) => !set.has(r.key)).map((r) => r.key);
      if (gone.length) await drop(gone);
      return gone.length;
    },
    async clear() {
      await tx('readwrite', (f, i) => {
        f.clear();
        i.clear();
      });
    },
    async stats() {
      const all = await rows();
      return { count: all.length, bytes: all.reduce((n, r) => n + r.size, 0) };
    },
  };
}
