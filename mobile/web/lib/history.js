// SPDX-License-Identifier: GPL-3.0-or-later
// Recent items: what Robert has opened, so he can go back to it. Kept on the phone only
// (IndexedDB, excluded from Android backup), at most 30 items, each for 30 days after it was last
// opened, and cleared with one button. Unlike the extension, the text is kept with the item, so a
// recent item opens without fetching the page again; that text never leaves the phone.

export const HISTORY = Object.freeze({ MAX_ITEMS: 30, MAX_AGE_DAYS: 30, DB: 'lector-history', STORE: 'items' });
const DAY_MS = 86_400_000;

/**
 * Keeps the newest items, drops anything not opened for MAX_AGE_DAYS.
 * @param {{id: string, openedAt: number}[]} items
 * @returns {{keep: object[], drop: string[]}}
 */
export function prune(items, now = Date.now()) {
  const cutoff = now - HISTORY.MAX_AGE_DAYS * DAY_MS;
  const sorted = [...items].sort((a, b) => b.openedAt - a.openedAt);
  const keep = [];
  const drop = [];
  for (const it of sorted) {
    if (it.openedAt >= cutoff && keep.length < HISTORY.MAX_ITEMS) keep.push(it);
    else drop.push(it.id);
  }
  return { keep, drop };
}

/**
 * The same address, or the same pasted text, is one item: opening it again updates it. A document
 * is keyed by its content, like pasted text, so reopening it never needs the original file.
 */
export function itemKey({ kind, url, blocks }) {
  if (kind === 'url' && url) return `url:${normaliseUrl(url)}`;
  return `text:${hashText((blocks ?? []).map((b) => b.text).join('\n'))}`;
}

export function normaliseUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const p of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_eid$|ref$)/i.test(p)) u.searchParams.delete(p);
    return u.toString();
  } catch {
    return url;
  }
}

/** Short, stable fingerprint (FNV-1a, 32-bit, hex). Not a security hash; only for matching. */
export function hashText(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16)}-${s.length}`;
}

/** IndexedDB-backed list. `idb` is injectable for tests. */
export function createHistory(idb = globalThis.indexedDB) {
  let dbp = null;
  const db = () =>
    (dbp ??= new Promise((resolve, reject) => {
      const req = idb.open(HISTORY.DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(HISTORY.STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(HISTORY.STORE, mode);
      const store = t.objectStore(HISTORY.STORE);
      const out = fn(store);
      t.oncomplete = () => resolve(out?.result ?? out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };

  async function all() {
    const items = await tx('readonly', (s) => s.getAll());
    return Array.isArray(items) ? items : [];
  }

  return {
    /** Recent items, newest first, without their text. Prunes as a side effect. */
    async list(now = Date.now()) {
      const { keep, drop } = prune(await all(), now);
      if (drop.length) await tx('readwrite', (s) => drop.forEach((id) => s.delete(id)));
      return keep.map(({ blocks, ...meta }) => meta);
    },
    async get(id) {
      return (await tx('readonly', (s) => s.get(id))) ?? null;
    },
    /** Adds or refreshes an item. Returns its id. */
    async save({ kind, url = '', title, source = '', blocks, position = 0, sentences = 0, notes = null }, now = Date.now()) {
      const id = itemKey({ kind, url, blocks });
      const old = await this.get(id);
      const item = { id, kind, url, title, source, blocks, position: old?.position ?? position, sentences, ...(notes ? { notes } : {}), addedAt: old?.addedAt ?? now, openedAt: now };
      await tx('readwrite', (s) => s.put(item));
      await this.list(now);
      return id;
    },
    /** Remembers the sentence reached, so the item opens where Robert left off. */
    async setPosition(id, position, sentences) {
      const item = await this.get(id);
      if (!item) return;
      item.position = position;
      if (sentences) item.sentences = sentences;
      await tx('readwrite', (s) => s.put(item));
    },
    async remove(id) {
      await tx('readwrite', (s) => s.delete(id));
    },
    async clear() {
      await tx('readwrite', (s) => s.clear());
    },
  };
}
