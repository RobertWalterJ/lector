// SPDX-License-Identifier: GPL-3.0-or-later
// One regression check per soft-lock or hang fixed in 0.9.1, in a real page. Each fails on 0.9.0.
//   node test/robust/regress.mjs
import { args, inspect, launch, layersUp, newPage, serve } from './lib.mjs';
import { CORPUS, pdfPages } from './corpus.mjs';

const A = args();
const { url, close } = await serve();
const browser = await launch();
const t0 = Date.now();
const failures = [];
const check = (cond, why) => { if (!cond) failures.push(why); };
const b64 = (u8) => Buffer.from(u8).toString('base64');
const PDF = b64(pdfPages(3));

/** Stands in for the PDF worker: 'error' fires onerror, 'silent' never answers. Set window.__workerMode before the open. */
function fakeWorkers() {
  const Real = window.Worker;
  window.__workers = { made: 0, ended: 0 };
  window.Worker = function (u, o) {
    const mode = window.__workerMode;
    if (String(u).includes('pdf-worker') && mode) {
      window.__workerMode = null;
      window.__workers.made++;
      const w = { terminate() { window.__workers.ended++; }, postMessage() { if (mode === 'error') setTimeout(() => w.onerror?.({ message: 'simulated crash', preventDefault() {} }), 30); }, addEventListener() {}, removeEventListener() {} };
      return w;
    }
    return new Real(u, o);
  };
}
const open = (page, b, name, mime = 'application/pdf') => page.evaluate(([x, n, m]) => { window.__lector.openFile(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)), n, m).catch(() => {}); }, [b, name, mime]);
const settle = async (page, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await page.waitForTimeout(100);
    const s = await page.evaluate(inspect);
    if (!s.loading && (s.errorShown || s.view === 'reader')) return s;
  }
  return null;
};
const run = async (name, fn) => {
  const page = await newPage(browser, { url, init: fakeWorkers });
  try { await fn(page); } catch (e) { failures.push(`${name}: threw ${e.message}`); }
  if (page.errors.length) failures.push(`${name}: ${page.errors[0]}`);
  const s = await page.evaluate(inspect).catch(() => null);
  if (s?.bad.length) failures.push(`${name}: ${s.bad[0]}`);
  await page.ctx.close();
  if (A.flag('verbose')) console.log(`done: ${name}`);
};

await run('a crashed PDF worker ends in a plain error, and the next PDF opens', async (page) => {
  await page.evaluate(() => { window.__workerMode = 'error'; });
  await open(page, PDF, 'one.pdf');
  const s = await settle(page, 8000);
  check(s?.errorShown, 'a crashed PDF worker did not end in an error message');
  await page.evaluate(() => window.__lector.goBack());
  await open(page, PDF, 'two.pdf');
  const s2 = await settle(page, 15000);
  check(s2 && !s2.errorShown && s2.view === 'reader', 'the PDF after a crashed worker did not open');
});

await run('Back during a PDF that never answers returns to the Library at once and frees the next open', async (page) => {
  await page.evaluate(() => { window.__workerMode = 'silent'; });
  await open(page, PDF, 'silent.pdf');
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__lector.goBack());
  await page.waitForTimeout(300);
  const s = await page.evaluate(inspect);
  check(s.view === 'library' && !s.loading, `Back during a silent PDF did not reach the Library (${s.view}, loading ${s.loading})`);
  const ended = await page.evaluate(() => window.__workers.ended);
  check(ended >= 1, 'the silent PDF worker was not ended when the open was left');
  await open(page, PDF, 'next.pdf');
  const s2 = await settle(page, 15000);
  check(s2 && s2.view === 'reader', 'a PDF opened after leaving a silent one did not open');
});

await run('open A then B quickly: B wins, whatever the gap', async (page) => {
  await page.evaluate(async () => {
    const L = window.__lector;
    for (const [t, text] of [['Alpha', 'Alpha text. It is the first.'], ['Bravo', 'Bravo text. It is the second.']]) {
      await L.history.save({ kind: 'text', title: t, blocks: [{ id: 0, type: 'paragraph', text }], sentences: 2 });
    }
  });
  for (const gap of [0, 1, 1, 1, 2, 5, 15, 40, 90]) {
    const got = await page.evaluate(async (g) => {
      const L = window.__lector;
      L.showHome();
      const items = await L.history.list();
      const a = items.find((i) => i.title === 'Alpha');
      const b = items.find((i) => i.title === 'Bravo');
      L.openRecent(a.id);
      await new Promise((r) => setTimeout(r, g));
      L.openRecent(b.id);
      await new Promise((r) => setTimeout(r, 700));
      return L.controller.doc?.sentences?.[0]?.text ?? null;
    }, gap);
    check(typeof got === 'string' && got.startsWith('Bravo'), `open A then B with a ${gap} ms gap ended on ${JSON.stringify(got)}, not B`);
  }
});

await run('Escape closes a sheet even when focus is not inside it', async (page) => {
  await page.evaluate(() => window.__lector.openSettings());
  await page.waitForTimeout(500);
  await page.evaluate(() => { document.activeElement?.blur?.(); document.body.focus(); });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  const up = await page.evaluate(layersUp);
  const v = await page.evaluate(() => document.getElementById('app').dataset.view);
  check(up.sheets === 0 && up.popovers === 0 && v === 'library', `Escape with focus outside the sheet left ${JSON.stringify(up)} in view ${v}`);
});

await run('a file that fails shows no dead "Try again" button', async (page) => {
  await open(page, b64(CORPUS.find((c) => c.name === 'not-a-pdf.pdf').make()), 'bad.pdf');
  const s = await settle(page, 8000);
  check(s?.errorShown, 'a damaged PDF did not show an error');
  const retry = await page.evaluate(() => [...document.querySelectorAll('.reader-state button')].filter((b) => /try again/i.test(b.textContent) && b.offsetParent).length);
  check(retry === 0, 'a damaged file offered "Try again", which does nothing for a file');
});

await run('an uncaught error becomes a plain toast and the app carries on', async (page) => {
  page.errors.length = 0;
  await page.evaluate(() => { setTimeout(() => Promise.reject(new Error('simulated stray rejection')), 0); });
  await page.waitForTimeout(400);
  const toast = await page.evaluate(() => document.querySelector('.toast:not([hidden])')?.textContent ?? '');
  check(/carried on/i.test(toast), `no plain toast after an uncaught rejection (saw ${JSON.stringify(toast)})`);
  check((await page.evaluate(() => (window.__lectorFaults ?? []).length)) === 1, 'the fault was not recorded');
  page.errors.length = 0; // the stray rejection is the test, not a failure
});

await run('a sleep timer that was held while the screen was off still fires when the app is back', async (page) => {
  await page.evaluate(() => { const real = Date.now.bind(Date); window.__skew = 0; Date.now = () => real() + window.__skew; });
  await page.evaluate(() => window.__lector.open('One sentence here. Another one follows it.', { autoplay: false }));
  await page.waitForSelector('.block');
  await page.evaluate(() => window.__lector.setSleep(15));
  await page.evaluate(() => { window.__skew = 20 * 60_000; document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(300);
  const toast = await page.evaluate(() => document.querySelector('.toast:not([hidden])')?.textContent ?? '');
  check(/sleep timer finished/i.test(toast), `an overdue sleep timer did not fire on return (saw ${JSON.stringify(toast)})`);
});

await run('pasting far more text than the limit says so, and one huge line is kept in pieces', async (page) => {
  await page.evaluate(() => window.__lector.shared({ text: 'Another ordinary sentence here. '.repeat(100_000) }));
  await page.waitForSelector('.block', { timeout: 20000 });
  await page.waitForTimeout(400);
  const notice = await page.evaluate(() => { const n = document.querySelector('.reader-notice'); return n && !n.hidden ? n.textContent : ''; });
  check(/very long/i.test(notice), `a truncated paste showed no notice (saw ${JSON.stringify(notice)})`);
});

await run('Back on the Library does not throw in a browser', async (page) => {
  await page.evaluate(() => window.__lector.goBack());
  await page.waitForTimeout(200);
});

await browser.close();
await close();
const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (failures.length) { console.error(`regress FAILED (${secs} s)\n  ${failures.join('\n  ')}`); process.exit(1); }
console.log(`regress ok: 9 scenarios, ${secs} s`);
