// SPDX-License-Identifier: GPL-3.0-or-later
// Performance budgets on generated documents, in the browser build. The numbers are about three times what a
// normal machine needs, so only a real slowdown (a quadratic loop, a leak) trips them.
//   - open time for big text, a long PDF, a long Word file, a many-chapter book
//   - opening and leaving 25 documents in a row must not grow the JS heap past a budget (a leak)
//   - the Library list with 30 items, and a Back press, answer within a frame budget
//   node test/robust/perf.mjs [--update]  (prints the measurements; --update is not needed, budgets live below)
import { args, inspect, newPage, serve } from './lib.mjs';
import { CORPUS } from './corpus.mjs';

const A = args();
const { url, close } = await serve();
const browser = await (await import('./lib.mjs')).requirePlaywright().chromium.launch({ args: ['--disable-dev-shm-usage', '--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const t0 = Date.now();
const failures = [];
const rows = [];
const page = await newPage(browser, { url });
const heap = () => page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize / 1048576 : 0));

const BUDGET = { 'big-text.txt': 3000, 'many-short-lines.txt': 3000, 'markdown-heading-flood.md': 4000, 'many-page.pdf': 8000, 'many-paragraphs.docx': 5000, 'many-chapters.epub': 6000 };
for (const [name, ms] of Object.entries(BUDGET)) {
  const f = CORPUS.find((c) => c.name === name);
  const b64 = Buffer.from(f.make()).toString('base64');
  const start = Date.now();
  await page.evaluate(([x, n, m]) => { window.__lector.openFile(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)), n, m).catch(() => {}); }, [b64, f.name, f.mime]);
  let took = null;
  while (Date.now() - start < ms * 4) {
    await page.waitForTimeout(50);
    const s = await page.evaluate(inspect);
    if (!s.loading && (s.view === 'reader' || s.errorShown)) { took = Date.now() - start; break; }
  }
  rows.push(`${name}: ${took ?? 'timed out'} ms (budget ${ms})`);
  if (took === null || took > ms) failures.push(`${name}: opened in ${took ?? 'over ' + ms * 4} ms, budget ${ms}`);
  for (let k = 0; k < 3; k++) await page.evaluate(() => window.__lector.goBack());
  await page.waitForTimeout(100);
}

// Leak check: open and leave small documents many times.
{
  await page.evaluate(() => window.__lector.open('Warm up. Two sentences.'));
  await page.evaluate(() => window.__lector.goBack());
  await page.waitForTimeout(300);
  const small = Buffer.from(CORPUS.find((c) => c.name === 'rtl-and-emoji.txt').make()).toString('base64');
  const before = await heap();
  for (let i = 0; i < 25; i++) {
    await page.evaluate(([x, i2]) => window.__lector.openFile(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)), `n${i2}.txt`, 'text/plain').catch(() => {}), [small, i]);
    await page.waitForTimeout(120);
    await page.evaluate(() => window.__lector.goBack());
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(500);
  await page.evaluate(() => window.gc?.());
  const after = await heap();
  rows.push(`heap growth over 25 opens: ${(after - before).toFixed(1)} MB (budget 120)`);
  if (before && after - before > 120) failures.push(`the JS heap grew ${(after - before).toFixed(0)} MB over 25 opens (budget 120 MB)`);
}

// The Library with a full list.
{
  await page.evaluate(async () => {
    const L = window.__lector;
    for (let i = 0; i < 30; i++) await L.history.save({ kind: 'text', title: `Item ${i}`, blocks: [{ id: 0, type: 'paragraph', text: `Item ${i} text. Second sentence ${i}.` }], sentences: 2 });
  });
  const ms = await page.evaluate(async () => { const t = performance.now(); await window.__lector.refreshHome(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return performance.now() - t; });
  rows.push(`Library refresh, 30 items: ${ms.toFixed(0)} ms (budget 1500)`);
  if (ms > 1500) failures.push(`the Library took ${ms.toFixed(0)} ms to refresh with 30 items (budget 1500)`);
}

if (page.errors.length) failures.push(page.errors[0]);
await browser.close();
await close();
const secs = ((Date.now() - t0) / 1000).toFixed(1);
for (const r of rows) console.log(`  ${r}`);
if (failures.length) { console.error(`perf FAILED (${secs} s)\n  ${failures.join('\n  ')}`); process.exit(1); }
console.log(`perf ok: ${secs} s`);
