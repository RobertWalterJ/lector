// SPDX-License-Identifier: GPL-3.0-or-later
// Bookmarks and highlights, per library item. Kept on the phone only (IndexedDB 'lector-notes').
// An item key is the same id the history uses, so notes follow the item.

import { lazyOpen } from './idb-open.js';

export const NOTES = Object.freeze({ DB: 'lector-notes', STORE: 'notes' });

const NO_EM_DASH = (s) => String(s ?? '').replace(/\s*—\s*/g, ', ');
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

/**
 * @typedef {{id: string, itemKey: string, type: 'bookmark'|'highlight', sentence: number, label: string,
 *   start: number, end: number, text: string, note: string, createdAt: number}} Note
 */

/** IndexedDB-backed notes. `idb` is injectable for tests. */
export function createNotes(idb = globalThis.indexedDB) {
  const db = lazyOpen(idb, NOTES.DB, 1, (d) => {
    const s = d.createObjectStore(NOTES.STORE, { keyPath: 'id' });
    s.createIndex('itemKey', 'itemKey');
  });
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(NOTES.STORE, mode);
      const out = fn(t.objectStore(NOTES.STORE));
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  /** A damaged row is mended (numbers and text the right type) or left out. */
  const txt = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''); // an object never becomes "[object Object]"
  const cleanNote = (r) => {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || typeof r.itemKey !== 'string') return null;
    const num = (v) => (Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);
    return { ...r, type: r.type === 'highlight' ? 'highlight' : 'bookmark', sentence: num(r.sentence), start: num(r.start), end: num(r.end), label: txt(r.label), text: txt(r.text), note: txt(r.note), createdAt: Number.isFinite(r.createdAt) ? r.createdAt : 0 };
  };
  const sortNotes = (a, b) => a.sentence - b.sentence || (a.start ?? 0) - (b.start ?? 0) || a.createdAt - b.createdAt;

  const api = {
    /** Notes for one item in reading order (bookmarks and highlights together). */
    async list(itemKey) {
      const rows = await tx('readonly', (s) => s.index('itemKey').getAll(itemKey));
      return (Array.isArray(rows) ? rows : []).map(cleanNote).filter(Boolean).sort(sortNotes);
    },
    /** @param {{sentence: number, label?: string}} p */
    async addBookmark(itemKey, { sentence, label = '' }, now = Date.now()) {
      const rec = { id: newId(), itemKey, type: 'bookmark', sentence: Math.max(0, Math.trunc(sentence) || 0), label: String(label ?? ''), start: 0, end: 0, text: '', note: '', createdAt: now };
      await tx('readwrite', (s) => s.put(rec));
      return rec;
    },
    /** @param {{start: number, end: number, text: string, note?: string, sentence?: number}} p */
    async addHighlight(itemKey, { start, end, text, note = '', sentence = 0 }, now = Date.now()) {
      const rec = { id: newId(), itemKey, type: 'highlight', sentence: Math.max(0, Math.trunc(sentence) || 0), label: '', start: Math.trunc(start) || 0, end: Math.trunc(end) || 0, text: String(text ?? ''), note: String(note ?? ''), createdAt: now };
      await tx('readwrite', (s) => s.put(rec));
      return rec;
    },
    /** Changes the note text or label of an existing entry. Returns the entry, or null. */
    async update(id, patch) {
      const row = await tx('readonly', (s) => s.get(id));
      if (!row) return null;
      const next = { ...row };
      if (typeof patch.note === 'string') next.note = patch.note;
      if (typeof patch.label === 'string') next.label = patch.label;
      await tx('readwrite', (s) => s.put(next));
      return next;
    },
    async remove(id) {
      await tx('readwrite', (s) => s.delete(id));
    },
    /** Removes every note for an item (when it leaves the library). */
    async removeAll(itemKey) {
      const rows = await api.list(itemKey);
      if (rows.length) await tx('readwrite', (s) => rows.forEach((r) => s.delete(r.id)));
    },
    /** Every note, for backup. */
    async all() {
      const rows = await tx('readonly', (s) => s.getAll());
      return Array.isArray(rows) ? rows : [];
    },
    /** Adds notes from a backup; ones already here (same id) are left alone. Returns how many were added. */
    async restore(records) {
      const have = new Set((await api.all()).map((r) => r.id));
      const fresh = records.filter((r) => !have.has(r.id));
      if (fresh.length) await tx('readwrite', (s) => fresh.forEach((r) => s.put(r)));
      return fresh.length;
    },
    /** Markdown for sharing: title, bookmarks, then highlights with their notes. No em dashes. */
    async exportMarkdown(itemKey, title = 'Untitled') {
      const rows = await api.list(itemKey);
      const marks = rows.filter((r) => r.type === 'bookmark');
      const lights = rows.filter((r) => r.type === 'highlight');
      const out = [`# ${NO_EM_DASH(title).replace(/\s+/g, ' ').trim() || 'Untitled'}`, ''];
      if (marks.length) {
        out.push('## Bookmarks', '');
        for (const m of marks) out.push(`- ${NO_EM_DASH(m.label).trim() || `Sentence ${m.sentence + 1}`}`);
        out.push('');
      }
      if (lights.length) {
        out.push('## Highlights', '');
        for (const h of lights) {
          out.push(...NO_EM_DASH(h.text).trim().split(/\r?\n/).map((l) => `> ${l}`));
          if (h.note?.trim()) out.push('', NO_EM_DASH(h.note).trim());
          out.push('');
        }
      }
      if (!marks.length && !lights.length) out.push('No bookmarks or highlights yet.', '');
      return out.join('\n').replace(/\n+$/, '\n');
    },
  };
  return api;
}
