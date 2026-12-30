// SPDX-License-Identifier: GPL-3.0-or-later
// Removing items from the library, and the one kind of automatic tidying.
//
// forgetItem: an item leaves with everything that belongs to it (its notes, highlights and bookmarks, its
// shelf record, its place in Up next, its original file and its cached text), so nothing is left behind.
//
// tidy: the only thing that ever removes an item by itself. It removes an item only when ALL of these hold:
// it is marked finished, it is on no shelf and has no tags, it is not in Up next, it has no notes,
// highlights or bookmarks, and it was last opened more than `days` ago. There is no limit on how many items
// the library holds.

import { prune, HISTORY } from './history.js';

/**
 * The ids that must never be tidied away.
 * @param {{id: string}[]} items library items
 * @param {{shelfItems: {itemKey: string, state: string, collections: string[], tags?: string[]}[], upNext: string[], notedKeys: Iterable<string>}} ctx
 */
export function protectedIds(items, { shelfItems = [], upNext = [], notedKeys = [] }) {
  const finished = new Set();
  const organised = new Set();
  for (const r of shelfItems) {
    if (r.state === 'finished') finished.add(r.itemKey);
    if (r.collections?.length || r.tags?.length) organised.add(r.itemKey);
  }
  const queued = new Set(upNext);
  const noted = new Set(notedKeys);
  const out = new Set();
  for (const it of items) if (!finished.has(it.id) || organised.has(it.id) || queued.has(it.id) || noted.has(it.id)) out.add(it.id);
  return out;
}

/** Removes one item and everything that belongs to it. Each part is tried even if another fails. */
export async function forgetItem(item, { notes, shelves, upNext, fileStore, docCache }) {
  if (!item?.id) return;
  const keys = [item.pdf?.key, item.book?.key].filter(Boolean);
  const jobs = [
    notes?.removeAll?.(item.id),
    shelves?.removeItem?.(item.id),
    ...keys.map((k) => fileStore?.remove?.(k)),
    ...keys.map((k) => docCache?.remove?.(k)),
  ];
  try { upNext?.remove?.(item.id); } catch { /* the list is only a convenience */ }
  await Promise.allSettled(jobs);
}

/**
 * Removes the items the rule above allows. Returns the ids removed. `days` Infinity (the setting turned off) removes nothing.
 * @param {{history: object, notes: object, shelves: object, upNext: object, fileStore?: object, docCache?: object, days?: number, now?: number}} d
 */
export async function tidy({ history, notes, shelves, upNext, fileStore, docCache, days = HISTORY.MAX_AGE_DAYS, now = Date.now() }) {
  if (!(days > 0) || days === Infinity) return [];
  const items = await history.list();
  if (!items.length) return [];
  const [shelfItems, allNotes] = await Promise.all([shelves.list(), notes.all()]);
  const protect = protectedIds(items, { shelfItems, upNext: upNext.list(), notedKeys: allNotes.map((n) => n.itemKey) });
  const { drop } = prune(items, now, days, protect);
  for (const id of drop) {
    const item = await history.get(id);
    if (!item) continue;
    await history.remove(id);
    await forgetItem(item, { notes, shelves, upNext, fileStore, docCache });
  }
  return drop;
}
