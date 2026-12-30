// @vitest-environment jsdom
// Crash, hang and soft-lock hardening (0.9.1, 11 Dec 2026). One test group per bug found; each fails on the 0.9.0 code.
// The browser-level checks (a real page, a real PDF worker) are in test/robust/regress.mjs.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { installFaultHandlers } from '../mobile/web/lib/faults.js';
import { runPdfWorker, PDF_SILENCE_MS } from '../mobile/web/lib/documents.js';
import { DocumentError } from '../src/documents/errors.js';
import { createHistory, cleanItem } from '../mobile/web/lib/history.js';
import { createDocCache, validDoc } from '../mobile/web/lib/doc-cache.js';
import { createFileStore } from '../mobile/web/lib/file-store.js';
import { createShelves } from '../mobile/web/lib/collections.js';
import { createNotes } from '../mobile/web/lib/notes.js';
import { lazyOpen } from '../mobile/web/lib/idb-open.js';
import { loadPrefs, savePrefs, updatePrefs, PREFS_KEY } from '../mobile/web/lib/prefs.js';
import { JOURNAL_KEY, clearJournal, readJournal, replayJournal, writeJournal } from '../mobile/web/lib/position-journal.js';
import { withTimeout, TimeoutError } from '../mobile/web/lib/timeout.js';
import { NativeReader, STATES } from '../mobile/web/lib/native-reader.js';
import { buildDocument } from '../src/playback/document-model.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fresh = () => new IDBFactory();

// ---------------------------------------------------------------------------------------------------------
describe('faults: an error nobody caught is answered with a toast and the app carries on', () => {
  it('logs, toasts once, and never throws', () => {
    const win = new EventTarget();
    const onFault = vi.fn();
    const log = vi.fn();
    let t = 0;
    const { faults } = installFaultHandlers({ win, onFault, log, now: () => (t += 100) });
    const ev = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason: new Error('boom') });
    win.dispatchEvent(ev);
    win.dispatchEvent(Object.assign(new Event('error', { cancelable: true }), { error: new Error('second') }));
    expect(faults).toHaveLength(2);
    expect(ev.defaultPrevented).toBe(true);
    expect(onFault).toHaveBeenCalledTimes(1); // the second is inside the quiet window
    expect(log).toHaveBeenCalledTimes(2);
    expect(win.__lectorFaults).toBe(faults);
  });
  it('ignores the harmless ResizeObserver notice and survives a toast that throws', () => {
    const win = new EventTarget();
    const { faults } = installFaultHandlers({ win, onFault: () => { throw new Error('toast broke'); }, log: () => {} });
    win.dispatchEvent(Object.assign(new Event('error'), { message: 'ResizeObserver loop completed with undelivered notifications.' }));
    expect(faults).toHaveLength(0);
    expect(() => win.dispatchEvent(Object.assign(new Event('error'), { message: 'real' }))).not.toThrow();
    expect(faults).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe('PDF worker: a crashed, silent or superseded worker is ended and the next open works', () => {
  class FakeWorker {
    terminated = 0;
    posted = [];
    terminate() { this.terminated++; }
    postMessage(m) { this.posted.push(m); }
  }
  const bytes = () => new Uint8Array([1, 2, 3]);
  it('rejects when the worker throws, and ends it', async () => {
    const w = new FakeWorker();
    const p = runPdfWorker(bytes(), null, () => w, 5000);
    w.onerror({ message: 'out of memory' });
    await expect(p).rejects.toMatchObject({ name: 'DocumentError', code: 'unreadable' });
    expect(w.terminated).toBe(1);
  });
  it('rejects when the worker sends something unreadable', async () => {
    const w = new FakeWorker();
    const p = runPdfWorker(bytes(), null, () => w, 5000);
    w.onmessageerror();
    await expect(p).rejects.toMatchObject({ code: 'unreadable' });
    expect(w.terminated).toBe(1);
  });
  it('gives up on a worker that goes silent long before the overall limit', async () => {
    const w = new FakeWorker();
    const t0 = Date.now();
    const p = runPdfWorker(bytes(), null, () => w, 60_000, { silenceMs: 40 });
    await expect(p).rejects.toMatchObject({ code: 'unreadable', detail: 'silent' });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(w.terminated).toBe(1);
    expect(PDF_SILENCE_MS).toBeLessThan(5 * 60_000);
  });
  it('lets a worker that keeps reporting pages run on', async () => {
    const w = new FakeWorker();
    const seen = [];
    const p = runPdfWorker(bytes(), (a, b) => seen.push([a, b]), () => w, 60_000, { silenceMs: 80 });
    const id = w.posted[0].id;
    for (let page = 1; page <= 4; page++) { await sleep(40); w.onmessage({ data: { id, progress: { page, total: 4 } } }); }
    w.onmessage({ data: { id, done: true, result: { ok: 1 } } });
    await expect(p).resolves.toEqual({ ok: 1 });
    expect(seen).toHaveLength(4);
  });
  it('ends the worker when a newer open aborts it, and refuses to start on an aborted signal', async () => {
    const w = new FakeWorker();
    const ac = new AbortController();
    const p = runPdfWorker(bytes(), null, () => w, 5000, { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ detail: 'aborted' });
    expect(w.terminated).toBe(1);
    const made = vi.fn();
    await expect(runPdfWorker(bytes(), null, made, 5000, { signal: ac.signal })).rejects.toMatchObject({ detail: 'aborted' });
    expect(made).not.toHaveBeenCalled();
  });
  it('after a crash the next open starts a fresh worker and succeeds', async () => {
    const first = new FakeWorker();
    const a = runPdfWorker(bytes(), null, () => first, 5000);
    first.onerror({ message: 'crash' });
    await expect(a).rejects.toBeInstanceOf(DocumentError);
    const second = new FakeWorker();
    const b = runPdfWorker(bytes(), null, () => second, 5000);
    second.onmessage({ data: { id: second.posted[0].id, done: true, result: { blocks: [] } } });
    await expect(b).resolves.toEqual({ blocks: [] });
    expect(second).not.toBe(first);
  });
  it('is not hurt by a worker that cannot be made or will not take the bytes', async () => {
    await expect(runPdfWorker(bytes(), null, () => { throw new Error('no worker'); }, 5000)).rejects.toMatchObject({ code: 'unreadable' });
    const w = new FakeWorker();
    w.postMessage = () => { throw new Error('detached'); };
    await expect(runPdfWorker(bytes(), null, () => w, 5000)).rejects.toMatchObject({ code: 'unreadable' });
    expect(w.terminated).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe('Library storage: one damaged row never hides the Library, and writes cannot overwrite each other', () => {
  const item = (over = {}) => ({ kind: 'text', title: 'A note', blocks: [{ id: 0, type: 'paragraph', text: 'One. Two. Three.' }], sentences: 3, ...over });

  it('a position write and a view write made at the same moment both survive', async () => {
    const h = createHistory(fresh());
    const id = await h.save(item());
    await Promise.all([h.setPosition(id, 2, 3), h.patch(id, { view: 'pages' }), h.setPosition(id, 1, 3), h.patch(id, { academic: true })]);
    const got = await h.get(id);
    expect(got.view).toBe('pages');
    expect(got.academic).toBe(true);
    expect([1, 2]).toContain(got.position);
  });
  it('saving an item again keeps the place reached while the save was in flight', async () => {
    const h = createHistory(fresh());
    const id = await h.save(item());
    await Promise.all([h.setPosition(id, 2, 3), h.save(item())]);
    expect((await h.get(id)).position).toBe(2);
  });
  it('cleanItem mends a damaged row and drops one that cannot be mended', () => {
    expect(cleanItem(null)).toBeNull();
    expect(cleanItem('text')).toBeNull();
    expect(cleanItem({ title: 'no id' })).toBeNull();
    const c = cleanItem({ id: 'x', blocks: 'nope', openedAt: 'soon', position: -4, sentences: NaN, title: 7, pdf: 'x', book: [1], cover: 5 });
    expect(c).toMatchObject({ id: 'x', blocks: [], openedAt: 0, position: 0, sentences: 0, title: '' });
    expect('pdf' in c).toBe(false);
    expect('book' in c).toBe(false);
    expect('cover' in c).toBe(false);
    expect(cleanItem({ id: 'y', blocks: [{ text: 'ok' }, null, { text: 5 }, 'x'] }).blocks).toEqual([{ text: 'ok' }]);
  });
  it('list still returns the good items when other rows are damaged', async () => {
    const idb = fresh();
    const h = createHistory(idb);
    const good = await h.save(item({ title: 'Good one' }));
    // Damaged rows written straight into the store, as an interrupted write or an older build might leave them.
    const db = await new Promise((res) => { const r = idb.open('lector-history', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => {
      const t = db.transaction('items', 'readwrite');
      const s = t.objectStore('items');
      s.put({ id: 'bad1', openedAt: 'never', blocks: 7 });
      s.put({ id: 'bad2' });
      s.put({ id: 'bad3', title: 4, openedAt: NaN, sentences: 'many', position: {} });
      t.oncomplete = res;
    });
    // A damaged item opens as "nothing to read", not as an exception (read before list(), which tidies old rows away).
    expect((await h.get('bad1')).blocks).toEqual([]);
    const list = await h.list();
    expect(list.map((i) => i.id)).toContain(good);
    expect(list.every((i) => typeof i.title === 'string' && Number.isFinite(i.openedAt) && Number.isFinite(i.progress))).toBe(true);
  });
  it('a position past the end is held inside the document', async () => {
    const h = createHistory(fresh());
    const id = await h.save(item());
    await h.setPosition(id, 99, 3);
    expect((await h.get(id)).position).toBe(2);
  });
});

describe('IndexedDB open: a failure is not remembered for ever', () => {
  it('tries again after a failed open', async () => {
    const real = fresh();
    let n = 0;
    const flaky = { open: (...a) => { if (n++ === 0) throw new Error('storage unavailable'); return real.open(...a); } };
    const db = lazyOpen(flaky, 'x', 1, (d) => d.createObjectStore('s'));
    await expect(db()).rejects.toThrow();
    const d = await db();
    expect(d.objectStoreNames.contains('s')).toBe(true);
    expect(await db()).toBe(d); // and the working connection is shared
  });
  it('gives up on an open that never answers, and tries again next time', async () => {
    let n = 0;
    const real = fresh();
    const stuck = { open: (...a) => (n++ === 0 ? {} : real.open(...a)) };
    const db = lazyOpen(stuck, 'y', 1, (d) => d.createObjectStore('s'), { timeoutMs: 30 });
    await expect(db()).rejects.toThrow(/timeout/);
    await expect(db()).resolves.toBeTruthy();
  });
  it('a Library that failed to open once works on the next call', async () => {
    const real = fresh();
    let n = 0;
    const h = createHistory({ open: (...a) => { if (n++ === 0) throw new Error('blocked'); return real.open(...a); } });
    await expect(h.list()).rejects.toThrow();
    await expect(h.list()).resolves.toEqual([]);
  });
});

describe('document cache and file store: damaged rows are mended or dropped, never trusted', () => {
  it('a cached document that is not a document is thrown away and read again', async () => {
    const idb = fresh();
    const c = createDocCache(idb);
    expect(validDoc({ kind: 'pdf', blocks: [{ text: 'x' }] })).toBe(true);
    expect(validDoc({ kind: 'pdf', blocks: [] })).toBe(false);
    expect(validDoc({ blocks: [{}] })).toBe(false);
    expect(validDoc(null)).toBe(false);
    const db = await new Promise((res) => { const r = idb.open('lector-docs', 1); r.onsuccess = () => res(r.result); r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'key' }); });
    await new Promise((res) => { const t = db.transaction('docs', 'readwrite'); t.objectStore('docs').put({ key: 'k', doc: { blocks: 'oops' }, size: 10, lastUsed: 1 }); t.oncomplete = res; });
    expect(await c.get('k')).toBeNull();
    expect((await c.stats()).count).toBe(0);
  });
  it('a row with no size does not make eviction throw away every other document', async () => {
    const idb = fresh();
    const c = createDocCache(idb, { maxBytes: 5000 });
    await c.put('a', { blocks: [{ text: 'a'.repeat(100) }] }, 1);
    const db = await new Promise((res) => { const r = idb.open('lector-docs', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = db.transaction('docs', 'readwrite'); t.objectStore('docs').put({ key: 'bad', doc: { blocks: [{ text: 'b' }] }, lastUsed: 2 }); t.oncomplete = res; });
    await c.put('c', { blocks: [{ text: 'c'.repeat(100) }] }, 3);
    expect(await c.get('a')).not.toBeNull();
    expect(await c.get('c')).not.toBeNull();
  });
  it('a stored file whose bytes are damaged reads as missing, not as a crash', async () => {
    const idb = fresh();
    const f = createFileStore(idb);
    await f.put('k', new Uint8Array([1, 2, 3]));
    const db = await new Promise((res) => { const r = idb.open('lector-files', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = db.transaction(['files', 'index'], 'readwrite'); t.objectStore('files').put({ key: 'k', bytes: 'garbage' }); t.oncomplete = res; });
    expect(await f.get('k')).toBeNull();
  });
  it('shelves and notes leave out damaged rows instead of throwing on them', async () => {
    const idb = fresh();
    const shelves = createShelves(idb);
    await shelves.createCollection({ name: 'Keep' });
    const notes = createNotes(idb);
    await notes.addBookmark('item', { sentence: 2, label: 'here' });
    const sdb = await new Promise((res) => { const r = idb.open('lector-shelves', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = sdb.transaction(['collections', 'items'], 'readwrite'); t.objectStore('collections').put({ id: 'c2', name: 5 }); t.objectStore('items').put({ itemKey: 'i', collections: 'nope', tags: 7, state: 'weird' }); t.oncomplete = res; });
    const ndb = await new Promise((res) => { const r = idb.open('lector-notes', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = ndb.transaction('notes', 'readwrite'); t.objectStore('notes').put({ id: 'n2', itemKey: 'item', sentence: 'x', text: 4, type: 'zzz' }); t.oncomplete = res; });
    expect((await shelves.collections()).every((c) => typeof c.name === 'string' && c.name)).toBe(true);
    expect((await shelves.collections()).map((c) => c.name)).toContain('Keep');
    expect(await shelves.list()).toBeDefined();
    expect(await shelves.counts()).toBeDefined();
    const rows = await notes.list('item');
    expect(rows.length).toBe(2);
    expect(rows.every((r) => Number.isInteger(r.sentence) && typeof r.text === 'string')).toBe(true);
  });
});

describe('settings: damaged or unwritable storage never stops the app', () => {
  const store = (initial) => { const m = new Map(initial ? [[PREFS_KEY, initial]] : []); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
  it('starts with the defaults from broken text, a list, a number or nothing', () => {
    const d = loadPrefs(store());
    for (const raw of ['{"speed":', '[1,2,3]', '42', '"x"', 'null', '']) expect(loadPrefs(store(raw))).toEqual(d);
  });
  it('keeps the valid keys of a partly bad record', () => {
    const p = loadPrefs(store(JSON.stringify({ speed: 1.5, size: 'huge', background: 'night', skipBy: 9999 })));
    expect(p.speed).toBe(1.5);
    expect(p.background).toBe('night');
    expect(typeof p.size).toBe('number');
  });
  it('a full or missing store does not throw, and the change holds for the session', () => {
    const full = { getItem: () => null, setItem: () => { throw new DOMException('quota', 'QuotaExceededError'); } };
    expect(() => savePrefs(loadPrefs(full), full)).not.toThrow();
    const next = updatePrefs({ speed: 1.8 }, full);
    expect(next.speed).toBe(1.8);
    expect(loadPrefs(full).speed).toBe(1.8);
    expect(() => savePrefs(loadPrefs(null), null)).not.toThrow();
    savePrefs(loadPrefs(store()), store()); // a working store clears the in-memory copy
    expect(loadPrefs(store()).speed).not.toBe(1.8);
  });
});

describe('position journal: a crash between the sentence and the Library write loses nothing', () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
  it('writes, reads, and clears only the place it saved', () => {
    const s = mem();
    expect(writeJournal('a', 5, 20, s, 1)).toBe(true);
    expect(readJournal(s)).toEqual({ id: 'a', index: 5, total: 20, at: 1 });
    writeJournal('a', 6, 20, s, 2);
    clearJournal('a', 5, s); // an older save landing late must not erase the newer place
    expect(readJournal(s).index).toBe(6);
    clearJournal('a', 6, s);
    expect(readJournal(s)).toBeNull();
  });
  it('refuses nonsense and survives damaged text or a throwing store', () => {
    const s = mem();
    expect(writeJournal('', 1, 5, s)).toBe(false);
    expect(writeJournal('a', -1, 5, s)).toBe(false);
    expect(writeJournal('a', 1, 0, s)).toBe(false);
    s.setItem(JOURNAL_KEY, '{"id":"a","i":"x"');
    expect(readJournal(s)).toBeNull();
    expect(writeJournal('a', 1, 5, { setItem: () => { throw new Error('full'); } })).toBe(false);
  });
  it('replays a cut-short save into the Library at the next start', async () => {
    const h = createHistory(fresh());
    const id = await h.save({ kind: 'text', title: 'T', blocks: [{ id: 0, type: 'paragraph', text: 'a b c' }], sentences: 40 });
    const s = mem();
    writeJournal(id, 31, 40, s); // the app was killed here: the Library still says 0
    expect((await h.get(id)).position).toBe(0);
    expect(await replayJournal(h, s)).toBe(true);
    expect((await h.get(id)).position).toBe(31);
    expect(readJournal(s)).toBeNull();
  });
  it('leaves the journal for next time when the Library will not take the write, and ignores an item that is gone', async () => {
    const s = mem();
    writeJournal('x', 3, 9, s);
    expect(await replayJournal({ setPosition: async () => { throw new Error('storage'); } }, s)).toBe(false);
    expect(readJournal(s)).not.toBeNull();
    const h = createHistory(fresh());
    expect(await replayJournal(h, s)).toBe(true); // no such item: nothing to do, and the journal is cleared
    expect(readJournal(s)).toBeNull();
  });
});

describe('withTimeout', () => {
  it('ends a wait that never finishes, and hands a late result to be cleaned up', async () => {
    let release;
    const slow = new Promise((r) => { release = r; });
    const late = vi.fn();
    await expect(withTimeout(slow, 20, 'The thing', late)).rejects.toBeInstanceOf(TimeoutError);
    release('late value');
    await sleep(5);
    expect(late).toHaveBeenCalledWith('late value');
  });
  it('passes a result and an error through when they come in time', async () => {
    await expect(withTimeout(Promise.resolve(7), 50)).resolves.toBe(7);
    await expect(withTimeout(Promise.reject(new Error('x')), 50)).rejects.toThrow('x');
  });
});

// ---------------------------------------------------------------------------------------------------------
describe('native reader: stuck "playing" with no audio ends in a state the screen can show', () => {
  const doc = () => buildDocument([{ id: 1, type: 'paragraph', text: 'One sentence here. Another sentence there. And a third one.' }]);
  class Plugin {
    calls = [];
    listeners = new Map();
    snapshot = { state: 'idle', index: 0, count: 0 };
    hang = new Set();
    addListener(n, fn) { this.listeners.set(n, fn); return Promise.resolve({ remove() {} }); }
    fire(n, d) { this.listeners.get(n)?.(d); }
    call(name, o) { this.calls.push([name, o]); return this.hang.has(name) ? new Promise(() => {}) : Promise.resolve(); }
    load(o) { return this.call('load', o); }
    play() { return this.call('play'); }
    pause() { return this.call('pause'); }
    seek(o) { return this.call('seek', o); }
    setRate(o) { return this.call('setRate', o); }
    setVoice(o) { return this.call('setVoice', o); }
    stop() { return this.call('stop'); }
    fadeOutAndPause(o) { return this.call('fade', o); }
    state() { return this.hang.has('state') ? new Promise(() => {}) : Promise.resolve(this.snapshot); }
    names() { return this.calls.map((c) => c[0]); }
  }
  const SMALL = { PREPARING_MS: 40, PLAYING_MS: 40, ASK_MS: 30, CALL_MS: 60 };
  const make = () => {
    const p = new Plugin();
    const r = new NativeReader(p, { watch: SMALL });
    r.setDocument(doc(), 0);
    const errors = [];
    r.on('error', (e) => errors.push(e));
    return { p, r, errors };
  };

  it('a service that never answers after play ends as an error and idle, not PREPARING for ever', async () => {
    const { p, r, errors } = make();
    p.snapshot = { state: 'idle', index: 0, count: 0 };
    r.play();
    expect(r.state).toBe(STATES.PREPARING);
    await sleep(200);
    expect(r.state).toBe(STATES.IDLE);
    expect(errors.map((e) => e.code)).toEqual(['stalled']);
  });
  it('a service that says it is playing keeps the screen playing even when the events went missing', async () => {
    const { p, r, errors } = make();
    r.play();
    await sleep(5);
    p.snapshot = { state: 'playing', index: 1, count: 3 };
    await sleep(120);
    expect(r.state).toBe(STATES.PLAYING);
    expect(errors).toHaveLength(0);
  });
  it('a service found paused brings the screen to paused', async () => {
    const { p, r } = make();
    r.play();
    await sleep(5);
    p.snapshot = { state: 'paused', index: 0, count: 3 };
    await sleep(120);
    expect(r.state).toBe(STATES.PAUSED);
  });
  it('a service that will not even answer the check ends reading with an error', async () => {
    const { p, r, errors } = make();
    r.play();
    await sleep(5);
    p.hang.add('state');
    await sleep(200);
    expect(r.state).toBe(STATES.IDLE);
    expect(errors[0]?.code).toBe('stalled');
  });
  it('events from the service keep the watchdog quiet', async () => {
    const { p, r, errors } = make();
    p.snapshot = { state: 'idle', index: 0, count: 0 };
    r.play();
    await sleep(5);
    for (let i = 0; i < 8; i++) { p.fire('word', { index: 0, start: 0, end: 3 }); await sleep(15); }
    expect(r.state).toBe(STATES.PLAYING);
    expect(errors).toHaveLength(0);
  });
  it('a plugin call that never returns does not freeze the calls behind it', async () => {
    const { p, r, errors } = make();
    p.hang.add('load');
    r.play();
    await sleep(150);
    expect(errors.length).toBeGreaterThan(0);
    p.hang.delete('load');
    r.stop();
    r.play();
    await sleep(20);
    expect(p.names().filter((n) => n === 'load').length).toBeGreaterThan(1); // the queue was sent again, so the chain moved on
  });
  it('after an error the next play loads the queue again from where it was', async () => {
    const { p, r } = make();
    r.play();
    await sleep(5);
    p.fire('sentence', { index: 1, audible: true });
    expect(r.state).toBe(STATES.PLAYING);
    p.fire('error', { code: 'synthesis-failed', index: 1 });
    expect(r.state).toBe(STATES.IDLE);
    const loads = () => p.names().filter((n) => n === 'load').length;
    const before = loads();
    r.play();
    await sleep(5);
    expect(loads()).toBe(before + 1);
    expect(p.calls.filter((c) => c[0] === 'load').at(-1)[1].start).toBe(1);
  });
  it('a service that was killed and restarted (nothing loaded) is noticed on resume', async () => {
    const { p, r } = make();
    r.play();
    await sleep(5);
    p.fire('sentence', { index: 1, audible: true });
    expect(r.state).toBe(STATES.PLAYING);
    p.snapshot = { state: 'idle', index: 0, count: 0 };
    await r.resync();
    expect(r.state).toBe(STATES.IDLE);
    expect(r.index).toBe(1); // the place is kept
    p.snapshot = { state: 'paused', index: 1, count: 3 };
    r.play();
    await sleep(5);
    expect(p.names().filter((n) => n === 'load')).toHaveLength(2);
  });
  it('the plugin telling us the service stopped puts the screen at idle', async () => {
    const { p, r } = make();
    r.play();
    await sleep(5);
    p.fire('sentence', { index: 0, audible: true });
    p.fire('state', { state: 'stopped' });
    expect(r.state).toBe(STATES.IDLE);
  });
  it('the sleep timer firing while the voice is still starting pauses at once instead of being lost', async () => {
    const { p, r } = make();
    r.play();
    expect(r.state).toBe(STATES.PREPARING);
    r.fadeOutAndPause(3000);
    expect(r.state).toBe(STATES.PAUSED);
    await sleep(5);
    expect(p.names()).toContain('pause');
  });
  it('a dragged speed slider sends the latest speed once, not every step', async () => {
    const { p, r } = make();
    r.play();
    await sleep(5);
    for (const v of [1.1, 1.2, 1.3, 1.4, 1.5]) r.setSpeed(v);
    await sleep(10);
    const sent = p.calls.filter((c) => c[0] === 'setRate').map((c) => c[1].rate);
    expect(sent).toEqual([1.5]);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe('sheets: a layer is always taken down, the screen is unlocked, and only the top sheet takes focus', () => {
  let sheetMod;
  beforeEach(async () => {
    document.body.innerHTML = '<div id="app"><section class="screen" id="s1"></section></div><div id="sheet-root"></div>';
    globalThis.matchMedia = globalThis.matchMedia ?? (() => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    window.matchMedia = globalThis.matchMedia;
    sheetMod = await import('../mobile/web/ui/sheet.js');
    while (sheetMod.closeTop()) { /* clear anything left by an earlier test */ }
  });
  it('a close handler that throws does not leave the layer over the page', async () => {
    const api = sheetMod.openSheet({ title: 'T', build: () => {}, onClose: () => { throw new Error('cleanup failed'); } });
    expect(document.querySelectorAll('.sheet-layer')).toHaveLength(1);
    expect(() => api.close()).not.toThrow();
    expect(sheetMod.hasSheet()).toBe(false);
    expect(document.getElementById('s1').hasAttribute('inert')).toBe(false);
    await sleep(300);
    expect(document.querySelectorAll('.sheet-layer')).toHaveLength(0);
  });
  it('Escape inside the sheet closes it; the screen behind unlocks when the last sheet goes', async () => {
    const api = sheetMod.openSheet({ title: 'T', build: () => {} });
    expect(document.getElementById('s1').hasAttribute('inert')).toBe(true);
    api.sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sheetMod.hasSheet()).toBe(false);
    expect(document.getElementById('s1').hasAttribute('inert')).toBe(false);
  });
  it('with two sheets up, the lower one is inert and Back closes the top one first', async () => {
    const a = sheetMod.openSheet({ title: 'A', build: () => {} });
    const b = sheetMod.openSheet({ title: 'B', build: () => {} });
    expect(a.layerEl.hasAttribute('inert')).toBe(true);
    expect(b.layerEl.hasAttribute('inert')).toBe(false);
    sheetMod.closeTop();
    expect(sheetMod.hasSheet()).toBe(true);
    expect(a.layerEl.hasAttribute('inert')).toBe(false);
    expect(document.getElementById('s1').hasAttribute('inert')).toBe(true);
    sheetMod.closeTop();
    expect(sheetMod.hasSheet()).toBe(false);
    expect(document.getElementById('s1').hasAttribute('inert')).toBe(false);
  });
  it('closing twice, or closing a sheet that failed to build, is harmless', () => {
    expect(() => sheetMod.openSheet({ title: 'X', build: () => { throw new Error('bad build'); } })).toThrow();
    expect(sheetMod.hasSheet()).toBe(false);
    const api = sheetMod.openSheet({ title: 'T', build: () => {} });
    api.close();
    expect(() => api.close()).not.toThrow();
  });
});
