// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { UP_NEXT_KEY, UP_NEXT_MAX, sanitizeList, addTo, addEnd, insertNext, insertManyNext, insertAt, reorder, removeFrom, moveIn, nextAfter, pruneTo, mergeLists, createUpNext } from '../mobile/web/lib/up-next.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

describe('up next list helpers', () => {
  it('appends at the end and never twice', () => {
    expect(addTo(['a'], 'b')).toEqual(['a', 'b']);
    expect(addTo(['a', 'b'], 'a')).toEqual(['a', 'b']);
    expect(addTo([], '')).toEqual([]);
  });
  it('removes an id and leaves the rest in order', () => {
    expect(removeFrom(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
    expect(removeFrom(['a'], 'z')).toEqual(['a']);
  });
  it('moves an item up or down and stops at the ends', () => {
    expect(moveIn(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveIn(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(moveIn(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(moveIn(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
    expect(moveIn(['a', 'b'], 'x', 1)).toEqual(['a', 'b']);
  });
  it('reads the first item in the queue next', () => {
    expect(nextAfter(['a', 'b', 'c'], 'zzz')).toBe('a');
    expect(nextAfter(['b', 'a'], 'a')).toBe('b');
    expect(nextAfter(['a'], 'a')).toBe('a');
    expect(nextAfter([], 'a')).toBe('');
  });
  it('adds at the end with addEnd', () => {
    expect(addEnd(['a'], 'b')).toEqual(['a', 'b']);
    expect(addEnd(['a', 'b'], 'a')).toEqual(['a', 'b']);
  });
  it('plays next: inserts at the front and moves an id already there', () => {
    expect(insertNext(['a', 'b'], 'c')).toEqual(['c', 'a', 'b']);
    expect(insertNext(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
    expect(insertNext([], 'x')).toEqual(['x']);
    expect(insertNext(['a'], '')).toEqual(['a']);
    expect(insertNext(Array.from({ length: UP_NEXT_MAX }, (_, i) => `i${i}`), 'new')).toHaveLength(UP_NEXT_MAX);
  });
  it('plays several next in the order given', () => {
    expect(insertManyNext(['a', 'b'], ['x', 'b', 'y'])).toEqual(['x', 'b', 'y', 'a']);
  });
  it('puts an item back at its place for Undo', () => {
    expect(insertAt(['a', 'c'], 'b', 1)).toEqual(['a', 'b', 'c']);
    expect(insertAt(['a'], 'b', 9)).toEqual(['a', 'b']);
    expect(insertAt(['a', 'b'], 'a', 1)).toEqual(['a', 'b']);
  });
  it('reorders by index and clamps', () => {
    expect(reorder(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(reorder(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(reorder(['a', 'b', 'c'], 1, 99)).toEqual(['a', 'c', 'b']);
    expect(reorder(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });
  it('prunes ids whose items are gone', () => {
    expect(pruneTo(['a', 'b', 'c'], new Set(['a', 'c']))).toEqual(['a', 'c']);
  });
  it('cleans junk and merges without repeats', () => {
    expect(sanitizeList(['a', 'a', 3, '', null, 'b'])).toEqual(['a', 'b']);
    expect(sanitizeList('nope')).toEqual([]);
    expect(mergeLists(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c']);
  });
});

describe('up next storage', () => {
  it('keeps the list under a lector- key and survives bad data', () => {
    expect(UP_NEXT_KEY.startsWith('lector-')).toBe(true);
    const s = memory();
    const u = createUpNext(s);
    expect(u.list()).toEqual([]);
    u.add('a'); u.add('b'); u.add('a');
    expect(JSON.parse(s.getItem(UP_NEXT_KEY))).toEqual(['a', 'b']);
    u.move('b', -1);
    expect(u.list()).toEqual(['b', 'a']);
    expect(u.nextAfter('a')).toBe('b');
    u.insertNext('q');
    expect(u.list()).toEqual(['q', 'b', 'a']);
    u.reorder(0, 2);
    expect(u.list()).toEqual(['b', 'a', 'q']);
    u.remove('q');
    u.set(['b', 'a']);
    u.prune(new Set(['a']));
    expect(u.list()).toEqual(['a']);
    u.remove('a');
    expect(s.getItem(UP_NEXT_KEY)).toBe(null);
    s.setItem(UP_NEXT_KEY, '{not json');
    expect(u.list()).toEqual([]);
  });
});

describe('up next in the backup', () => {
  it('carries the list, merges it on restore, and an older backup leaves the list alone', async () => {
    const { IDBFactory } = await import('fake-indexeddb');
    const { exportBackup, importBackup } = await import('../mobile/web/lib/backup.js');
    const a = memory();
    createUpNext(a).add('x'); createUpNext(a).add('y');
    const blob = await exportBackup({ idb: new IDBFactory(), storage: a });
    expect(JSON.parse(await blob.text()).upNext).toEqual(['x', 'y']);
    const b = memory();
    createUpNext(b).add('z');
    await importBackup(blob, { idb: new IDBFactory(), storage: b });
    expect(createUpNext(b).list()).toEqual(['z', 'x', 'y']);
    const old = new Blob([JSON.stringify({ app: 'lector', format: 1, prefs: null, history: [], notes: [] })]);
    await importBackup(old, { idb: new IDBFactory(), storage: b });
    expect(createUpNext(b).list()).toEqual(['z', 'x', 'y']);
  });
});

describe('phone settings in the backup', () => {
  it('carries upNextAuto, skipBy and the other phone-only settings, validated, and keeps the phone\'s own for an older backup', async () => {
    const { IDBFactory } = await import('fake-indexeddb');
    const { exportBackup, importBackup } = await import('../mobile/web/lib/backup.js');
    const { PREFS_KEY } = await import('../mobile/web/lib/prefs.js');
    const a = memory();
    a.setItem(PREFS_KEY, JSON.stringify({ upNextAuto: false, skipBy: '5s', librarySort: 'title', letterSpacing: 99 }));
    const blob = await exportBackup({ idb: new IDBFactory(), storage: a });
    const saved = JSON.parse(await blob.text()).prefs;
    expect(saved.upNextAuto).toBe(false);
    expect(saved.skipBy).toBe('5s');
    expect(saved.librarySort).toBe('title');
    expect(saved.letterSpacing).toBeLessThanOrEqual(0.12);
    const b = memory();
    await importBackup(blob, { idb: new IDBFactory(), storage: b });
    const got = JSON.parse(b.getItem(PREFS_KEY));
    expect(got.upNextAuto).toBe(false);
    expect(got.skipBy).toBe('5s');
    const c = memory();
    c.setItem(PREFS_KEY, JSON.stringify({ upNextAuto: false, librarySort: 'title' }));
    const old = new Blob([JSON.stringify({ app: 'lector', format: 1, prefs: { speed: 1.2 }, history: [], notes: [] })]);
    await importBackup(old, { idb: new IDBFactory(), storage: c });
    const kept = JSON.parse(c.getItem(PREFS_KEY));
    expect(kept.upNextAuto).toBe(false);
    expect(kept.librarySort).toBe('title');
    const bad = new Blob([JSON.stringify({ app: 'lector', format: 1, prefs: { upNextAuto: 'yes', skipBy: 'zzz' }, history: [], notes: [] })]);
    await importBackup(bad, { idb: new IDBFactory(), storage: memory() });
  });
});
