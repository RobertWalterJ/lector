// SPDX-License-Identifier: GPL-3.0-or-later
// Up next: an ordered list of library items that Lector reads straight through, one after the other.
// Only the ids are kept, in localStorage on the phone. The helpers are pure (they return a new list);
// createUpNext wraps them with storage.

export const UP_NEXT_KEY = 'lector-up-next';
export const UP_NEXT_MAX = 100;

/** A clean list: strings only, no repeats, in order. Anything else becomes an empty list. */
export function sanitizeList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const id of raw) if (typeof id === 'string' && id && id.length <= 2000 && !out.includes(id)) out.push(id);
  return out.slice(0, UP_NEXT_MAX);
}

/** Adds an id at the end. An id already in the list stays where it is. */
export function addTo(list, id) {
  if (typeof id !== 'string' || !id || list.includes(id) || list.length >= UP_NEXT_MAX) return [...list];
  return [...list, id];
}

export function removeFrom(list, id) {
  return list.filter((x) => x !== id);
}

/** Moves an id one place up (delta -1) or down (+1). At either end, or for an unknown id, nothing changes. */
export function moveIn(list, id, delta) {
  const i = list.indexOf(id);
  const j = i + (delta < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/**
 * What to read after `currentId`: the item after it in the list, or the first item when the current one
 * is not in the list. Returns '' when there is nothing to read next.
 */
export function nextAfter(list, currentId) {
  if (!list.length) return '';
  const i = list.indexOf(currentId);
  if (i < 0) return list[0];
  return list[i + 1] ?? '';
}

/** Drops ids whose items are gone. `exists` is a Set (or anything with has) of the ids still in the library. */
export function pruneTo(list, exists) {
  return list.filter((id) => exists.has(id));
}

/** Merges two lists: everything in `base`, then anything in `extra` that it lacks. */
export function mergeLists(base, extra) {
  return sanitizeList([...base, ...extra]);
}

export function createUpNext(storage = globalThis.localStorage) {
  const read = () => {
    try {
      return sanitizeList(JSON.parse(storage.getItem(UP_NEXT_KEY) ?? '[]'));
    } catch {
      return [];
    }
  };
  const write = (list) => {
    try {
      if (list.length) storage.setItem(UP_NEXT_KEY, JSON.stringify(list));
      else storage.removeItem(UP_NEXT_KEY);
    } catch { /* not remembered */ }
    return list;
  };
  return {
    list: read,
    has: (id) => read().includes(id),
    add: (id) => write(addTo(read(), id)),
    remove: (id) => write(removeFrom(read(), id)),
    move: (id, delta) => write(moveIn(read(), id, delta)),
    nextAfter: (currentId) => nextAfter(read(), currentId),
    prune: (exists) => write(pruneTo(read(), exists)),
    merge: (extra) => write(mergeLists(read(), sanitizeList(extra))),
  };
}
