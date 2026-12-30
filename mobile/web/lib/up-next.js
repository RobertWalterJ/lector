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

/** Same as addTo: an id at the end of the list ("Add to end"). */
export const addEnd = addTo;

/** Puts an id at the front ("Play next"). An id already in the list moves to the front. */
export function insertNext(list, id) {
  if (typeof id !== 'string' || !id) return [...list];
  return [id, ...list.filter((x) => x !== id)].slice(0, UP_NEXT_MAX);
}

/** Puts several ids at the front, keeping the order they were given in. */
export function insertManyNext(list, ids) {
  const clean = sanitizeList(ids);
  return sanitizeList([...clean, ...list.filter((x) => !clean.includes(x))]);
}

/** Puts an id back at a place (for Undo). An id already in the list is left where it is. */
export function insertAt(list, id, index) {
  if (typeof id !== 'string' || !id || list.includes(id) || list.length >= UP_NEXT_MAX) return [...list];
  const out = [...list];
  out.splice(Math.max(0, Math.min(out.length, Number(index) || 0)), 0, id);
  return out;
}

/** Moves the item at `from` to the place `to` (drag and drop). Out of range places are clamped. */
export function reorder(list, from, to) {
  if (!Number.isInteger(from) || from < 0 || from >= list.length) return [...list];
  const t = Math.max(0, Math.min(list.length - 1, Number(to) || 0));
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(t, 0, x);
  return out;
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
 * What to read after `currentId`: the first item in the list. The list is a queue, so an item leaves it when
 * it starts; the open item is only in it if it was queued again, to be read once more. Returns '' when there
 * is nothing to read next.
 */
export function nextAfter(list, currentId) { // eslint-disable-line no-unused-vars
  return list[0] ?? '';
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
    addEnd: (id) => write(addTo(read(), id)),
    insertNext: (id) => write(insertNext(read(), id)),
    insertManyNext: (ids) => write(insertManyNext(read(), ids)),
    insertAt: (id, index) => write(insertAt(read(), id, index)),
    reorder: (from, to) => write(reorder(read(), from, to)),
    set: (list) => write(sanitizeList(list)),
    remove: (id) => write(removeFrom(read(), id)),
    move: (id, delta) => write(moveIn(read(), id, delta)),
    nextAfter: (currentId) => nextAfter(read(), currentId),
    prune: (exists) => write(pruneTo(read(), exists)),
    merge: (extra) => write(mergeLists(read(), sanitizeList(extra))),
  };
}
