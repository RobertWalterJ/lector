// SPDX-License-Identifier: GPL-3.0-or-later
// Opens one hostile file through the same code the app runs, and reports what happened as plain data:
//   {status: 'ok', blocks, chars, text} | {status: 'error', code, kind}
// Used by test/hostile.test.js (in one process) and test/hostile/child.mjs (one process per file).
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openDocument, DocumentError } from '../../src/documents/index.js';
import { readPdf } from '../../src/documents/pdf.js';

/** In plain Node there is no DOM: borrow jsdom's. Inside vitest's jsdom environment this does nothing. */
export async function installDom() {
  if (typeof globalThis.DOMParser !== 'undefined' && typeof globalThis.document !== 'undefined') return;
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://localhost/' });
  const w = dom.window;
  for (const k of Object.getOwnPropertyNames(w)) {
    if (k.startsWith('_') || k in globalThis) continue;
    try {
      globalThis[k] = w[k];
    } catch {
      /* read-only on this Node */
    }
  }
  globalThis.window = globalThis;
  globalThis.document = w.document;
}

const pdfjs = { getDocument, OPS };
const readPdfBytes = (bytes, onProgress) => readPdf(bytes, pdfjs, onProgress);

const summary = (blocks) => {
  const text = blocks.map((b) => b.text).join('\n');
  return { blocks: blocks.length, chars: text.length, text };
};

/**
 * @param {{path: 'doc'|'book'|'html'|'backup', file: string, mime?: string}} c
 * @param {Uint8Array} bytes
 */
export async function openCase(c, bytes) {
  try {
    if (c.path === 'doc') {
      const r = await openDocument(bytes, { name: c.file, mime: c.mime ?? '', readPdf: readPdfBytes });
      return { status: 'ok', ...summary(r.blocks), truncated: Boolean(r.truncated) };
    }
    if (c.path === 'book') {
      const { openBook, bookBlocks } = await import('../../mobile/web/lib/book.js');
      const book = await openBook(bytes, { name: c.file, mime: c.mime ?? '' });
      try {
        const r = await bookBlocks(book);
        return { status: 'ok', ...summary(r.blocks), truncated: r.truncated };
      } finally {
        book.destroy?.();
      }
    }
    if (c.path === 'html') {
      const { articleFromHtml, ArticleError } = await import('../../mobile/web/lib/article.js');
      try {
        const a = articleFromHtml(new TextDecoder().decode(bytes), 'https://news.example.ca/story');
        return { status: 'ok', ...summary(a.blocks) };
      } catch (e) {
        if (e instanceof ArticleError) return { status: 'error', code: e.code, kind: 'ArticleError' };
        throw e;
      }
    }
    if (c.path === 'backup') {
      await import('fake-indexeddb/auto');
      const { importBackup, BackupError } = await import('../../mobile/web/lib/backup.js');
      const store = new Map();
      const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
      const { IDBFactory } = await import('fake-indexeddb');
      const idb = new IDBFactory();
      try {
        const r = await importBackup(new Blob([bytes]), { idb, storage });
        const { createHistory } = await import('../../mobile/web/lib/history.js');
        void createHistory;
        const saved = await new Promise((resolve, reject) => {
          const open = idb.open('lector-history');
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains('items')) return resolve([]);
            const all = db.transaction('items').objectStore('items').getAll();
            all.onsuccess = () => resolve(all.result);
            all.onerror = () => reject(all.error);
          };
          open.onerror = () => reject(open.error);
        });
        const text = JSON.stringify({ saved, prefs: store.get('lector-prefs') ?? store.get([...store.keys()][0] ?? '') ?? null });
        return { status: 'ok', blocks: saved.length, chars: text.length, text, saved, summary: r };
      } catch (e) {
        if (e instanceof BackupError) return { status: 'error', code: e.code, kind: 'BackupError' };
        throw e;
      }
    }
    throw new Error(`unknown path ${c.path}`);
  } catch (e) {
    if (e instanceof DocumentError || e?.name === 'DocumentError') return { status: 'error', code: e.code, kind: 'DocumentError' };
    // Anything else is a crash: the caller fails the case and shows this.
    return { status: 'crash', message: String(e?.stack ?? e).slice(0, 600) };
  }
}

/** What must hold for a result, as a list of problems (empty when all is well). */
export function judge(c, r) {
  const bad = [];
  if (r.status === 'crash') bad.push(`crashed: ${r.message}`);
  if (r.status === 'error' && c.mustOk) bad.push(`expected to open, got ${r.kind} ${r.code}`);
  if (c.mustErr) {
    if (r.status === 'ok') bad.push(`expected an error (${c.mustErr.join(' or ')}), but it opened`);
    else if (r.status === 'error' && !c.mustErr.includes(r.code)) bad.push(`expected ${c.mustErr.join(' or ')}, got ${r.code}`);
  }
  if (r.status === 'ok') {
    if (c.maxChars !== undefined && r.chars > c.maxChars) bad.push(`${r.chars} characters came out (limit ${c.maxChars})`);
    for (const n of c.notIn ?? []) {
      if (typeof n === 'string' ? r.text.includes(n) : n.test(r.text)) bad.push(`forbidden text came out: ${n}`);
    }
  }
  return bad;
}
