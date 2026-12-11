// SPDX-License-Identifier: GPL-3.0-or-later
// Recent items: what Robert has opened, so he can go back to it. Kept on the phone only
// (IndexedDB, excluded from Android backup), at most 30 items, each for 30 days after it was last
// opened, and cleared with one button. Unlike the extension, the text is kept with the item, so a
// recent item opens without fetching the page again; that text never leaves the phone.

import { lazyOpen } from './idb-open.js';

export const HISTORY = Object.freeze({ MAX_ITEMS: 30, MAX_AGE_DAYS: 30, DB: 'lector-history', STORE: 'items' });
const DAY_MS = 86_400_000;

/**
 * Keeps the newest items, drops anything not opened for MAX_AGE_DAYS (or `maxAgeDays`; Infinity keeps all).
 * @param {{id: string, openedAt: number}[]} items
 * @returns {{keep: object[], drop: string[]}}
 */
export function prune(items, now = Date.now(), maxAgeDays = HISTORY.MAX_AGE_DAYS) {
  const cutoff = now - maxAgeDays * DAY_MS;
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

/** How far through an item is, 0 to 1. Not started is 0; the last sentence is 1. */
export function progressOf(item) {
  const total = Number(item?.sentences) || 0;
  if (total < 2) return 0;
  return Math.min(1, Math.max(0, (Number(item.position) || 0) / (total - 1)));
}

/** A document with at least this many sentences is shelved as a book (a long PDF, say), not a paper. */
export const BOOK_MIN_SENTENCES = 2500;

export const FILTERS = Object.freeze(['all', 'papers', 'books']);

/**
 * Which shelf an item belongs on: 'books' for anything opened as a book (EPUB and the like), and for a
 * document long enough to be one; 'papers' for everything else (web pages, pasted text, articles,
 * shorter PDFs and Word files). Uses `sentences`, which the list keeps (the text itself it drops).
 */
export function shelfKindOf(item) {
  if (item?.book) return 'books';
  if (item?.kind === 'document' && (Number(item.sentences) || 0) >= BOOK_MIN_SENTENCES) return 'books';
  return 'papers';
}

/** Library tabs: all, papers or books (see shelfKindOf). */
export function filterItems(items, filter = 'all') {
  return filter === 'papers' || filter === 'books' ? items.filter((i) => shelfKindOf(i) === filter) : [...items];
}

/** 'recent' = last opened first; 'title' = A to Z, ignoring case and accents. */
export function sortItems(items, sort = 'recent') {
  const list = [...items];
  if (sort === 'title') {
    const c = new Intl.Collator('en-CA', { sensitivity: 'base', numeric: true });
    return list.sort((a, b) => c.compare(a.title || '', b.title || ''));
  }
  return list.sort((a, b) => b.openedAt - a.openedAt);
}

/** Items whose title or source contains every word typed. */
export function searchItems(items, query) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  return items.filter((i) => {
    const hay = `${i.title ?? ''} ${i.source ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * A row read back from storage, made safe to use: a damaged row (a field of the wrong type, a missing list) is
 * repaired where it can be and dropped (null) where it cannot, so one bad row never hides the whole Library.
 */
export function cleanItem(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.id !== 'string' || !r.id) return null;
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const str = (v) => (typeof v === 'string' ? v : '');
  const blocks = Array.isArray(r.blocks) ? r.blocks.filter((b) => b && typeof b === 'object' && typeof b.text === 'string') : [];
  const openedAt = num(r.openedAt, num(r.addedAt, 0));
  const out = {
    ...r,
    kind: typeof r.kind === 'string' && r.kind ? r.kind : 'text',
    url: str(r.url),
    title: str(r.title),
    source: str(r.source),
    blocks,
    position: Math.max(0, Math.trunc(num(r.position, 0))),
    sentences: Math.max(0, Math.trunc(num(r.sentences, 0))),
    addedAt: num(r.addedAt, openedAt),
    openedAt,
  };
  for (const k of ['cover', 'origin', 'author']) if (k in out && typeof out[k] !== 'string') delete out[k];
  for (const k of ['pdf', 'book', 'notes']) if (k in out && (out[k] === null || typeof out[k] !== 'object' || Array.isArray(out[k]))) delete out[k];
  return out;
}

/** IndexedDB-backed list. `idb` is injectable for tests. */
export function createHistory(idb = globalThis.indexedDB) {
  let maxAgeDays = HISTORY.MAX_AGE_DAYS;
  const db = lazyOpen(idb, HISTORY.DB, 1, (d) => d.createObjectStore(HISTORY.STORE, { keyPath: 'id' }));
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(HISTORY.STORE, mode);
      const store = t.objectStore(HISTORY.STORE);
      const out = fn(store);
      t.oncomplete = () => resolve(out && typeof out === 'object' && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  /**
   * Read, change and write one item inside ONE transaction, so two changes made at the same moment (the reading
   * position and the view, say) can never overwrite each other with a stale copy. `change(item|null)` returns the
   * item to store, or null to store nothing.
   */
  const modify = async (id, change) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(HISTORY.STORE, 'readwrite');
      const store = t.objectStore(HISTORY.STORE);
      let out = null;
      const got = store.get(id);
      got.onsuccess = () => {
        try {
          out = change(cleanItem(got.result));
          if (out) store.put(out);
        } catch (e) {
          t.abort();
          reject(e);
        }
      };
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };

  async function all() {
    const items = await tx('readonly', (s) => s.getAll());
    return (Array.isArray(items) ? items : []).map(cleanItem).filter(Boolean);
  }

  return {
    /** Days an item is kept after it was last opened. Infinity keeps items until they are removed. */
    setMaxAge(days) {
      maxAgeDays = days > 0 ? days : HISTORY.MAX_AGE_DAYS;
    },
    /** Recent items, newest first, without their text. Prunes as a side effect. */
    async list(now = Date.now()) {
      const { keep, drop } = prune(await all(), now, maxAgeDays);
      if (drop.length) await tx('readwrite', (s) => drop.forEach((id) => s.delete(id)));
      // A book's section map is big and only the reader needs it, so the list carries just the key and format.
      return keep.map(({ blocks, ...meta }) => ({ ...meta, ...(meta.book ? { book: { key: meta.book.key, format: meta.book.format } } : {}), progress: progressOf(meta) }));
    },
    async get(id) {
      return cleanItem(await tx('readonly', (s) => s.get(id)));
    },
    /** Adds or refreshes an item. Returns its id. */
    async save({ kind, url = '', title, source = '', blocks, position = 0, sentences = 0, notes = null, cover = '', origin = '', pdf = null, author = '', book = null }, now = Date.now()) {
      const id = itemKey({ kind, url, blocks });
      await modify(id, (old) => ({ id, kind, url, title, source, blocks, position: old?.position ?? position, sentences, ...(notes ? { notes } : {}), ...((cover || old?.cover) ? { cover: cover || old.cover } : {}), ...((origin || old?.origin) ? { origin: origin || old.origin } : {}), ...((pdf || old?.pdf) ? { pdf: pdf || old.pdf } : {}), ...((author || old?.author) ? { author: author || old.author } : {}), ...((book || old?.book) ? { book: book || old.book } : {}), ...(old?.view ? { view: old.view } : {}), ...(typeof old?.academic === 'boolean' ? { academic: old.academic } : {}), addedAt: old?.addedAt ?? now, openedAt: now }));
      await this.list(now);
      return id;
    },
    /** Remembers the sentence reached, so the item opens where Robert left off. */
    async setPosition(id, position, sentences) {
      await modify(id, (item) => {
        if (!item) return null;
        const total = sentences || item.sentences;
        const at = Math.max(0, Math.trunc(Number(position) || 0));
        return { ...item, position: total > 0 ? Math.min(at, total - 1) : at, ...(sentences ? { sentences } : {}) };
      });
    },
    /** Changes a few fields of an item (for example whether academic mode is on). */
    async patch(id, fields) {
      await modify(id, (item) => (item ? { ...item, ...fields } : null));
    },
    /** Puts a removed item back exactly as it was (the Undo after a removal). */
    async restore(item) {
      if (!item?.id) return;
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
