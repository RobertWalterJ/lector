// SPDX-License-Identifier: GPL-3.0-or-later
// Back up and restore: one JSON file holding the library (recent items with their text and the place
// reached in each), settings, bookmarks and highlights. Cached documents are not included (they are
// rebuilt from the file). Restoring merges: nothing already on the phone is wiped.
import { sanitizePrefs } from '../../../src/shared/storage.js';
import { LIMITS } from '../../../src/constants.js';
import { cleanText } from '../../../src/extractor/blocks.js';
import { safeLinkUrl } from '../../../src/shared/url-safety.js';
import { PREFS_KEY, sanitizeExtras } from './prefs.js';
import { createNotes } from './notes.js';
import { createShelves } from './collections.js';
import { createUpNext } from './up-next.js';

export const BACKUP = Object.freeze({
  APP: 'lector',
  FORMAT: 1,
  MAX_BYTES: 200 * 1024 * 1024,
  HISTORY_DB: 'lector-history',
  HISTORY_STORE: 'items',
  // What one restore may bring in. A real library is far below all of these.
  MAX_ITEMS: 5000,
  MAX_NOTES: 50_000,
  MAX_UP_NEXT: 500,
  MAX_ID_CHARS: 2000,
});

/** The kinds of library item the app creates. Anything else in a backup becomes 'text'. */
const KINDS = new Set(['text', 'url', 'document']);
/** The block types the readers produce. */
const BLOCK_TYPES = new Set(['paragraph', 'heading', 'listItem', 'quote', 'tableRow', 'row', 'rows']);
const SET_ASIDE_KEYS = ['references', 'footnotes', 'tables', 'figures', 'captions', 'unreadable', 'other'];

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

/** A time in milliseconds: a finite, non-negative number no later than a day ahead; otherwise now. */
const time = (v) => (Number.isFinite(v) && v >= 0 && v <= Date.now() + 86_400_000 ? v : Date.now());
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const str = (v, max = 2_000_000) => (typeof v === 'string' ? v.slice(0, max) : '');
/** One line of display text: control and invisible characters out, spaces collapsed, cut to max. */
const line = (v, max) => cleanText(str(v, max * 4)).slice(0, max);
const int = (v, min, max) => Math.min(max, Math.max(min, Math.trunc(num(v))));

/** Blocks, with the same limits a document gets when it is opened: count, characters in a block and in all. */
function cleanBlocks(list) {
  const out = [];
  let chars = 0;
  for (const b of list) {
    if (out.length >= LIMITS.MAX_BLOCKS) break;
    if (!isObj(b) || typeof b.text !== 'string') continue;
    const text = cleanText(b.text.slice(0, LIMITS.MAX_BLOCK_CHARS * 2)).slice(0, LIMITS.MAX_BLOCK_CHARS);
    if (!text) continue;
    if (chars + text.length > LIMITS.MAX_TEXT_CHARS) break;
    chars += text.length;
    const block = { id: out.length, type: BLOCK_TYPES.has(b.type) ? b.type : 'paragraph', text };
    if (Number.isInteger(b.level) && b.level >= 1 && b.level <= 6) block.level = b.level;
    out.push(block);
  }
  return out;
}

/** The notes a document carries (set-aside counts, scanned and read-from-picture pages): known keys, numbers only. */
function cleanDocNotes(n) {
  if (!isObj(n)) return undefined;
  const pages = (a) => (Array.isArray(a) ? [...new Set(a.slice(0, 20_000).filter((x) => Number.isSafeInteger(x) && x > 0 && x <= 1_000_000))] : []);
  const out = {};
  if (isObj(n.setAside)) {
    const set = {};
    for (const k of SET_ASIDE_KEYS) if (Number.isFinite(n.setAside[k])) set[k] = int(n.setAside[k], 0, 10_000_000);
    out.setAside = set;
  }
  const scan = pages(n.scanPages);
  if (scan.length) out.scanPages = scan;
  const ocr = pages(n.ocrPages);
  if (ocr.length) out.ocrPages = ocr;
  if (n.truncated === true) out.truncated = true;
  return Object.keys(out).length ? out : undefined;
}

function cleanItem(it) {
  if (!isObj(it) || typeof it.id !== 'string' || !it.id || it.id.length > BACKUP.MAX_ID_CHARS || !Array.isArray(it.blocks)) return null;
  const blocks = cleanBlocks(it.blocks);
  if (!blocks.length) return null;
  const out = {
    id: it.id,
    kind: KINDS.has(it.kind) ? it.kind : 'text',
    // A link is kept only if it is an ordinary web address (it is fetched again, and shown, later).
    url: safeLinkUrl(str(it.url, 4000)) ?? '',
    title: line(it.title, 500),
    source: line(it.source, 500),
    blocks,
    position: int(it.position, 0, LIMITS.MAX_BLOCKS * 100),
    sentences: int(it.sentences, 0, LIMITS.MAX_TEXT_CHARS),
    addedAt: time(it.addedAt),
    openedAt: time(it.openedAt),
  };
  const notes = cleanDocNotes(it.notes);
  if (notes) out.notes = notes;
  if (typeof it.author === 'string' && it.author) out.author = line(it.author, 300);
  // A small cover (lib/covers.js): only a JPEG data URL of a sensible size is kept.
  if (typeof it.cover === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(it.cover) && it.cover.length <= 150_000) out.cover = it.cover;
  return out;
}

function cleanNote(n) {
  if (!isObj(n) || typeof n.id !== 'string' || typeof n.itemKey !== 'string' || (n.type !== 'bookmark' && n.type !== 'highlight')) return null;
  if (!n.id || n.id.length > BACKUP.MAX_ID_CHARS || !n.itemKey || n.itemKey.length > BACKUP.MAX_ID_CHARS) return null;
  return {
    id: n.id,
    itemKey: n.itemKey,
    type: n.type,
    sentence: int(n.sentence, 0, LIMITS.MAX_BLOCKS * 100),
    label: line(n.label, 1000),
    start: int(n.start, 0, LIMITS.MAX_BLOCK_CHARS),
    end: int(n.end, 0, LIMITS.MAX_BLOCK_CHARS),
    text: str(n.text, 100_000),
    note: str(n.note, 100_000),
    createdAt: time(n.createdAt),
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
 * Every readable item is restored, however old and however many; there is no cap. A row that is damaged (no text, no id) cannot be
 * restored and is counted in `history.skipped`. The Library's own tidy-up (lib/tidy.js) applies to restored items like any other:
 * it only ever removes finished, unshelved items with no notes that were last opened over 30 days ago.
 * @returns {Promise<{prefs: boolean, history: {added: number, updated: number, kept: number, skipped: number}, notes: {added: number},
 *   shelves: {collections: number, items: number}}>}
 */
export async function importBackup(file, { idb = globalThis.indexedDB, storage = globalThis.localStorage } = {}) {
  if (!file || typeof file.text !== 'function') throw new BackupError('bad-file');
  if (file.size > BACKUP.MAX_BYTES) throw new BackupError('too-large', 'That file is too large to be a Lector backup.');
  const data = parse(await file.text());
  const rawItems = Array.isArray(data.history) ? data.history.slice(0, BACKUP.MAX_ITEMS) : [];
  const items = rawItems.map(cleanItem).filter(Boolean);
  const notes = (Array.isArray(data.notes) ? data.notes.slice(0, BACKUP.MAX_NOTES) : []).map(cleanNote).filter(Boolean);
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
  const history = { added: 0, updated: 0, kept: 0, skipped: 0 };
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
  history.skipped = rawItems.length - items.length;
  if (writes.length) await historyTx(idb, 'readwrite', (s) => writes.forEach((w) => s.put(w)));
  const added = notes.length ? await createNotes(idb).restore(notes) : 0;
  const shelves = isObj(data.shelves) ? await createShelves(idb).restore(data.shelves) : { collections: 0, items: 0 };
  if (prefs) storage.setItem(PREFS_KEY, JSON.stringify(prefs));
  // Up next: ids already on the phone keep their place; the backup's others follow. Items that did not come back are pruned on the next refresh.
  if (Array.isArray(data.upNext)) createUpNext(storage).merge(data.upNext.slice(0, BACKUP.MAX_UP_NEXT).filter((x) => typeof x === 'string' && x.length <= BACKUP.MAX_ID_CHARS));
  return { prefs: !!prefs, history, notes: { added }, shelves };
}
