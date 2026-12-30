// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import {
  FILTER_KEY, STATE_CHOICES, stateOfItem, stateLabel, normalizeSelection, pickScope, pickState, loadSelection, saveSelection,
  applyScope, applySelection, stateCounts, fanItems, shelfStats, shelfSummary, playAllIds, countLine, itemsText,
} from '../mobile/web/lib/library-filter.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

const items = [
  { id: 'a', kind: 'url', title: 'A', sentences: 10, position: 4 },
  { id: 'b', kind: 'document', title: 'B', sentences: 9000, cover: 'data:image/png;base64,AA' },
  { id: 'c', kind: 'text', title: 'C', sentences: 3 },
  { id: 'd', kind: 'document', title: 'D', sentences: 40, cover: 'data:image/png;base64,BB' },
  { id: 'e', kind: 'url', title: 'E', sentences: 8 },
];
const recs = new Map([
  ['a', { itemKey: 'a', collections: ['s1'], state: 'reading' }],
  ['b', { itemKey: 'b', collections: ['s1', 's2'], state: 'finished' }],
  ['c', { itemKey: 'c', collections: ['s1'], state: 'unread' }],
  ['d', { itemKey: 'd', collections: ['s1'], state: 'unread' }],
]);
const recOf = (it) => recs.get(it.id) ?? null;
const ids = (list) => list.map((i) => i.id);

describe('the library filter choice', () => {
  it('words the reading states for people and keeps the stored values', () => {
    expect(STATE_CHOICES.map((c) => c.value)).toEqual(['', 'unread', 'reading', 'finished']);
    expect(STATE_CHOICES.map((c) => c.label)).toEqual(['Everything', 'Not started', 'In progress', 'Finished']);
    expect(stateLabel('reading')).toBe('In progress');
    expect(stateLabel('')).toBe('Everything');
  });
  it('makes type and shelf one choice', () => {
    let sel = normalizeSelection({});
    expect(sel).toEqual({ scope: 'all', shelf: '', state: '' });
    sel = pickScope(sel, 'shelf', 's1');
    expect(sel).toEqual({ scope: 'shelf', shelf: 's1', state: '' });
    sel = pickScope(sel, 'books');
    expect(sel).toEqual({ scope: 'books', shelf: '', state: '' });
    expect(pickScope(sel, 'shelf', '').scope).toBe('all'); // a shelf with no id is nothing
  });
  it('keeps the reading state when the scope changes, and clears it on its own', () => {
    let sel = pickState(pickScope({}, 'papers'), 'reading');
    expect(sel).toEqual({ scope: 'papers', shelf: '', state: 'reading' });
    sel = pickScope(sel, 'shelf', 's2');
    expect(sel).toEqual({ scope: 'shelf', shelf: 's2', state: 'reading' });
    expect(pickState(sel, '').state).toBe('');
    expect(pickState(sel, 'nonsense').state).toBe('');
  });
  it('drops a shelf that is gone, but trusts it before the shelves load', () => {
    const raw = { scope: 'shelf', shelf: 'gone', state: 'finished' };
    expect(normalizeSelection(raw, null)).toEqual(raw);
    expect(normalizeSelection(raw, ['s1'])).toEqual({ scope: 'all', shelf: '', state: 'finished' });
    expect(normalizeSelection({ scope: 'shelf', shelf: 's1' }, new Set(['s1'])).scope).toBe('shelf');
    expect(normalizeSelection({ scope: 'weird', shelf: 'x', state: 7 })).toEqual({ scope: 'all', shelf: '', state: '' });
  });
  it('remembers the last choice under a lector- key', () => {
    expect(FILTER_KEY.startsWith('lector-')).toBe(true);
    const st = memory();
    expect(loadSelection(st)).toEqual({ scope: 'all', shelf: '', state: '' });
    saveSelection({ scope: 'shelf', shelf: 's1', state: 'unread' }, st);
    expect(loadSelection(st)).toEqual({ scope: 'shelf', shelf: 's1', state: 'unread' });
    saveSelection({ scope: 'all', shelf: '', state: '' }, st);
    expect(st.getItem(FILTER_KEY)).toBeNull(); // the plain view is not stored
    st.setItem(FILTER_KEY, '{nope');
    expect(loadSelection(st).scope).toBe('all');
  });
});

describe('which state an item is in', () => {
  const rec = (state) => () => (state ? { state, collections: [] } : null);
  it('counts In progress only for items that were started and not finished', () => {
    expect(stateOfItem({ sentences: 10, position: 4 }, rec('reading'))).toBe('reading');
    // opened and left at once: the shelf record says reading, but nothing has been read
    expect(stateOfItem({ sentences: 10, position: 0 }, rec('reading'))).toBe('unread');
    expect(stateOfItem({ sentences: 10, position: 4 }, rec(null))).toBe('reading');
    expect(stateOfItem({ sentences: 10, position: 0 }, rec(null))).toBe('unread');
  });
  it('lets Finished and Mark as not started win over the place', () => {
    expect(stateOfItem({ sentences: 10, position: 9 }, rec('finished'))).toBe('finished');
    expect(stateOfItem({ sentences: 10, position: 0 }, rec('finished'))).toBe('finished');
    expect(stateOfItem({ sentences: 10, position: 6 }, rec('unread'))).toBe('unread');
  });
  it('does not count three never-started items as in progress', () => {
    const three = [1, 2, 3].map((n) => ({ id: `n${n}`, sentences: 20, position: 0 }));
    expect(stateCounts(three, rec('reading'))).toEqual({ '': 3, unread: 3, reading: 0, finished: 0 });
  });
});

describe('what the filter shows', () => {
  it('filters by type, shelf and state', () => {
    expect(ids(applyScope(items, { scope: 'books', shelf: '', state: '' }, recOf))).toEqual(['b']);
    expect(ids(applyScope(items, { scope: 'shelf', shelf: 's2', state: '' }, recOf))).toEqual(['b']);
    expect(ids(applyScope(items, { scope: 'shelves', shelf: '', state: '' }, recOf))).toHaveLength(5);
    expect(ids(applySelection(items, { scope: 'shelf', shelf: 's1', state: 'unread' }, recOf))).toEqual(['c', 'd']);
    expect(ids(applySelection(items, { scope: 'all', shelf: '', state: 'unread' }, recOf))).toEqual(['c', 'd', 'e']); // no record means not started
  });
  it('counts each state for the menu', () => {
    expect(stateCounts(items, recOf)).toEqual({ '': 5, unread: 3, reading: 1, finished: 1 });
  });
  it('writes the count line', () => {
    expect(countLine(8, '')).toBe('8 items');
    expect(countLine(1, '')).toBe('1 item');
    expect(countLine(8, 'reading')).toBe('8 items · In progress');
    expect(itemsText(0)).toBe('0 items');
  });
});

describe('shelf overview numbers', () => {
  const cols = [{ id: 's1' }, { id: 's2' }, { id: 's3' }];
  it('counts items and not-started items per shelf', () => {
    const st = shelfStats(items, cols, recOf);
    expect(st.get('s1')).toMatchObject({ total: 4, unstarted: 2, finished: 1 });
    expect(st.get('s2')).toMatchObject({ total: 1, unstarted: 0, finished: 1 });
    expect(st.get('s3')).toMatchObject({ total: 0, unstarted: 0, finished: 0 });
  });
  it('ignores shelf records for items that left the library, and shelves that do not exist', () => {
    const odd = new Map([...recs, ['zz', { itemKey: 'zz', collections: ['s1'], state: 'unread' }], ['a', { itemKey: 'a', collections: ['nope'], state: 'unread' }]]);
    const st = shelfStats(items, cols, (it) => odd.get(it.id) ?? null);
    expect(st.get('s1').total).toBe(3);
  });
  it('writes the summary line', () => {
    expect(shelfSummary({ total: 12, unstarted: 4, finished: 1 })).toBe('12 items · 4 not started');
    expect(shelfSummary({ total: 1, unstarted: 0, finished: 0 })).toBe('1 item');
    expect(shelfSummary({ total: 3, unstarted: 0, finished: 3 })).toBe('3 items · all finished');
    expect(shelfSummary({ total: 0, unstarted: 0, finished: 0 })).toBe('Empty');
  });
  it('puts covers first in the stack, at most three', () => {
    expect(ids(fanItems(items, 3))).toEqual(['b', 'd', 'a']);
    expect(ids(fanItems(items.slice(0, 1), 3))).toEqual(['a']);
    expect(fanItems([], 3)).toEqual([]);
  });
});

describe('Play all', () => {
  it('queues the unfinished items in the order given', () => {
    const onShelf = applyScope(items, { scope: 'shelf', shelf: 's1', state: '' }, recOf);
    expect(playAllIds(onShelf, recOf)).toEqual(['a', 'c', 'd']);
    expect(playAllIds([...onShelf].reverse(), recOf)).toEqual(['d', 'c', 'a']);
  });
  it('gives nothing for a finished or empty shelf', () => {
    expect(playAllIds([items[1]], recOf)).toEqual([]);
    expect(playAllIds([], recOf)).toEqual([]);
  });
});
