import { describe, it, expect } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createShelves, sortItems, cleanTag, cleanColor, SHELVES } from '../mobile/web/lib/collections.js';

const make = () => {
  let t = 1000;
  return createShelves(new IDBFactory(), { now: () => (t += 10) });
};

describe('collections', () => {
  it('creates, renames, recolours and lists shelves; the same name is the same shelf', async () => {
    const s = make();
    const a = await s.createCollection({ name: '  Summer   reading ', color: 'amber' });
    expect(a).toMatchObject({ name: 'Summer reading', color: 'amber' });
    expect((await s.createCollection({ name: 'summer reading' })).id).toBe(a.id);
    const b = await s.createCollection({ name: 'Classics', color: '#ABCDEF' });
    expect(b.color).toBe('#abcdef');
    expect((await s.collections()).map((c) => c.name)).toEqual(['Summer reading', 'Classics']);
    expect(await s.updateCollection(a.id, { name: 'Holiday', color: 'nonsense' })).toMatchObject({ name: 'Holiday', color: 'ink' });
    expect(await s.updateCollection('nope', { name: 'x' })).toBe(null);
    await expect(s.createCollection({ name: '   ' })).rejects.toThrow(/name/);
  });

  it('puts items on shelves, with state and tags, and filters them', async () => {
    const s = make();
    const fav = await s.createCollection({ name: 'Favourites' });
    const trip = await s.createCollection({ name: 'Trip' });
    await s.addToCollection('b1', fav.id, { title: 'The Zebra Book', author: 'Smith, Ann' });
    await s.addToCollection('b2', fav.id, { title: 'An Apple Tale', author: 'Jones, Bo' });
    await s.addToCollection('b2', trip.id);
    await s.setState('b2', 'reading');
    await s.setTags('b1', ['Sea', ' sea ', 'Poetry', '']);
    await s.setState('b3', 'finished', { title: 'Mango', author: 'Adams, Cy' });

    expect((await s.get('b1')).tags).toEqual(['sea', 'poetry']);
    expect((await s.list({ collection: fav.id })).map((r) => r.itemKey)).toEqual(['b2', 'b1']); // "An Apple Tale" before "The Zebra Book"
    expect((await s.list({ collection: fav.id, sort: 'author' })).map((r) => r.itemKey)).toEqual(['b2', 'b1']); // Jones before Smith
    expect((await s.list({ state: 'reading' })).map((r) => r.itemKey)).toEqual(['b2']);
    expect((await s.list({ tag: 'SEA' })).map((r) => r.itemKey)).toEqual(['b1']);
    expect((await s.list({ sort: 'author' })).map((r) => r.itemKey)).toEqual(['b3', 'b2', 'b1']); // Adams, Jones, Smith
    expect(await s.tags()).toEqual([{ tag: 'poetry', count: 1 }, { tag: 'sea', count: 1 }]);
    const c = await s.counts();
    expect(c.collections).toEqual({ [fav.id]: 2, [trip.id]: 1 });
    expect(c.states).toEqual({ unread: 1, reading: 1, finished: 1 });
  });

  it('forgets an item that is back to unread, unshelved and untagged', async () => {
    const s = make();
    const c = await s.createCollection({ name: 'One' });
    await s.addToCollection('x', c.id, { title: 'X' });
    await s.removeFromCollection('x', c.id);
    expect(await s.list()).toEqual([]);
    expect(await s.get('x')).toMatchObject({ state: 'unread', collections: [], tags: [] });
  });

  it('deleting a shelf leaves the books and their other shelves', async () => {
    const s = make();
    const a = await s.createCollection({ name: 'A' });
    const b = await s.createCollection({ name: 'B' });
    await s.addToCollection('x', a.id, { title: 'X' });
    await s.addToCollection('x', b.id);
    await s.addToCollection('y', a.id, { title: 'Y' });
    await s.deleteCollection(a.id);
    expect((await s.collections()).map((c) => c.name)).toEqual(['B']);
    expect((await s.get('x')).collections).toEqual([b.id]);
    expect(await s.list()).toHaveLength(1); // y was only on A
  });

  it('sorts titles without "The" and authors by surname', () => {
    const rows = [
      { title: 'The Zoo', author: 'Ann Baker', updatedAt: 1 },
      { title: 'A Cat', author: 'Zed Adams', updatedAt: 3 },
      { title: 'Book 10', author: 'Baker, Bo', updatedAt: 2 },
      { title: 'Book 2', author: '', updatedAt: 0 },
    ];
    expect(sortItems(rows, 'title').map((r) => r.title)).toEqual(['Book 2', 'Book 10', 'A Cat', 'The Zoo']);
    expect(sortItems(rows, 'author').map((r) => r.author)).toEqual(['', 'Zed Adams', 'Ann Baker', 'Baker, Bo']);
    expect(sortItems(rows, 'recent').map((r) => r.updatedAt)).toEqual([3, 2, 1, 0]);
  });

  it('cleans tags and colours', () => {
    expect(cleanTag('  Big   Idea ')).toBe('big idea');
    expect(cleanColor('red')).toBe('red');
    expect(cleanColor('javascript:1')).toBe('ink');
    expect(SHELVES.COLORS).toContain('teal');
  });
});

describe('backup hooks', () => {
  it('exports and restores into an empty phone', async () => {
    const a = make();
    const c = await a.createCollection({ name: 'Keep', color: 'teal' });
    await a.addToCollection('k1', c.id, { title: 'K', author: 'Q' });
    await a.setState('k1', 'finished');
    await a.setTags('k1', ['x']);
    const data = JSON.parse(JSON.stringify(await a.exportData()));
    const b = make();
    expect(await b.restore(data)).toEqual({ collections: 1, items: 1 });
    expect((await b.collections())[0]).toMatchObject({ name: 'Keep', color: 'teal', id: c.id });
    expect(await b.get('k1')).toMatchObject({ state: 'finished', tags: ['x'], collections: [c.id], title: 'K' });
  });

  it('merges: newer local wins, same-name shelves are not duplicated, bad records are dropped', async () => {
    const b = make();
    const mine = await b.createCollection({ name: 'Keep' });
    await b.setState('k1', 'reading', { title: 'Local' });
    const r = await b.restore({
      collections: [{ id: 'other-id', name: 'keep' }, { id: 'new', name: 'Fresh', color: 'red' }, { id: 5 }, { id: 'noname', name: '  ' }],
      items: [
        { itemKey: 'k1', title: 'Old backup', state: 'finished', updatedAt: 1 },
        { itemKey: 'k2', title: 'New', state: 'reading', collections: ['new', 'ghost', 'other-id'], tags: ['T'], updatedAt: 5 },
        { nope: 1 },
      ],
    });
    expect(r).toEqual({ collections: 1, items: 1 });
    expect((await b.get('k1')).title).toBe('Local');
    expect((await b.get('k2')).collections).toEqual(['new', mine.id]); // same-name shelf maps to ours; unknown shelves are dropped
    expect((await b.collections()).map((c) => c.name).sort()).toEqual(['Fresh', 'Keep']);
    expect(await b.restore(null)).toEqual({ collections: 0, items: 0 });
  });
});

describe('lib/backup.js with shelves', () => {
  it('carries shelves and covers in the backup, and still imports a backup without them', async () => {
    const { exportBackup, importBackup } = await import('../mobile/web/lib/backup.js');
    const { createHistory } = await import('../mobile/web/lib/history.js');
    const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
    const idbA = new IDBFactory();
    const cover = `data:image/jpeg;base64,${'QUJD'.repeat(20)}`;
    const id = await createHistory(idbA).save({ kind: 'epub', title: 'Book', blocks: [{ id: 0, type: 'paragraph', text: 'Hello there.' }], cover });
    const shelves = createShelves(idbA);
    const c = await shelves.createCollection({ name: 'Keep' });
    await shelves.addToCollection(id, c.id, { title: 'Book' });
    const blob = await exportBackup({ idb: idbA, storage: mem() });
    expect(JSON.parse(await blob.text()).format).toBe(1);
    const idbB = new IDBFactory();
    const r = await importBackup(blob, { idb: idbB, storage: mem() });
    expect(r.shelves).toEqual({ collections: 1, items: 1 });
    expect((await createShelves(idbB).get(id)).collections).toEqual([c.id]);
    expect((await createHistory(idbB).get(id)).cover).toBe(cover);

    const old = new Blob([JSON.stringify({ app: 'lector', format: 1, prefs: null, history: [], notes: [] })]);
    expect((await importBackup(old, { idb: new IDBFactory(), storage: mem() })).shelves).toEqual({ collections: 0, items: 0 });
  });
});

describe('damaged shelf rows', () => {
  it('never turn an object into the text "[object Object]"', async () => {
    const { cleanCollection, cleanShelfItem } = await import('../mobile/web/lib/collections.js');
    expect(cleanCollection({ id: 'c', name: { x: 1 } })).toBeNull();
    expect(cleanShelfItem({ itemKey: 'k', title: { a: 1 }, author: ['x'] })).toMatchObject({ title: '', author: '' });
  });
});
