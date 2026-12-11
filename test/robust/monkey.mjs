// SPDX-License-Identifier: GPL-3.0-or-later
// Monkey test: seeded random taps, keys, Back presses, swipes, opens and play/pause/speed spam on the
// browser build, checking after every step that the app never soft-locks:
//   - no uncaught error or console error
//   - no overlay left over the page (a ghost sheet, a scrim with nothing open), no screen left inert
//   - Esc and Android Back close the top layer every time: three presses clear every layer
//   - nothing is stuck "Opening..." for more than 15 s, and the page still answers
//   - the reading position stays in range
// On failure it prints the seed and the last 30 actions. Replay one seed:
//   node test/robust/monkey.mjs --seed 3 --steps 600
// Options: --seeds N (default 3, seeds 1..N), --seed S, --steps N (default 300), --parallel N (default 3), --seconds S (stop a seed after S seconds, default 60), --verbose
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, args, inspect, launch, layersUp, newPage, rng, serve } from './lib.mjs';
import { makePdf } from '../fixtures/make-pdf.js';

const A = args();
const STEPS = Number(A.opt('steps', 300));
const SECONDS = Number(A.opt('seconds', 60));
const SEEDS = A.opt('seed') ? [Number(A.opt('seed'))] : Array.from({ length: Number(A.opt('seeds', 3)) }, (_, i) => i + 1);
const PARALLEL = Number(A.opt('parallel', 3));
const W = 400;
const H = 800;

const TEXTS = [
  'The harbour froze late this year. Ice crews waited on the quay. Then it all came at once. Nobody on the shore was ready for it.',
  `${'A sentence that goes on for a while so there is something to read. '.repeat(40)}The end.`,
  'One short line.',
  ['# Heading one', 'First paragraph of the first section. It has two sentences.', '## Heading two', 'Second paragraph. It also has two.', '# Heading three', 'Last paragraph here.'].join('\n\n'),
];
const pdfBytes = (n) => Buffer.from(makePdf(
  Array.from({ length: n }, (_, p) => [
    { x: 72, y: 720, size: 20, bold: true, text: `Page ${p + 1} heading` },
    { x: 72, y: 690, size: 11, text: 'This is the first line of a paragraph that is long enough to read aloud.' },
    { x: 72, y: 676, size: 11, text: 'It carries on here, with a second sentence to read. And a third one follows.' },
  ]),
  { title: `Generated ${n} pages` },
)).toString('base64');
const FILES = [
  { name: 'two-pages.pdf', mime: 'application/pdf', b64: pdfBytes(2) },
  { name: 'ten-pages.pdf', mime: 'application/pdf', b64: pdfBytes(10) },
  { name: 'notes.txt', mime: 'text/plain', b64: Buffer.from('A plain text file. It has a few sentences. Enough to read.').toString('base64') },
  { name: 'broken.pdf', mime: 'application/pdf', b64: Buffer.from('%PDF-1.4 this is not really a pdf at all').toString('base64') },
  { name: 'empty.txt', mime: 'text/plain', b64: '' },
];

const KEYS = ['Escape', 'Escape', 'Escape', 'Space', 'Enter', 'Tab', 'Shift+Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageDown', 'PageUp', 'Home', 'End', 'Backspace', 'p', 'n', 'j', 'k', '0', '1', '+', '-'];

function plan(rand) {
  const x = () => Math.round(rand() * (W - 1));
  const y = () => Math.round(rand() * (H - 1));
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const r = rand();
  if (r < 0.30) return { t: 'tap', x: x(), y: y() };
  if (r < 0.50) return { t: 'button', i: Math.floor(rand() * 40) };
  if (r < 0.60) return { t: 'key', v: pick(KEYS) };
  if (r < 0.68) return { t: 'back' };
  if (r < 0.75) return { t: 'swipe', x: x(), y: y(), x2: x(), y2: y() };
  if (r < 0.79) return { t: 'text', i: Math.floor(rand() * TEXTS.length), play: rand() < 0.5 };
  if (r < 0.83) return { t: 'file', i: Math.floor(rand() * FILES.length) };
  if (r < 0.86) return { t: 'twice', i: Math.floor(rand() * FILES.length), j: Math.floor(rand() * FILES.length), gap: Math.floor(rand() * 60) };
  if (r < 0.90) return { t: 'recent', i: Math.floor(rand() * 6), j: Math.floor(rand() * 6) };
  if (r < 0.94) return { t: 'playspam', n: 2 + Math.floor(rand() * 8) };
  if (r < 0.97) return { t: 'speed', n: 2 + Math.floor(rand() * 8), v: [0.8, 1, 1.4, 2, 2.6][Math.floor(rand() * 5)] };
  if (r < 0.985) return { t: 'longpress', x: x(), y: y() };
  return { t: 'home' };
}
const show = (a) => `${a.t} ${JSON.stringify({ ...a, t: undefined, n: undefined })}`;

async function runSeed(browser, url, seed) {
  const rand = rng(seed);
  const page = await newPage(browser, { url, width: W, height: H, initArg: FILES, init: (files) => {
    window.__files = files.map((f) => ({ name: f.name, mime: f.mime, bytes: Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)) }));
  } });
  const log = [];
  let n = 0;
  const fail = async (why, extra) => {
    const tail = log.slice(-30).map((a) => `  #${a.n} ${show(a)}`).join('\n');
    await page.ctx.close().catch(() => {});
    return { seed, why, tail, extra, step: n };
  };
  // Some library items to tap on.
  await page.evaluate(async (texts) => {
    const L = window.__lector;
    for (let i = 0; i < 5; i++) {
      const blocks = texts[i % texts.length].split(/\n\n/).map((t, k) => ({ id: k, type: 'paragraph', text: t.replace(/^#+ /, '') }));
      await L.history.save({ kind: 'text', title: `Seed item ${i}`, source: '', blocks, sentences: 6, position: i }, Date.now() - i * 1000);
    }
    await L.refreshHome();
  }, TEXTS);
  await page.waitForTimeout(300);
  const t0 = Date.now();
  const exec = async (a) => {
    switch (a.t) {
      case 'tap': await page.touchscreen.tap(a.x, a.y); break;
      case 'longpress': await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.waitForTimeout(600); await page.mouse.up(); break;
      case 'button': {
        const ok = await page.evaluate((i) => {
          const vis = [...document.querySelectorAll('button, [role=button], a, input[type=range], input[type=checkbox], [role=switch], [role=menuitem], [role=menuitemradio]')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.disabled && !e.closest('[inert]') && getComputedStyle(e).visibility !== 'hidden'; });
          const el = vis[i % Math.max(1, vis.length)];
          if (!el) return false;
          if (el.matches('input[type=range]')) { el.value = String(Number(el.min || 0) + Math.random() * (Number(el.max || 1) - Number(el.min || 0))); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; }
          if (el.id === 'doc-input') return false;
          el.click();
          return true;
        }, a.i);
        void ok;
        break;
      }
      case 'key': await page.keyboard.press(a.v); break;
      case 'back': await page.evaluate(() => window.__lector.goBack()); break;
      case 'swipe': await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move((a.x + a.x2) / 2, (a.y + a.y2) / 2, { steps: 3 }); await page.mouse.move(a.x2, a.y2, { steps: 3 }); await page.mouse.up(); break;
      case 'text': await page.evaluate(([i, texts, play]) => window.__lector.open(texts[i], { autoplay: play }), [a.i, TEXTS, a.play]); break;
      case 'file': await page.evaluate((i) => { const f = window.__files[i]; window.__lector.openFile(f.bytes.slice(), f.name, f.mime).catch(() => {}); }, a.i); break;
      case 'twice':
        await page.evaluate(async ([i, j, gap]) => {
          const L = window.__lector;
          const f = window.__files[i];
          const g = window.__files[j];
          L.openFile(f.bytes.slice(), f.name, f.mime).catch(() => {});
          await new Promise((r) => setTimeout(r, gap));
          L.openFile(g.bytes.slice(), g.name, g.mime).catch(() => {});
        }, [a.i, a.j, a.gap]);
        break;
      case 'recent':
        await page.evaluate(async ([i, j]) => {
          const L = window.__lector;
          const items = await L.history.list();
          const f = items[i % Math.max(1, items.length)];
          const g = items[j % Math.max(1, items.length)];
          if (f) L.openRecent(f.id);
          if (g) L.openRecent(g.id);
        }, [a.i, a.j]);
        break;
      case 'playspam': await page.evaluate(async (k) => { for (let i = 0; i < k; i++) { window.__lector.controller.togglePlayPause(); await new Promise((r) => setTimeout(r, 15)); } }, a.n); break;
      case 'speed': await page.evaluate(async ([k, v]) => { for (let i = 0; i < k; i++) { window.__lector.setPrefs({ speed: v + i * 0.05 }); window.__lector.controller.setSpeed(v + i * 0.05); await new Promise((r) => setTimeout(r, 10)); } }, [a.n, a.v]); break;
      case 'home': await page.evaluate(() => window.__lector.showHome()); break;
      default: break;
    }
  };
  // Three presses of Escape (or Back) clear every layer.
  const escCheck = async () => {
    for (let k = 1; k <= 3; k++) {
      log.push({ t: 'key', v: 'Escape', n: ++n, auto: true });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(260);
      const s = await page.evaluate(layersUp);
      if (!s.sheets && !s.popovers && !s.panel) return null;
    }
    await page.waitForTimeout(400);
    const s = await page.evaluate(layersUp);
    return s.sheets || s.popovers || s.panel ? `three Escape presses did not close every layer: ${JSON.stringify(s)}` : null;
  };
  let loadingSince = 0;
  try {
    for (n = 1; n <= STEPS && Date.now() - t0 < SECONDS * 1000; n++) {
      const a = plan(rand);
      a.n = n;
      log.push(a);
      try { await exec(a); } catch (e) { return await fail(`action threw: ${e.message}`); }
      await page.waitForTimeout(a.t === 'file' || a.t === 'twice' ? 200 : 40);
      if (page.errors.length) return await fail(`error: ${page.errors[0]}`, page.errors.slice(0, 4).join('\n'));
      const faults = await page.evaluate(() => (window.__lectorFaults ?? []).map((f) => f.text.slice(0, 300)));
      if (faults.length) return await fail(`the safety net caught: ${faults[0]}`, faults.slice(0, 4).join('\n'));
      let res;
      try { res = await page.evaluate(inspect); } catch (e) { return await fail(`page did not answer: ${e.message}`); }
      if (res.bad.length) {
        await page.waitForTimeout(700);
        try { res = await page.evaluate(inspect); } catch (e) { return await fail(`page did not answer: ${e.message}`); }
        if (res.bad.length) return await fail(res.bad[0], `${res.bad.join('\n')}\nstate ${JSON.stringify(res)}`);
      }
      if (res.loading) { if (!loadingSince) loadingSince = Date.now(); else if (Date.now() - loadingSince > 15000) return await fail('"Opening..." has been showing for more than 15 s'); } else loadingSince = 0;
      if (n % 30 === 0) {
        const why = await escCheck();
        if (why) return await fail(why);
        const again = await page.evaluate(inspect);
        if (again.bad.length) return await fail(`after Escape: ${again.bad[0]}`, again.bad.join('\n'));
        // Back, pressed enough times from anywhere, reaches the library and clears every layer.
        for (let k = 0; k < 6; k++) { log.push({ t: 'back', n: ++n, auto: true }); await page.evaluate(() => window.__lector.goBack()); await page.waitForTimeout(250); }
        const end = await page.evaluate(() => ({ view: document.getElementById('app').dataset.view, ...(() => ({ sheets: document.querySelectorAll('#sheet-root .sheet-layer').length, pop: document.querySelectorAll('#sheet-root .popover-layer').length }))() }));
        if (end.view !== 'library' || end.sheets || end.pop) return await fail(`six Back presses did not reach the library with nothing open: ${JSON.stringify(end)}`);
      }
      if (A.flag('verbose') && n % 100 === 0) console.log(`seed ${seed}: ${n} steps, ${((Date.now() - t0) / 1000) | 0}s`);
    }
  } catch (e) {
    return await fail(`runner error: ${(e && e.stack) || e}`);
  }
  await page.ctx.close();
  return { seed, ok: true, steps: n - 1 };
}

const server = await serve();
const browser = await launch();
const queue = SEEDS.slice();
const failures = [];
let done = 0;
let totalSteps = 0;
const t0 = Date.now();
await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
  while (queue.length) {
    const seed = queue.shift();
    const f = await runSeed(browser, server.url, seed);
    if (f.ok) { done++; totalSteps += f.steps; console.log(`seed ${seed}: ok (${f.steps} steps)`); } else { failures.push(f); console.log(`seed ${seed}: FAIL at step ${f.step}: ${f.why}`); }
  }
}));
await browser.close();
await server.close();
for (const f of failures) {
  console.log(`\n--- seed ${f.seed} failed at step ${f.step}: ${f.why}`);
  if (f.extra) console.log(f.extra);
  console.log(`last 30 actions:\n${f.tail}`);
  console.log(`replay: node test/robust/monkey.mjs --seed ${f.seed} --steps ${f.step}`);
}
console.log(`\nmonkey: ${SEEDS.length - failures.length}/${SEEDS.length} seeds passed (${totalSteps} steps) in ${Math.round((Date.now() - t0) / 1000)} s`);
process.exit(failures.length ? 1 : 0);
void ROOT; void join; void readFileSync;
