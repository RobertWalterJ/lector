// SPDX-License-Identifier: GPL-3.0-or-later
// Shared pieces of the browser guards (monkey, torture, recovery, perf, regress): a static server for
// the browser build (mobile/www), a Chromium launcher, and a page that stands in for the phone's
// voices and records every uncaught error. Needs Playwright with a Chromium (PLAYWRIGHT_BROWSERS_PATH).
//   npm --prefix mobile run build   first, so mobile/www is current.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WWW = join(ROOT, 'mobile', 'www');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.otf': 'font/otf', '.bcmap': 'application/octet-stream' };

export function requirePlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    console.error('These guards need Playwright with Chromium (npm i -g playwright, or set NODE_PATH). Nothing was run.');
    process.exit(2);
  }
}

/** Serves mobile/www on a free port. Returns {url, close}. */
export function serve() {
  if (!existsSync(join(WWW, 'index.html'))) {
    console.error('mobile/www is missing. Run: npm --prefix mobile run build');
    process.exit(2);
  }
  const server = createServer((req, res) => {
    try {
      const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
      let file = join(WWW, path === '/' ? 'index.html' : path);
      if (!file.startsWith(WWW) || !existsSync(file) || statSync(file).isDirectory()) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(readFileSync(file));
    } catch {
      res.writeHead(500).end('error');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((r) => server.close(r)) })));
}

export async function launch() {
  const { chromium } = requirePlaywright();
  return chromium.launch({ args: ['--disable-dev-shm-usage'] });
}

/** Stands in for the phone's speech engine so reading "plays" in a browser with no voices. Runs before the page's scripts. */
function fakeSpeech() {
  window.__spoken = 0;
  const fake = {
    speaking: false,
    paused: false,
    getVoices: () => [{ voiceURI: 'v1', name: 'Test voice', lang: 'en-CA', localService: true, default: true }],
    speak(u) {
      window.__spoken++;
      this.speaking = true;
      this._u = u;
      setTimeout(() => u.onstart && u.onstart({}), 5);
      this._t = setTimeout(() => { this.speaking = false; u.onend && u.onend({}); }, 60);
    },
    cancel() { clearTimeout(this._t); this.speaking = false; const u = this._u; this._u = null; if (u) u.onerror && u.onerror({ error: 'canceled' }); },
    pause() {}, resume() {},
    addEventListener() {}, removeEventListener() {}, onvoiceschanged: null,
  };
  Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true });
  window.SpeechSynthesisUtterance = function (t) { this.text = t; };
}

/**
 * A fresh page in a fresh browser context (empty storage), 400 px wide like the phone, with its errors recorded
 * in page.errors. `init` runs in the page before any script (a function, with one JSON argument `initArg`).
 */
export async function newPage(browser, { url, width = 400, height = 800, init, initArg } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, acceptDownloads: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(`pageerror ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // A missing favicon or a blocked font is not the app misbehaving.
    if (/favicon|Failed to load resource: the server responded with a status of 404/i.test(t)) return;
    page.errors.push(`console ${t}`);
  });
  page.on('crash', () => page.errors.push('page crashed'));
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.addInitScript(fakeSpeech);
  if (init) await page.addInitScript(init, initArg);
  await page.goto(url);
  await page.waitForFunction(() => window.__lector && document.querySelector('#app .screen'), null, { timeout: 20000 });
  page.ctx = ctx;
  return page;
}

/** What is wrong with the page right now, as a list of plain sentences (empty when all is well). Runs in the page. */
export function inspect() {
  const bad = [];
  const q = (s) => document.querySelectorAll(s);
  const L = window.__lector;
  const layers = [...q('#sheet-root .sheet-layer')];
  const pops = q('#sheet-root .popover-layer').length;
  const screens = [...q('#app > .screen')];
  const screenInert = screens.filter((s) => s.hasAttribute('inert')).length;
  // A sheet layer that never became open is a ghost: its scrim would eat taps.
  for (const l of layers) {
    const born = Number(l.dataset.seenAt || 0);
    if (!born) l.dataset.seenAt = String(Date.now());
    else if (!l.classList.contains('open') && Date.now() - born > 1500) bad.push('a sheet layer is mounted but never opened (ghost overlay)');
    else if (l.classList.contains('open') === false) { /* closing */ }
  }
  if (!layers.length && screenInert) bad.push('the screens are inert (locked) with no sheet open');
  if (layers.length && !screenInert && layers.some((l) => l.classList.contains('open'))) bad.push('a sheet is open but the screen behind it is not locked');
  if (q('.toast:not([hidden])').length > 1) bad.push('more than one toast showing');
  // The element on top at a few points must not be an invisible blocker.
  const W = innerWidth;
  const H = innerHeight;
  const open = layers.some((l) => l.classList.contains('open')) || pops > 0;
  const panelOpen = Boolean(document.querySelector('.transport.is-open'));
  const handoff = Boolean(document.querySelector('.handoff:not([hidden])'));
  if (!open && !panelOpen && !handoff) {
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.25, 0.7], [0.75, 0.7], [0.5, 0.2]]) {
      const el = document.elementFromPoint(W * fx, H * fy);
      if (!el) { bad.push('nothing is at a point on the screen'); continue; }
      if (el.closest('.sheet-layer, .scrim, .popover-layer, .popover-scrim, .reader-dim.is-live')) bad.push(`an overlay sits over the page with nothing open (${el.className})`);
    }
  }
  if (document.activeElement === null) bad.push('no active element');
  // A text node that is just "null", "undefined" or "NaN" is a code slip printed to the screen (append(cond ? x : null)).
  {
    const roots = [document.getElementById('app'), document.getElementById('sheet-root')].filter(Boolean);
    for (const root of roots) {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const t = n.textContent.trim();
        if (/^(null|undefined|NaN|\[object Object\])$/.test(t) || /(null|undefined)(null|undefined)/.test(t)) bad.push(`the screen shows the text "${t}"`);
      }
    }
  }
  // The reading position must be in range.
  try {
    const c = L.controller;
    if (c.doc) {
      const n = c.doc.sentences.length;
      if (!Number.isInteger(c.index) || c.index < 0 || c.index >= n) bad.push(`reading position ${c.index} is outside 0 to ${n - 1}`);
    }
  } catch (e) { bad.push(`the controller threw: ${e.message}`); }
  const loading = Boolean(document.querySelector('.reader-state:not([hidden]) .spinner'));
  const view = document.getElementById('app').dataset.view;
  return { bad, loading, view, sheets: layers.length, popovers: pops, panelOpen, focus: document.activeElement ? `${document.activeElement.tagName}.${String(document.activeElement.className).slice(0, 24)}` : null, errorShown: Boolean(document.querySelector('.reader-state[role=alert]:not([hidden])')) };
}

/** Escape (and Android Back) must close the top layer every time. Returns the layers still up after `presses`. */
export const layersUp = () => ({
  sheets: document.querySelectorAll('#sheet-root .sheet-layer').length,
  popovers: document.querySelectorAll('#sheet-root .popover-layer').length,
  panel: Boolean(document.querySelector('.transport.is-open')),
});

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Mulberry32, so a seed replays exactly. */
export function rng(seed) {
  let a = seed >>> 0 || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function args(argv = process.argv.slice(2)) {
  const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
  return { opt, flag: (name) => argv.includes(`--${name}`), rest: argv.filter((a) => !a.startsWith('--')) };
}
