// SPDX-License-Identifier: GPL-3.0-or-later
// Opens an IndexedDB database once and hands the same connection to everyone, but never keeps a failure.
// A database that would not open (storage full, blocked by another tab, a browser hiccup) used to be
// remembered as failed until the app restarted. Here the next call tries again, an open that never answers
// ends after a few seconds, and a connection the browser closes or upgrades is opened afresh next time.

export const OPEN_TIMEOUT_MS = 8000;

/**
 * @param {IDBFactory} idb
 * @param {string} name
 * @param {number} version
 * @param {(db: IDBDatabase) => void} upgrade creates the stores
 * @returns {() => Promise<IDBDatabase>}
 */
export function lazyOpen(idb, name, version, upgrade, { timeoutMs = OPEN_TIMEOUT_MS } = {}) {
  let p = null;
  return () => {
    if (p) return p;
    let cur;
    cur = new Promise((resolve, reject) => {
      let settled = false;
      const forget = () => queueMicrotask(() => { if (p === cur) p = null; });
      const fail = (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        forget();
        reject(e instanceof Error ? e : new Error(String(e?.message ?? e ?? 'indexeddb')));
      };
      const timer = setTimeout(() => fail(new Error('indexeddb-timeout')), timeoutMs);
      let req;
      try {
        req = idb.open(name, version);
      } catch (e) {
        fail(e);
        return;
      }
      req.onupgradeneeded = () => upgrade(req.result);
      req.onsuccess = () => {
        const d = req.result;
        if (settled) { try { d.close(); } catch { /* late answer to an open that already gave up */ } return; }
        settled = true;
        clearTimeout(timer);
        d.onversionchange = () => { try { d.close(); } catch { /* closed */ } forget(); };
        d.onclose = () => forget();
        resolve(d);
      };
      req.onerror = () => fail(req.error);
    });
    p = cur;
    return p;
  };
}
