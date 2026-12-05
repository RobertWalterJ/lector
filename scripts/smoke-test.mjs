// SPDX-License-Identifier: GPL-3.0-or-later
// Start-up smoke test of the SHIPPED pages. Loads dist/sidepanel, dist/welcome and dist/options in
// jsdom, runs their real bundles against a small stand-in for the chrome.* APIs, and walks the main
// paths. It exists because unit tests import source files and cannot see a bundle that fails to start
// (for example a deleted line that leaves a name undefined). Run: npm run smoke  (after npm run build)
//   node scripts/smoke-test.mjs [distDir]
import jsdom from 'jsdom';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { webcrypto } from 'node:crypto';

const { JSDOM, VirtualConsole, requestInterceptor } = jsdom;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(process.argv[2] ?? join(root, 'dist'));
// An ordinary address stands in for the extension's own (jsdom cannot fetch chrome-extension: addresses).
const ORIGIN = 'http://extension.test';
process.on('unhandledRejection', (e) => { console.log(`FAIL the test process had an unhandled rejection: ${e?.stack ?? e?.message ?? e}`); process.exit(1); });
const failures = [];
const note = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};
/** Objects made in Node have another Object.prototype than the page's; the page's checks would reject them. Rebuild them inside the page. */
const inRealm = (window, value) => (value === undefined ? undefined : window.JSON.parse(JSON.stringify(value)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch { /* keep waiting */ }
    await sleep(25);
  }
  note(false, `timed out waiting for: ${what}`);
  return null;
}

const messages = JSON.parse(readFileSync(join(dist, '_locales/en/messages.json'), 'utf8'));
const getMessage = (key, subs = []) => {
  const m = messages[key];
  if (!m) return '';
  return m.message.replace(/\$([A-Za-z0-9_]+)\$/g, (_, name) => {
    const n = Number((m.placeholders?.[name.toLowerCase()]?.content ?? '').slice(1));
    return String([].concat(subs)[n - 1] ?? '');
  });
};
const label = (key, ...subs) => getMessage(key, subs);

// The sample document the stand-in extractor returns.
const BLOCKS = [
  { id: 0, type: 'heading', level: 1, text: 'Staff Report: 124 Main Street' },
  { id: 1, type: 'paragraph', text: 'The applicant proposes a nine storey building. The proposal requires an amendment to the Official Plan.' },
  { id: 2, type: 'heading', level: 2, text: 'Recommendations' },
  { id: 3, type: 'paragraph', text: 'Staff recommend that Council approve the application. The Tribunal may hear any appeal.' },
];

/** Serves the page's scripts and styles from dist, under the address an extension would give them. Anything else fails. */
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' };
const distFiles = requestInterceptor((request) => {
  if (!request.url.startsWith(`${ORIGIN}/`)) return new Response('network-blocked in the smoke test', { status: 403 });
  const file = join(dist, decodeURIComponent(new URL(request.url).pathname.slice(1)));
  if (!existsSync(file)) return new Response('missing packaged file', { status: 404 });
  return new Response(readFileSync(file), { headers: { 'Content-Type': TYPES[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream' } });
});

/** Loads one built page with the stand-ins installed. Everything that goes wrong is collected in `errors`. */
async function loadPage(relPath, { prefs = {} } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => errors.push(`uncaught: ${e.detail?.message ?? e.message}`));
  virtualConsole.on('error', (...a) => errors.push(`console.error: ${a.join(' ')}`));
  const listeners = [];
  const changed = [];
  const sent = [];
  const dom = new JSDOM(readFileSync(join(dist, relPath), 'utf8'), {
    url: `${ORIGIN}/${relPath}`,
    runScripts: 'dangerously', resources: { interceptors: [distFiles] }, pretendToBeVisual: true, virtualConsole,
    beforeParse(window) {
      window.addEventListener('error', (e) => errors.push(`error event: ${e.message}`));
      window.addEventListener('unhandledrejection', (e) => errors.push(`unhandled rejection: ${e.reason?.message ?? e.reason}`));
      installStandIns(window, { listeners, changed, sent, prefs });
    },
  });
  await new Promise((r) => (dom.window.document.readyState === 'complete' ? r() : dom.window.addEventListener('load', r)));
  const window = dom.window;
  return {
    window, document: window.document, errors, sent,
    $: (sel) => window.document.querySelector(sel),
    $$: (sel) => [...window.document.querySelectorAll(sel)],
    click: (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })),
    key: (el, key) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    /** Delivers a message to the page as if the service worker had sent it. */
    fromWorker: (msg) => listeners.forEach((fn) => fn(inRealm(window, msg), inRealm(window, { id: 'smoke', url: `${ORIGIN}/background.js` }))),
    close: () => window.close(),
  };
}

/** The few browser features jsdom lacks, and the chrome.* calls the pages make. Each is the smallest honest fake. */
function installStandIns(window, { listeners, changed, sent, prefs }) {
  const store = new Map();
  if (Object.keys(prefs).length) store.set('sync:prefs', prefs);
  const area = (name) => ({
    async get(keys) {
      const all = Object.fromEntries([...store].filter(([k]) => k.startsWith(`${name}:`)).map(([k, v]) => [k.slice(name.length + 1), JSON.parse(JSON.stringify(v))]));
      if (keys == null) return inRealm(window, all);
      const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      return inRealm(window, Object.fromEntries(list.filter((k) => k in all).map((k) => [k, all[k]])));
    },
    async set(obj) {
      const diff = {};
      for (const [k, v] of Object.entries(obj)) { diff[k] = { oldValue: store.get(`${name}:${k}`), newValue: v }; store.set(`${name}:${k}`, JSON.parse(JSON.stringify(v))); }
      changed.forEach((fn) => fn(diff, name));
    },
    async remove(keys) { for (const k of [].concat(keys)) store.delete(`${name}:${k}`); },
    async clear() { for (const k of [...store.keys()]) if (k.startsWith(`${name}:`)) store.delete(k); },
  });
  window.chrome = {
    runtime: {
      id: 'smoke',
      getURL: (p) => `${ORIGIN}/${p}`,
      getManifest: () => JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8')),
      openOptionsPage() {},
      onMessage: { addListener: (fn) => listeners.push(fn) },
      async sendMessage(msg) {
        sent.push(msg);
        if (msg.type === 'panel-ready') return inRealm(window, { pending: null });
        if (msg.type === 'extract') return inRealm(window, { ok: true, blocks: BLOCKS, title: 'Staff Report: 124 Main Street', source: 'toronto.ca', selectionOnly: false });
        return undefined;
      },
    },
    i18n: { getMessage },
    storage: {
      sync: area('sync'), local: area('local'), session: area('session'),
      onChanged: { addListener: (fn) => changed.push(fn), removeListener() {} },
    },
    tabs: {
      get: async () => ({ id: 1, title: 'Staff Report: 124 Main Street', url: 'https://www.toronto.ca/report' }),
      query: async () => [{ id: 1 }],
      create() {},
    },
    commands: { getAll: async () => [{ name: 'read-page', description: 'Read this page', shortcut: 'Alt+Shift+R' }] },
    action: { setBadgeText: async () => {} },
  };

  // A fake local voice that "speaks" word by word, so playback can reach 'playing' without sound.
  const voice = { voiceURI: 'fake-voice', name: 'Fake Voice', lang: 'en-US', localService: true, default: true };
  let timer = null;
  let current = null;
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; this.rate = 1; this.voice = null; this.lang = ''; } };
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      getVoices: () => [voice],
      addEventListener() {}, removeEventListener() {},
      speak(u) {
        current = u;
        const words = [...u.text.matchAll(/\S+/g)];
        let i = 0;
        const step = () => {
          if (i === 0) u.onstart?.({});
          if (i < words.length) { u.onboundary?.({ name: 'word', charIndex: words[i].index, charLength: words[i][0].length }); i++; timer = setTimeout(step, 40); }
          else { current = null; u.onend?.({}); }
        };
        timer = setTimeout(step, 20);
      },
      cancel() { clearTimeout(timer); if (current) { const u = current; current = null; u.onerror?.({ error: 'canceled' }); } },
      pause() {}, resume() {},
    },
  });

  // Other things jsdom does not have. Nothing here is called on the paths walked below unless noted.
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  window.Element.prototype.scrollIntoView = function scrollIntoView() {};
  window.HTMLElement.prototype.scrollTo = function scrollTo() {};
  window.scrollTo = () => {};
  // jsdom does no layout: ranges have no size.
  const zero = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  window.Range.prototype.getBoundingClientRect = () => zero;
  window.Range.prototype.getClientRects = () => [];
  window.AudioContext = class { constructor() { this.state = 'running'; } resume() { return Promise.resolve(); } suspend() { return Promise.resolve(); } close() { return Promise.resolve(); } };
  window.Worker = class { constructor() { throw new Error('the smoke test must not start the speech worker'); } };
  Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
  Object.defineProperty(window.navigator, 'storage', { configurable: true, value: { estimate: async () => ({ quota: 1e10, usage: 0 }), persist: async () => true } });
  const caches = new Map();
  window.caches = {
    async open(name) {
      if (!caches.has(name)) caches.set(name, new Map());
      const m = caches.get(name);
      return { async match(k) { return m.get(typeof k === 'string' ? k : k.url); }, async put(k, r) { m.set(typeof k === 'string' ? k : k.url, r); }, async delete(k) { return m.delete(typeof k === 'string' ? k : k.url); } };
    },
    async keys() { return [...caches.keys()]; },
    async delete(name) { return caches.delete(name); },
  };
  // Packaged files are read from dist, the way the extension reads them.
  window.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith(`${ORIGIN}/`)) throw new TypeError(`network-blocked in the smoke test: ${url}`);
    const file = join(dist, url.slice(ORIGIN.length + 1));
    if (!existsSync(file)) return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    const text = readFileSync(file, 'utf8');
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
  };
}

/** Objects made in Node have another Object.prototype than the page's; the page's checks would reject them. Rebuild them inside the page. */
const cleanRun = (page, where) => note(page.errors.length === 0, `${where}: no errors${page.errors.length ? ` (${page.errors.slice(0, 3).join(' | ')})` : ''}`);
const visible = (el) => Boolean(el) && !el.hidden && el.getAttribute('aria-hidden') !== 'true';

// ---- Side panel ----------------------------------------------------------------------------------
async function sidePanel() {
  const p = await loadPage('sidepanel/sidepanel.html', { prefs: { autoStart: false } });
  await until(() => p.$('#tip').textContent !== '', 'side panel finished starting');
  note(visible(p.$('#empty')) && p.$('#reader').hidden, 'side panel: shows its empty state');
  note(p.$('#empty-title').textContent === label('emptyTitle') && label('emptyTitle') !== '', 'side panel: empty title is the translated text');
  note(p.$('#play').dataset.state === 'idle', 'side panel: play button starts idle');
  note(p.sent.some((m) => m.type === 'panel-ready'), 'side panel: tells the service worker it is ready');

  p.fromWorker({ type: 'read-request', id: 1, mode: 'page', tabId: 1 });
  await until(() => !p.$('#reading .placeholders') && p.$('#reading').textContent.includes('Recommendations'), 'the reader to show blocks');
  note(visible(p.$('#reader')) && p.$('#empty').hidden, 'side panel: shows the reader after a read request');
  note(p.$('#doc-title').textContent.includes('Staff Report'), 'side panel: header shows the page title');
  note(p.$('#doc-source').textContent === 'toronto.ca', 'side panel: header shows the source');
  note(p.$$('#reading .block').length === BLOCKS.length, 'side panel: reader shows every block, none dropped');
  note(/\d/.test(p.$('#progress').getAttribute('aria-valuetext') ?? ''), 'side panel: progress text is filled in');
  note(['idle', 'ready'].includes(p.$('#play').dataset.state), 'side panel: play button waits to be pressed');

  p.click(p.$('#play'));
  await until(() => p.$('#play').dataset.state === 'playing', 'playing after pressing play');
  note(p.$('#play').dataset.state === 'playing', 'side panel: pressing play reaches playing');
  p.click(p.$('#play'));
  await until(() => p.$('#play').dataset.state !== 'playing', 'pause');
  note(['paused', 'idle', 'ready'].includes(p.$('#play').dataset.state), 'side panel: pressing play again stops it');

  // The options sheet, on each of its three tabs.
  p.click(p.$('#btn-options'));
  await until(() => p.$('#sheets .tab'), 'options sheet');
  const tabs = p.$$('#sheets .tab');
  note(tabs.length === 3, 'side panel: options sheet has three tabs');
  for (const tab of tabs) {
    p.click(tab);
    const panel = p.$(`#${tab.getAttribute('aria-controls')}`);
    note(tab.getAttribute('aria-selected') === 'true' && panel && !panel.hidden && panel.children.length > 0, `side panel: options tab "${tab.textContent}" opens with content`);
  }
  p.click(p.$$('#sheets .tab').find((x) => x.dataset.tab === 'voice'));
  const card = await until(() => p.$$('#sheets .option-card').find((c) => c.textContent.includes(label('voiceNatural'))), 'Natural voice card');
  note(Boolean(card), 'side panel: Natural voice card renders');
  note(Boolean(card) && card.textContent.includes('Alba') && [...card.querySelectorAll('button')].some((b) => /Download/.test(b.textContent)), 'side panel: Natural voice card offers its download (not downloaded)');
  const names = card ? [...card.querySelectorAll('select option')].map((o) => o.textContent) : [];
  note(names.length === 4 && names.some((n) => /Scottish/.test(n)) && names.some((n) => /Irish/.test(n)) && names.some((n) => /English/.test(n)) && names.some((n) => /^Joe \(American\)$/.test(n)), `side panel: the Natural voice chooser lists four voices in plain words (${names.join('; ')})`);
  p.key(p.$('#sheets'), 'Escape');
  p.document.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(300);

  // The More menu: four items, and a second press closes it.
  const more = p.$('#btn-more');
  p.click(more);
  await until(() => p.$('#menus [role="menu"]'), 'More menu');
  note(p.$$('#menus [role="menuitem"]').length === 4, 'side panel: More menu has four items');
  p.click(more);
  await sleep(300);
  note(!p.$('#menus [role="menu"]'), 'side panel: a second press closes the More menu');

  cleanRun(p, 'side panel');
  p.close();
}

// ---- Welcome -------------------------------------------------------------------------------------
async function welcome() {
  const p = await loadPage('welcome/welcome.html');
  await until(() => p.$('#step-count').textContent !== '', 'welcome finished starting');
  for (const n of [1, 2, 3]) {
    if (n > 1) p.click(p.$('#next'));
    await until(() => !p.$(`#step-${n}`).hidden, `welcome step ${n}`);
    const others = [1, 2, 3].filter((x) => x !== n).every((x) => p.$(`#step-${x}`).hidden);
    note(!p.$(`#step-${n}`).hidden && others, `welcome: step ${n} of 3 shows alone`);
    note(p.$(`#t${n}`).textContent.length > 0, `welcome: step ${n} has its title`);
  }
  await until(() => p.$('#natural-note').textContent !== '', 'the Natural voice offer');
  note(/Download/.test(p.$('#natural-note').textContent), 'welcome: step 3 offers the Natural voice download');
  cleanRun(p, 'welcome');
  p.close();
}

// ---- Settings ------------------------------------------------------------------------------------
async function options() {
  const p = await loadPage('options/options.html');
  await until(() => p.$$('.nav-link').length > 0, 'settings navigation');
  const links = p.$$('.nav-link');
  note(links.length === 4, 'settings: four sections in the navigation');
  for (const link of links) {
    p.click(link);
    await until(() => p.$('#section-title')?.textContent === link.textContent, `settings section ${link.textContent}`);
    note(p.$('#section-title')?.textContent === link.textContent && p.$('#section').children.length > 0 && p.$('#section').textContent.length > 40, `settings: "${link.textContent}" renders`);
    if (link.dataset.id === 'voice') {
      const nat = await until(() => p.$$('.option-card').find((c) => c.textContent.includes(label('voiceNatural'))), 'Natural voice card in settings');
      note(Boolean(nat) && p.$$('.option-card').length === 2, 'settings: one Basic voice card and one Natural voice card');
      note(!/graphic|processor|WebGPU/i.test(p.$('#section').textContent), 'settings: no talk of graphics cards or processors');
    }
  }
  cleanRun(p, 'settings');
  p.close();
}

try {
  await sidePanel();
  await welcome();
  await options();
} catch (e) {
  note(false, `the test itself stopped: ${e?.stack ?? e}`);
}
console.log(failures.length ? `\nSmoke test FAILED (${failures.length} problem${failures.length === 1 ? '' : 's'}) against ${pathToFileURL(dist).href}` : `\nSmoke test passed against ${dist}`);
process.exit(failures.length ? 1 : 0);
