// SPDX-License-Identifier: GPL-3.0-or-later
// The Library's one filter: what is shown (everything, papers, books, the shelves overview, or one shelf)
// and, apart from that, a reading state. Type and shelf are one choice, so picking a shelf drops
// Papers or Books and the other way round. The last choice is kept in localStorage.
// Pure helpers only: the Library screen does the drawing. Stored reading states stay unread, reading
// and finished (lib/collections.js); the words people see are in STATE_CHOICES.
import { filterItems, progressOf } from './history.js';

export const FILTER_KEY = 'lector-library-filter';
export const SCOPES = Object.freeze(['all', 'papers', 'books', 'shelves', 'shelf']);

/** The reading-state menu: stored value, the words shown, and a short note for screen readers. */
export const STATE_CHOICES = Object.freeze([
  { value: '', label: 'Everything' },
  { value: 'unread', label: 'Not started' },
  { value: 'reading', label: 'In progress' },
  { value: 'finished', label: 'Finished' },
]);

export const stateLabel = (state) => STATE_CHOICES.find((c) => c.value === state)?.label ?? '';

export const DEFAULT_SELECTION = Object.freeze({ scope: 'all', shelf: '', state: '' });

/**
 * A clean selection from anything. `shelfIds` (a Set or array) says which shelves exist; pass null while
 * they are not known yet, so a remembered shelf is kept until the shelves load.
 */
export function normalizeSelection(raw, shelfIds = null) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const known = shelfIds === null ? null : new Set(shelfIds);
  let scope = SCOPES.includes(r.scope) ? r.scope : 'all';
  let shelf = typeof r.shelf === 'string' ? r.shelf : '';
  if (scope === 'shelf' && (!shelf || (known && !known.has(shelf)))) { scope = 'all'; shelf = ''; }
  if (scope !== 'shelf') shelf = '';
  const state = ['unread', 'reading', 'finished'].includes(r.state) ? r.state : '';
  return { scope, shelf, state };
}

/** Chooses what to show. Type and shelf exclude each other; the reading state is kept. */
export function pickScope(sel, scope, shelf = '') {
  return normalizeSelection({ scope, shelf, state: sel?.state }, null);
}

export function pickState(sel, state) {
  return normalizeSelection({ ...sel, state }, null);
}

export function loadSelection(storage = globalThis.localStorage) {
  try {
    return normalizeSelection(JSON.parse(storage.getItem(FILTER_KEY) ?? 'null'), null);
  } catch {
    return { ...DEFAULT_SELECTION };
  }
}

export function saveSelection(sel, storage = globalThis.localStorage) {
  try {
    const clean = normalizeSelection(sel, null);
    if (clean.scope === 'all' && !clean.state) storage.removeItem(FILTER_KEY);
    else storage.setItem(FILTER_KEY, JSON.stringify(clean));
  } catch { /* not remembered */ }
}

/**
 * The reading state of an item: finished when marked so; in progress only when it was started and not finished
 * (it has a place beyond the first sentence); otherwise not started. Opening an item and leaving at once does not
 * start it, and "Mark as not started" wins over any place saved. `recOf(item)` gives its shelf record or null.
 */
export function stateOfItem(item, recOf) {
  const st = recOf(item)?.state;
  if (st === 'finished') return 'finished';
  if (st === 'unread') return 'unread';
  return progressOf(item) > 0 ? 'reading' : 'unread';
}

/** Items that belong to the chosen type or shelf, before any reading-state filter. The overview shows everything. */
export function applyScope(items, sel, recOf) {
  if (sel.scope === 'papers' || sel.scope === 'books') return filterItems(items, sel.scope);
  if (sel.scope === 'shelf') return items.filter((it) => recOf(it)?.collections.includes(sel.shelf));
  return [...items];
}

/** Scope then reading state. */
export function applySelection(items, sel, recOf) {
  const base = applyScope(items, sel, recOf);
  return sel.state ? base.filter((it) => stateOfItem(it, recOf) === sel.state) : base;
}

/** How many items are in each reading state, for the menu's notes. */
export function stateCounts(items, recOf) {
  const out = { '': items.length, unread: 0, reading: 0, finished: 0 };
  for (const it of items) out[stateOfItem(it, recOf)]++;
  return out;
}

/**
 * Up to `max` items to draw as a fanned stack: items with a cover first, then the rest, each group in the
 * order given.
 */
export function fanItems(items, max = 3) {
  const covered = items.filter((i) => i.cover);
  const plain = items.filter((i) => !i.cover);
  return [...covered, ...plain].slice(0, max);
}

/**
 * One entry per shelf: how many library items are on it, how many of those are not started, and the
 * items for the stack. Items keep the order they are given in. Shelf records for items no longer in the
 * library are not counted.
 * @returns {Map<string, {total: number, unstarted: number, finished: number, items: object[]}>}
 */
export function shelfStats(items, collections, recOf) {
  const out = new Map(collections.map((c) => [c.id, { total: 0, unstarted: 0, finished: 0, items: [] }]));
  for (const it of items) {
    const rec = recOf(it);
    if (!rec) continue;
    for (const cid of rec.collections) {
      const s = out.get(cid);
      if (!s) continue;
      s.total++;
      const st = stateOfItem(it, recOf);
      if (st === 'unread') s.unstarted++;
      else if (st === 'finished') s.finished++;
      s.items.push(it);
    }
  }
  return out;
}

/** "12 items", "1 item". */
export const itemsText = (n) => `${n} ${n === 1 ? 'item' : 'items'}`;

/** "12 items · 4 not started", "12 items" when all are started, "3 items · all finished", or "Empty". */
export function shelfSummary({ total, unstarted, finished }) {
  if (!total) return 'Empty';
  if (finished === total) return `${itemsText(total)} \u00b7 all finished`;
  return unstarted ? `${itemsText(total)} \u00b7 ${unstarted} not started` : itemsText(total);
}

/** The ids "Play all" queues: the shelf's items that are not finished, in the order given. */
export function playAllIds(items, recOf) {
  return items.filter((it) => stateOfItem(it, recOf) !== 'finished').map((it) => it.id);
}

/** The line above the list: "8 items", or "8 items · In progress" when a reading state narrows it. */
export function countLine(n, state) {
  return state ? `${itemsText(n)} · ${stateLabel(state)}` : itemsText(n);
}
