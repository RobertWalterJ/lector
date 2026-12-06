// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { UP_NEXT_KEY, sanitizeList, addTo, removeFrom, moveIn, nextAfter, pruneTo, mergeLists, createUpNext } from '../mobile/web/lib/up-next.js';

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
  it('picks what follows the current item', () => {
    expect(nextAfter(['a', 'b', 'c'], 'a')).toBe('b');
    expect(nextAfter(['a', 'b', 'c'], 'c')).toBe('');
    expect(nextAfter(['a', 'b', 'c'], 'zzz')).toBe('a');
    expect(nextAfter([], 'a')).toBe('');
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
    expect(u.nextAfter('b')).toBe('a');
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
