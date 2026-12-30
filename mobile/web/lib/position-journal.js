// SPDX-License-Identifier: GPL-3.0-or-later
// The reading place, written down the instant it moves. The Library copy (IndexedDB) is written a couple of
// seconds later and when reading stops; if the phone kills the app in between, the place would be lost. This
// one small localStorage entry is the journal: written at once, cleared once the Library copy has landed, and
// read back at start-up to finish a write that was cut short. Only the latest place of the item last read is kept.

export const JOURNAL_KEY = 'lector-position';

/** @returns {boolean} whether it was written (storage can be full or missing). */
export function writeJournal(id, index, total, storage = globalThis.localStorage, now = Date.now()) {
  if (typeof id !== 'string' || !id || !Number.isInteger(index) || index < 0 || !Number.isInteger(total) || total < 1) return false;
  try {
    storage.setItem(JOURNAL_KEY, JSON.stringify({ id, i: index, n: total, t: now }));
    return true;
  } catch {
    return false;
  }
}

/** The journal entry, or null when there is none or it is damaged. */
export function readJournal(storage = globalThis.localStorage) {
  try {
    const j = JSON.parse(storage.getItem(JOURNAL_KEY) ?? 'null');
    if (!j || typeof j !== 'object' || typeof j.id !== 'string' || !j.id) return null;
    if (!Number.isInteger(j.i) || j.i < 0 || !Number.isInteger(j.n) || j.n < 1) return null;
    return { id: j.id, index: Math.min(j.i, j.n - 1), total: j.n, at: Number.isFinite(j.t) ? j.t : 0 };
  } catch {
    return null;
  }
}

/** Removes the entry, but only if it still says what was just saved (a newer place stays). */
export function clearJournal(id, index, storage = globalThis.localStorage) {
  try {
    const j = readJournal(storage);
    if (!j || (j.id === id && j.index === index)) storage.removeItem(JOURNAL_KEY);
  } catch { /* nothing to clear */ }
}

/** Finishes a cut-short save: puts the journalled place into the Library if that item is still there. */
export async function replayJournal(history, storage = globalThis.localStorage) {
  const j = readJournal(storage);
  if (!j) {
    try { storage.removeItem(JOURNAL_KEY); } catch { /* nothing */ }
    return false;
  }
  try {
    await history.setPosition(j.id, j.index, j.total);
    clearJournal(j.id, j.index, storage);
    return true;
  } catch {
    return false; // storage is still unhappy: the journal stays for the next start
  }
}
