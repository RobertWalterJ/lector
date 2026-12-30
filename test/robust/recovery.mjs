// SPDX-License-Identifier: GPL-3.0-or-later
// Recovery: damaged saved data and a killed app must not stop Lector starting or lose the reading place.
//   1. Damaged settings, journal and every IndexedDB store (history, document cache, file store, shelves, notes)
//      are written, the page is reloaded, and the app must start, show the good Library items and keep working.
//   2. The app is "killed" between a reading place moving and the Library write: the journal is replayed at the next start.
//   3. IndexedDB that refuses to open at all: the app still starts (settings, Library empty) and works once it recovers.
//   node test/robust/recovery.mjs
import { args, inspect, launch, newPage, serve } from './lib.mjs';

const A = args();
const { url, close } = await serve();
const browser = await launch();
const t0 = Date.now();
const failures = [];
const check = (cond, why) => { if (!cond) failures.push(why); };

const startedOk = async (page, label) => {
  await page.waitForFunction(() => window.__lector && document.querySelector('#app .screen'), null, { timeout: 15000 }).catch(() => failures.push(`${label}: the app did not start`));
  await page.waitForTimeout(500);
  const s = await page.evaluate(inspect).catch(() => ({ bad: ['page unusable'] }));
  if (s.bad.length) failures.push(`${label}: ${s.bad[0]}`);
  if (page.errors.length) { failures.push(`${label}: ${page.errors[0]}`); page.errors.length = 0; }
  return s;
};

// ---- 1. damaged storage ---------------------------------------------------------------------------
{
  const page = await newPage(browser, { url });
  await page.evaluate(async () => {
    const L = window.__lector;
    await L.history.save({ kind: 'text', title: 'Keep me', blocks: [{ id: 0, type: 'paragraph', text: 'Keep this. It is fine.' }], sentences: 2 });
    await L.setPrefs({ speed: 1.4 });
  });
  await page.waitForTimeout(300);
  await page.evaluate(async () => {
    const put = (dbName, stores, fn) => new Promise((resolve) => {
      const r = indexedDB.open(dbName);
      r.onsuccess = () => {
        const db = r.result;
        const names = stores.filter((s) => db.objectStoreNames.contains(s));
        if (!names.length) { db.close(); resolve(); return; }
        const t = db.transaction(names, 'readwrite');
        fn(t);
        t.oncomplete = t.onabort = () => { db.close(); resolve(); };
      };
      r.onerror = () => resolve();
    });
    await put('lector-history', ['items'], (t) => {
      const s = t.objectStore('items');
      s.put({ id: 'bad-1', blocks: 'nope', openedAt: 'x' });
      s.put({ id: 'bad-2' });
      s.put({ id: 'bad-3', title: 9, blocks: [null, 4, { text: 3 }], position: -5, sentences: 'many', pdf: 'str', cover: {} });
    });
    await put('lector-docs', ['docs'], (t) => { const s = t.objectStore('docs'); s.put({ key: 'bad-a', doc: 'not a doc', size: NaN, lastUsed: 'x' }); s.put({ key: 'bad-b', size: -1 }); });
    await put('lector-files', ['files', 'index'], (t) => { t.objectStore('files').put({ key: 'bad-f', bytes: 'garbage' }); if (t.objectStoreNames.contains('index')) t.objectStore('index').put({ key: 'bad-f', size: NaN, lastUsed: 'x' }); });
    await put('lector-shelves', ['collections', 'items'], (t) => { t.objectStore('collections').put({ id: 'bad-c', name: { x: 1 } }); t.objectStore('items').put({ itemKey: 'bad-i', collections: 'x', tags: 5, state: 3 }); });
    await put('lector-notes', ['notes'], (t) => { t.objectStore('notes').put({ id: 'bad-n', itemKey: 'x', sentence: 'q', text: 5 }); });
    localStorage.setItem('lector-prefs', '{"speed": 1.4, "size": ');
    localStorage.setItem('lector-position', '{"id":"x","i":"no"');
  });
  await page.reload();
  const s = await startedOk(page, 'damaged storage');
  const titles = await page.evaluate(async () => (await window.__lector.history.list()).map((i) => i.title));
  check(titles.includes('Keep me'), `the Library lost the good item among damaged ones (saw ${JSON.stringify(titles)})`);
  check(s.view === 'library', `the app did not start on the Library (${s.view})`);
  // It still works: open the good item, change a setting, open a text.
  await page.evaluate(async () => { const it = (await window.__lector.history.list()).find((i) => i.title === 'Keep me'); await window.__lector.openRecent(it.id); });
  await page.waitForTimeout(600);
  const s2 = await page.evaluate(inspect);
  check(s2.view === 'reader' && !s2.errorShown, 'the good item did not open after the damaged data');
  await page.evaluate(() => window.__lector.setPrefs({ speed: 1.2 }));
  await page.evaluate(() => window.__lector.open('A fresh text. It reads fine.'));
  await page.waitForTimeout(400);
  const s3 = await page.evaluate(inspect);
  check(s3.view === 'reader' && s3.bad.length === 0, 'opening a new text failed after the damaged data');
  // Starting once more must be just as clean (nothing damaged was left to trip the next start).
  await page.reload();
  await startedOk(page, 'second start after damaged storage');
  await page.ctx.close();
}

// ---- 2. killed between a place moving and the Library write ------------------------------------------
{
  const page = await newPage(browser, { url });
  const id = await page.evaluate(async () => window.__lector.history.save({ kind: 'text', title: 'Long one', blocks: [{ id: 0, type: 'paragraph', text: Array.from({ length: 60 }, (_, i) => `Sentence ${i}.`).join(' ') }], sentences: 60 }));
  await page.evaluate((x) => localStorage.setItem('lector-position', JSON.stringify({ id: x, i: 41, n: 60, t: Date.now() })), id);
  const before = await page.evaluate(async (x) => (await window.__lector.history.get(x)).position, id);
  await page.reload();
  await startedOk(page, 'journal replay');
  await page.waitForTimeout(500);
  const after = await page.evaluate(async (x) => (await window.__lector.history.get(x)).position, id);
  check(before === 0 && after === 41, `the reading place was not recovered after a kill (before ${before}, after ${after})`);
  check(await page.evaluate(() => localStorage.getItem('lector-position') === null), 'the journal was left behind after it was replayed');
  await page.ctx.close();
}

// ---- 3. IndexedDB that will not open ---------------------------------------------------------------
{
  const page = await newPage(browser, { url, init: () => {
    const real = indexedDB.open.bind(indexedDB);
    let failures = 4;
    indexedDB.open = (...a) => (failures-- > 0 ? (() => { throw new DOMException('simulated: storage unavailable', 'UnknownError'); })() : real(...a));
  } });
  await page.waitForTimeout(800);
  const s = await page.evaluate(inspect);
  check(s.view === 'library', 'the app did not reach the Library with storage unavailable');
  if (page.errors.some((e) => !/simulated/.test(e))) failures.push(`storage unavailable: ${page.errors.find((e) => !/simulated/.test(e))}`);
  page.errors.length = 0;
  // Storage comes back: the same page recovers without a reload.
  const ok = await page.evaluate(async () => {
    // The first few opens are still being refused; the Library must keep trying rather than remember the failure.
    for (let i = 0; i < 8; i++) {
      try { await window.__lector.history.save({ kind: 'text', title: 'After', blocks: [{ id: 0, type: 'paragraph', text: 'Back again.' }], sentences: 1 }); return (await window.__lector.history.list()).length; } catch { /* try again */ }
    }
    return 'never recovered';
  });
  check(ok === 1, `the Library did not recover once storage worked again (${ok})`);
  await page.ctx.close();
}

await browser.close();
await close();
const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (failures.length) { console.error(`recovery FAILED (${secs} s)\n  ${failures.join('\n  ')}`); process.exit(1); }
console.log(`recovery ok: 3 scenarios, ${secs} s`);
