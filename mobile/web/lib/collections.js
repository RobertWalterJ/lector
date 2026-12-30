// SPDX-License-Identifier: GPL-3.0-or-later
// Shelves: named collections with an icon colour, tags, which library items are on which shelf, and
// a reading state (unread, reading, finished). Kept on the phone only (IndexedDB 'lector-shelves').
// An item key is the library id (the same key the history and notes use), so shelves follow the
// item. Titles and authors are copied onto the shelf record so a list can be sorted without
// opening the library.
//
//   const shelves = createShelves();
//   const fav = await shelves.createCollection({ name: 'Favourites', color: 'amber' });
//   await shelves.addToCollection(itemKey, fav.id, { title, author });
//   await shelves.setState(itemKey, 'reading', { title, author });
//   await shelves.list({ collection: fav.id, state: 'reading', sort: 'author' });
// Backup: exportData() and restore(data) are called by lib/backup.js (the optional `shelves` section).

import { lazyOpen } from './idb-open.js';

export const SHELVES = Object.freeze({
  DB: 'lector-shelves',
  COLLECTIONS: 'collections',
  ITEMS: 'items',
  STATES: Object.freeze(['unread', 'reading', 'finished']),
  COLORS: Object.freeze(['ink', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'plum']),
  MAX_COLLECTIONS: 60,
  MAX_TAGS_PER_ITEM: 20,
  MAX_NAME: 60,
  MAX_TAG: 40,
});

const newId = () => (globalThis.crypto?.randomUUID?.() ?? `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Only text (or a number) becomes a name: a damaged row holding an object must not show as "[object Object]".
const clip = (v, n) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, n);

export const cleanTag = (t) => clip(t, SHELVES.MAX_TAG).toLowerCase();
export const cleanColor = (c) => (SHELVES.COLORS.includes(c) ? c : /^#[0-9a-f]{6}$/i.test(String(c)) ? String(c).toLowerCase() : 'ink');
export const cleanState = (s) => (SHELVES.STATES.includes(s) ? s : 'unread');

/** @typedef {{id: string, name: string, color: string, createdAt: number}} Collection */
/** @typedef {{itemKey: string, title: string, author: string, collections: string[], tags: string[], state: 'unread'|'reading'|'finished', updatedAt: number}} ShelfItem */

export function cleanCollection(c) {
  if (!isObj(c) || typeof c.id !== 'string' || !c.id || c.id.length > 100) return null;
  const name = clip(c.name, SHELVES.MAX_NAME);
  if (!name) return null;
  return { id: c.id, name, color: cleanColor(c.color), createdAt: Number.isFinite(c.createdAt) ? c.createdAt : Date.now() };
}

export function cleanShelfItem(r) {
  if (!isObj(r) || typeof r.itemKey !== 'string' || !r.itemKey || r.itemKey.length > 2000) return null;
  const tags = [...new Set((Array.isArray(r.tags) ? r.tags : []).map(cleanTag).filter(Boolean))].slice(0, SHELVES.MAX_TAGS_PER_ITEM);
  const collections = [...new Set((Array.isArray(r.collections) ? r.collections : []).filter((x) => typeof x === 'string' && x))];
  return { itemKey: r.itemKey, title: clip(r.title, 500), author: clip(r.author, 500), collections, tags, state: cleanState(r.state), updatedAt: Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now() };
}

const collator = new Intl.Collator('en-CA', { sensitivity: 'base', numeric: true });
// "The" and "A" do not count when sorting titles; authors sort by surname when written "Surname, Given".
const sortTitle = (t) => t.replace(/^(the|a|an)\s+/i, '');
const sortAuthor = (a) => (a.includes(',') ? a : a.split(' ').slice(-1).concat(a.split(' ').slice(0, -1)).join(' '));

/** @param {ShelfItem[]} items @param {'title'|'author'|'recent'} sort */
export function sortItems(items, sort = 'title') {
  const by = {
    title: (a, b) => collator.compare(sortTitle(a.title), sortTitle(b.title)) || collator.compare(a.author, b.author),
    author: (a, b) => collator.compare(sortAuthor(a.author), sortAuthor(b.author)) || collator.compare(sortTitle(a.title), sortTitle(b.title)),
    recent: (a, b) => b.updatedAt - a.updatedAt,
  }[sort] ?? (() => 0);
  return [...items].sort(by);
}

/** IndexedDB-backed shelves. `idb` is injectable for tests. */
export function createShelves(idb = globalThis.indexedDB, { now = () => Date.now() } = {}) {
  const db = lazyOpen(idb, SHELVES.DB, 1, (d) => {
    d.createObjectStore(SHELVES.COLLECTIONS, { keyPath: 'id' });
    d.createObjectStore(SHELVES.ITEMS, { keyPath: 'itemKey' });
  });
  const tx = async (stores, mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(stores, mode);
      const out = fn(...[].concat(stores).map((s) => t.objectStore(s)));
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  // Rows read back go through the same cleaners as rows written: a damaged one is mended or left out, never thrown at the screen.
  const allCollections = async () => ((await tx(SHELVES.COLLECTIONS, 'readonly', (s) => s.getAll())) ?? []).map(cleanCollection).filter(Boolean);
  const allItems = async () => ((await tx(SHELVES.ITEMS, 'readonly', (s) => s.getAll())) ?? []).map(cleanShelfItem).filter(Boolean);
  const getItem = async (itemKey) => cleanShelfItem(await tx(SHELVES.ITEMS, 'readonly', (s) => s.get(itemKey)));

  /** Reads the item (or starts a blank one), applies `change`, and saves it. A blank, unshelved, untagged, unread item is not kept. */
  const update = async (itemKey, meta, change) => {
    const row = (await getItem(itemKey)) ?? { itemKey, title: '', author: '', collections: [], tags: [], state: 'unread', updatedAt: 0 };
    if (meta?.title) row.title = meta.title;
    if (meta?.author !== undefined && meta?.author !== null) row.author = meta.author;
    change(row);
    const next = cleanShelfItem({ ...row, updatedAt: now() });
    if (!next.collections.length && !next.tags.length && next.state === 'unread') await tx(SHELVES.ITEMS, 'readwrite', (s) => s.delete(itemKey));
    else await tx(SHELVES.ITEMS, 'readwrite', (s) => s.put(next));
    return next;
  };

  const api = {
    /** @returns {Promise<Collection>} */
    async createCollection({ name, color = 'ink' }) {
      const clean = clip(name, SHELVES.MAX_NAME);
      if (!clean) throw new Error('A shelf needs a name.');
      const existing = await allCollections();
      if (existing.length >= SHELVES.MAX_COLLECTIONS) throw new Error('That is the most shelves Lector can keep.');
      const hit = existing.find((c) => c.name.toLowerCase() === clean.toLowerCase());
      if (hit) return hit; // the same name is the same shelf
      const rec = { id: newId(), name: clean, color: cleanColor(color), createdAt: now() };
      await tx(SHELVES.COLLECTIONS, 'readwrite', (s) => s.put(rec));
      return rec;
    },
    /** Collections in the order they were made. */
    async collections() {
      return (await allCollections()).sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
    },
    async updateCollection(id, patch) {
      const rows = await allCollections();
      const row = rows.find((c) => c.id === id);
      if (!row) return null;
      const next = { ...row };
      if (patch.name !== undefined && clip(patch.name, SHELVES.MAX_NAME)) next.name = clip(patch.name, SHELVES.MAX_NAME);
      if (patch.color !== undefined) next.color = cleanColor(patch.color);
      await tx(SHELVES.COLLECTIONS, 'readwrite', (s) => s.put(next));
      return next;
    },
    /** Deletes the shelf only; the books stay in the library. */
    async deleteCollection(id) {
      const items = (await allItems()).filter((i) => i.collections.includes(id));
      await tx([SHELVES.COLLECTIONS, SHELVES.ITEMS], 'readwrite', (c, i) => {
        c.delete(id);
        for (const it of items) {
          const next = { ...it, collections: it.collections.filter((x) => x !== id) };
          if (!next.collections.length && !next.tags.length && next.state === 'unread') i.delete(it.itemKey);
          else i.put(next);
        }
      });
    },
    addToCollection: (itemKey, collectionId, meta) => update(itemKey, meta, (r) => { if (!r.collections.includes(collectionId)) r.collections = [...r.collections, collectionId]; }),
    removeFromCollection: (itemKey, collectionId, meta) => update(itemKey, meta, (r) => { r.collections = r.collections.filter((x) => x !== collectionId); }),
    /** @param {'unread'|'reading'|'finished'} state */
    setState: (itemKey, state, meta) => update(itemKey, meta, (r) => { r.state = cleanState(state); }),
    setTags: (itemKey, tags, meta) => update(itemKey, meta, (r) => { r.tags = [...tags]; }),
    /** Keeps the title and author current when the library item changes. A no-op for an item with no shelf record. */
    async touchMeta(itemKey, meta) {
      const row = await getItem(itemKey);
      return row ? update(itemKey, meta, () => {}) : null;
    },
    /** What is known about one item: shelves, tags and state. Unknown items are unread, on no shelf. */
    async get(itemKey) {
      return (await getItem(itemKey)) ?? { itemKey, title: '', author: '', collections: [], tags: [], state: 'unread', updatedAt: 0 };
    },
    /**
     * Shelf records, filtered and sorted. Items with no record are unread and on no shelf, so
     * `state: 'unread'` and `collection` queries only see items that have a record; the UI joins
     * with the library list for the rest.
     * @param {{collection?: string, state?: string, tag?: string, sort?: 'title'|'author'|'recent'}} [q]
     */
    async list({ collection, state, tag, sort = 'title' } = {}) {
      let rows = await allItems();
      if (collection) rows = rows.filter((r) => r.collections.includes(collection));
      if (state) rows = rows.filter((r) => r.state === state);
      if (tag) rows = rows.filter((r) => r.tags.includes(cleanTag(tag)));
      return sortItems(rows, sort);
    },
    /** Every tag in use, with how many items carry it, most used first. */
    async tags() {
      const counts = new Map();
      for (const r of await allItems()) for (const t of r.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
      return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    },
    /** Item counts per collection id and per state, for the chips. */
    async counts() {
      const out = { collections: {}, states: { unread: 0, reading: 0, finished: 0 } };
      for (const r of await allItems()) {
        out.states[r.state]++;
        for (const c of r.collections) out.collections[c] = (out.collections[c] ?? 0) + 1;
      }
      return out;
    },
    /** When an item leaves the library. */
    async removeItem(itemKey) {
      await tx(SHELVES.ITEMS, 'readwrite', (s) => s.delete(itemKey));
    },

    // ---- backup (lib/backup.js: the optional `shelves` section) ----
    /** @returns {Promise<{collections: Collection[], items: ShelfItem[]}>} */
    async exportData() {
      return { collections: await api.collections(), items: await allItems() };
    },
    /**
     * Merges a backup's shelves in. Shelves with the same id are kept as they are here; items are
     * added, or replace the local record only when the backup's was changed more recently.
     * Shelves with the same name are one shelf. Items pointing at a shelf that does not exist lose that membership.
     * @returns {Promise<{collections: number, items: number}>} how many were added or updated
     */
    async restore(data) {
      if (!isObj(data)) return { collections: 0, items: 0 };
      const cols = (Array.isArray(data.collections) ? data.collections : []).map(cleanCollection).filter(Boolean).slice(0, SHELVES.MAX_COLLECTIONS);
      const items = (Array.isArray(data.items) ? data.items : []).map(cleanShelfItem).filter(Boolean);
      const haveCols = new Map((await allCollections()).map((c) => [c.id, c]));
      const byName = new Map([...haveCols.values()].map((c) => [c.name.toLowerCase(), c.id]));
      const newCols = cols.filter((c) => !haveCols.has(c.id) && !byName.has(c.name.toLowerCase()));
      // A backup shelf with the same name as one here is the same shelf: its items move onto ours.
      const remap = new Map(cols.filter((c) => !haveCols.has(c.id) && byName.has(c.name.toLowerCase())).map((c) => [c.id, byName.get(c.name.toLowerCase())]));
      const known = new Set([...haveCols.keys(), ...newCols.map((c) => c.id)]);
      const haveItems = new Map((await allItems()).map((r) => [r.itemKey, r]));
      const writes = [];
      for (const it of items) {
        const fixed = { ...it, collections: [...new Set(it.collections.map((c) => remap.get(c) ?? c).filter((c) => known.has(c)))] };
        const old = haveItems.get(it.itemKey);
        if (!old || fixed.updatedAt > old.updatedAt) writes.push(fixed);
      }
      if (newCols.length || writes.length) {
        await tx([SHELVES.COLLECTIONS, SHELVES.ITEMS], 'readwrite', (c, i) => {
          newCols.forEach((x) => c.put(x));
          writes.forEach((x) => i.put(x));
        });
      }
      return { collections: newCols.length, items: writes.length };
    },
  };
  return api;
}
