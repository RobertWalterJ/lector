// SPDX-License-Identifier: GPL-3.0-or-later
// Back up and restore: one JSON file holding the library (recent items with their text and the place
// reached in each), settings, bookmarks and highlights. Cached documents are not included (they are
// rebuilt from the file). Restoring merges: nothing already on the phone is wiped.
import { sanitizePrefs } from '../../../src/shared/storage.js';
import { PREFS_KEY, sanitizeExtras } from './prefs.js';
import { createNotes } from './notes.js';
import { createShelves } from './collections.js';
import { createUpNext } from './up-next.js';

export const BACKUP = Object.freeze({ APP: 'lector', FORMAT: 1, MAX_BYTES: 200 * 1024 * 1024, HISTORY_DB: 'lector-history', HISTORY_STORE: 'items' });

export class BackupError extends Error {
  /** @param {'not-backup'|'unknown-version'|'too-large'|'bad-file'} code */
  constructor(code, message) {
    super(message ?? code);
    this.name = 'BackupError';
    this.code = code;
  }
}

/** Opens the existing history database at whatever version it is, creating the store if missing. */
async function openHistory(idb) {
  const open = (version) =>
    new Promise((resolve, reject) => {
      const req = version ? idb.open(BACKUP.HISTORY_DB, version) : idb.open(BACKUP.HISTORY_DB);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(BACKUP.HISTORY_STORE)) req.result.createObjectStore(BACKUP.HISTORY_STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const d = await open();
  if (d.objectStoreNames.contains(BACKUP.HISTORY_STORE)) return d;
  const v = d.version;
  d.close();
  return open(v + 1);
}

async function historyTx(idb, mode, fn) {
  const d = await openHistory(idb);
  try {
    return await new Promise((resolve, reject) => {
      const t = d.transaction(BACKUP.HISTORY_STORE, mode);
      const out = fn(t.objectStore(BACKUP.HISTORY_STORE));
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    d.close();
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const str = (v, max = 2_000_000) => (typeof v === 'string' ? v.slice(0, max) : '');

function cleanBlock(b) {
  if (!isObj(b) || typeof b.text !== 'string') return null;
  const out = { id: num(b.id), type: str(b.type, 40) || 'p', text: b.text };
  if (Number.isFinite(b.level)) out.level = b.level;
  return out;
}

function cleanItem(it) {
  if (!isObj(it) || typeof it.id !== 'string' || !it.id || it.id.length > 2000 || !Array.isArray(it.blocks)) return null;
  const blocks = it.blocks.map(cleanBlock).filter(Boolean);
  const out = {
    id: it.id,
    kind: str(it.kind, 40) || 'text',
    url: str(it.url, 4000),
    title: str(it.title, 500),
    source: str(it.source, 500),
    blocks,
    position: Math.max(0, Math.trunc(num(it.position))),
    sentences: Math.max(0, Math.trunc(num(it.sentences))),
    addedAt: num(it.addedAt, Date.now()),
    openedAt: num(it.openedAt, Date.now()),
  };
  if (isObj(it.notes)) out.notes = it.notes;
  if (typeof it.author === 'string' && it.author) out.author = str(it.author, 300);
  // A small cover (lib/covers.js): only a JPEG data URL of a sensible size is kept.
  if (typeof it.cover === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(it.cover) && it.cover.length <= 150_000) out.cover = it.cover;
  return out;
}

function cleanNote(n) {
  if (!isObj(n) || typeof n.id !== 'string' || typeof n.itemKey !== 'string' || (n.type !== 'bookmark' && n.type !== 'highlight')) return null;
  return {
    id: n.id,
    itemKey: n.itemKey,
    type: n.type,
    sentence: Math.max(0, Math.trunc(num(n.sentence))),
    label: str(n.label, 1000),
    start: Math.trunc(num(n.start)),
    end: Math.trunc(num(n.end)),
    text: str(n.text, 100_000),
    note: str(n.note, 100_000),
    createdAt: num(n.createdAt, Date.now()),
  };
}

function parse(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BackupError('bad-file', 'That file is not a Lector backup.');
  }
  if (!isObj(data) || data.app !== BACKUP.APP) throw new BackupError('not-backup', 'That file is not a Lector backup.');
  if (data.format !== BACKUP.FORMAT) throw new BackupError('unknown-version', 'That backup was made by a different version of Lector.');
  return data;
}

/**
 * @param {{idb?: IDBFactory, storage?: Storage, now?: number}} [deps]
 * @returns {Promise<Blob>} JSON: { app, format, createdAt, prefs, history, notes, shelves? }. `shelves` (collections, tags,
 *   reading states; lib/collections.js) is an optional section added in 0.7: format stays 1, older backups import
 *   without it, and an older Lector ignores it. `upNext` (0.7.5) is the same kind of optional section: the Up next ids, in order.
 */
export async function exportBackup({ idb = globalThis.indexedDB, storage = globalThis.localStorage, now = Date.now() } = {}) {
  let prefs = null;
  try {
    prefs = JSON.parse(storage.getItem(PREFS_KEY) ?? 'null');
  } catch {
    prefs = null;
  }
  const rows = await historyTx(idb, 'readonly', (s) => s.getAll());
  const history = (Array.isArray(rows) ? rows : []).map(cleanItem).filter(Boolean);
  const notes = await createNotes(idb).all();
  const body = { app: BACKUP.APP, format: BACKUP.FORMAT, createdAt: now, prefs: prefs ? { ...sanitizePrefs(prefs), ...sanitizeExtras(prefs) } : null, history, notes };
  const shelves = await createShelves(idb).exportData();
  if (shelves.collections.length || shelves.items.length) body.shelves = shelves;
  const queued = createUpNext(storage).list();
  if (queued.length) body.upNext = queued;
  return new Blob([JSON.stringify(body)], { type: 'application/json' });
}

/**
 * Validates the file, then merges it in. Settings are replaced by the backup's (cleaned with
 * sanitizePrefs); library items are added, or replace an item only when the backup's copy was opened
 * more recently; notes are added when not already present. Nothing is deleted.
 * @param {Blob|File} file
 * @returns {Promise<{prefs: boolean, history: {added: number, updated: number, kept: number}, notes: {added: number},
 *   shelves: {collections: number, items: number}}>}
 */
export async function importBackup(file, { idb = globalThis.indexedDB, storage = globalThis.localStorage } = {}) {
  if (!file || typeof file.text !== 'function') throw new BackupError('bad-file');
  if (file.size > BACKUP.MAX_BYTES) throw new BackupError('too-large', 'That file is too large to be a Lector backup.');
  const data = parse(await file.text());
  const items = (Array.isArray(data.history) ? data.history : []).map(cleanItem).filter(Boolean);
  const notes = (Array.isArray(data.notes) ? data.notes : []).map(cleanNote).filter(Boolean);
  // The phone's own settings (sanitizeExtras) ride along. A backup made before they were saved lacks some or
  // all of them: those keep the value already on the phone.
  let prefs = null;
  if (isObj(data.prefs)) {
    let old = {};
    try { old = JSON.parse(storage.getItem(PREFS_KEY) ?? 'null') ?? {}; } catch { old = {}; }
    const merged = { ...sanitizeExtras(old) };
    const fromBackup = sanitizeExtras(data.prefs);
    for (const k of Object.keys(fromBackup)) if (k in data.prefs) merged[k] = fromBackup[k];
    prefs = { ...sanitizePrefs(data.prefs), ...merged };
  }

  const have = new Map(((await historyTx(idb, 'readonly', (s) => s.getAll())) ?? []).map((r) => [r.id, r]));
  const history = { added: 0, updated: 0, kept: 0 };
  const writes = [];
  for (const it of items) {
    const old = have.get(it.id);
    if (!old) {
      history.added++;
      writes.push(it);
    } else if (it.openedAt > old.openedAt) {
      history.updated++;
      writes.push({ ...it, addedAt: Math.min(old.addedAt ?? it.addedAt, it.addedAt) });
    } else {
      history.kept++;
    }
  }
  if (writes.length) await historyTx(idb, 'readwrite', (s) => writes.forEach((w) => s.put(w)));
  const added = notes.length ? await createNotes(idb).restore(notes) : 0;
  const shelves = isObj(data.shelves) ? await createShelves(idb).restore(data.shelves) : { collections: 0, items: 0 };
  if (prefs) storage.setItem(PREFS_KEY, JSON.stringify(prefs));
  // Up next: ids already on the phone keep their place; the backup's others follow. Items that did not come back are pruned on the next refresh.
  if (Array.isArray(data.upNext)) createUpNext(storage).merge(data.upNext);
  return { prefs: !!prefs, history, notes: { added }, shelves };
}
