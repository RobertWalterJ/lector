// SPDX-License-Identifier: GPL-3.0-or-later
// The library never deletes by itself except one kind of item (lib/tidy.js), and a removed item leaves nothing behind.
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createHistory } from '../mobile/web/lib/history.js';
import { createNotes } from '../mobile/web/lib/notes.js';
import { createShelves } from '../mobile/web/lib/collections.js';
import { createUpNext } from '../mobile/web/lib/up-next.js';
import { createFileStore } from '../mobile/web/lib/file-store.js';
import { createDocCache } from '../mobile/web/lib/doc-cache.js';
import { tidy, forgetItem } from '../mobile/web/lib/tidy.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 30);
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

function world() {
  const idb = new IDBFactory();
  return { history: createHistory(idb), notes: createNotes(idb), shelves: createShelves(idb), upNext: createUpNext(mem()), fileStore: createFileStore(idb), docCache: createDocCache(idb) };
}
const add = (w, n, daysAgo, extra = {}) => w.history.save({ kind: 'text', title: `T${n}`, blocks: [{ id: 0, type: 'paragraph', text: `Text number ${n}.` }], sentences: 1, ...extra }, NOW - daysAgo * DAY);
const ids = async (w) => (await w.history.list()).map((i) => i.title).sort();

describe('automatic tidying', () => {
  it('never removes an unfinished item, however old, and has no count cap', async () => {
    const w = world();
    for (let i = 0; i < 40; i++) await add(w, i, 100 + i);
    expect(await tidy({ ...w, now: NOW })).toEqual([]);
    expect(await w.history.list()).toHaveLength(40);
  });

  it('removes a finished, unshelved, un-queued, un-noted item last opened over 30 days ago, with all its data', async () => {
    const w = world();
    const id = await add(w, 1, 45, { pdf: { key: 'k1' } });
    await w.shelves.setState(id, 'finished', { title: 'T1' });
    await w.fileStore.put('k1', new Uint8Array([1, 2, 3]));
    await w.docCache.put('k1', { kind: 'pdf', blocks: [{ id: 0, type: 'paragraph', text: 'x' }] });
    expect(await tidy({ ...w, now: NOW })).toEqual([id]);
    expect(await w.history.list()).toEqual([]);
    expect(await w.fileStore.has('k1')).toBe(false);
    expect(await w.docCache.get('k1')).toBeNull();
    expect(await w.shelves.get(id)).toMatchObject({ state: 'unread' });
  });

  it('keeps a finished old item that is recent, shelved, tagged, queued or has notes, highlights or bookmarks', async () => {
    const w = world();
    const mk = async (n, days) => { const id = await add(w, n, days); await w.shelves.setState(id, 'finished', { title: `T${n}` }); return id; };
    await mk('recent', 5);
    const shelved = await mk('shelved', 60);
    const fav = await w.shelves.createCollection({ name: 'Favourites' });
    await w.shelves.addToCollection(shelved, fav.id, { title: 'Tshelved' });
    const tagged = await mk('tagged', 60);
    await w.shelves.setTags(tagged, ['work'], { title: 'Ttagged' });
    const queued = await mk('queued', 60);
    w.upNext.add(queued);
    const bm = await mk('bookmarked', 60);
    await w.notes.addBookmark(bm, { sentence: 0 });
    const hl = await mk('highlighted', 60);
    await w.notes.addHighlight(hl, { start: 0, end: 4, text: 'Text', sentence: 0 });
    const gone = await mk('gone', 60);
    const dropped = await tidy({ ...w, now: NOW });
    expect(dropped).toEqual([gone]);
    expect(await ids(w)).toEqual(['Tbookmarked', 'Thighlighted', 'Tqueued', 'Trecent', 'Tshelved', 'Ttagged']);
    expect(await w.notes.list(bm)).toHaveLength(1);
    expect(await w.notes.list(hl)).toHaveLength(1);
  });

  it('removes nothing when the setting is off', async () => {
    const w = world();
    const id = await add(w, 1, 400);
    await w.shelves.setState(id, 'finished', { title: 'T1' });
    expect(await tidy({ ...w, now: NOW, days: Infinity })).toEqual([]);
    expect(await w.history.list()).toHaveLength(1);
  });
});

describe('removing an item leaves nothing behind', () => {
  it('takes its notes, shelf record, Up next place, file and cached text', async () => {
    const w = world();
    const id = await add(w, 1, 1, { pdf: { key: 'kk' }, book: { key: 'bb', format: 'epub' } });
    const other = await add(w, 2, 1);
    await w.notes.addBookmark(id, { sentence: 0 });
    await w.notes.addBookmark(other, { sentence: 0 });
    await w.shelves.setState(id, 'reading', { title: 'T1' });
    w.upNext.add(id);
    for (const k of ['kk', 'bb']) { await w.fileStore.put(k, new Uint8Array([1])); await w.docCache.put(k, { kind: 'pdf', blocks: [{ id: 0, type: 'paragraph', text: 'x' }] }); }
    const item = await w.history.get(id);
    await w.history.remove(id);
    await forgetItem(item, w);
    expect(await w.notes.list(id)).toEqual([]);
    expect(await w.notes.list(other)).toHaveLength(1);
    expect((await w.shelves.get(id)).state).toBe('unread');
    expect(w.upNext.list()).toEqual([]);
    for (const k of ['kk', 'bb']) { expect(await w.fileStore.has(k)).toBe(false); expect(await w.docCache.get(k)).toBeNull(); }
  });
});

describe('saving a backup on the phone', () => {
  it('claims success only when the file reached Downloads, and otherwise opens the share sheet', async () => {
    const { createExporter } = await import('../mobile/web/lib/exporter.js');
    const shared = [];
    const ok = createExporter({ saveFile: async () => ({ saved: true, name: 'b.json' }), share: async (c) => shared.push(c) });
    expect(await ok.saveFile({ name: 'b.json', text: '{}' })).toEqual({ where: 'downloads', name: 'b.json' });
    expect(shared).toEqual([]);
    const old = createExporter({ saveFile: async () => ({ saved: false, path: '/c/exports/b.json' }), share: async (c) => shared.push(c) });
    expect((await old.saveFile({ name: 'b.json', text: '{}' })).where).toBe('share');
    expect(shared[0].paths).toEqual(['/c/exports/b.json']);
    const broken = createExporter({ saveFile: async () => { throw new Error('no'); }, share: async () => {} });
    await expect(broken.saveFile({ name: 'b.json', text: '{}' })).rejects.toThrow();
    const nothing = createExporter({ saveFile: async () => ({}), share: async () => {} });
    await expect(nothing.saveFile({ name: 'b.json', text: '{}' })).rejects.toThrow();
  });
});
