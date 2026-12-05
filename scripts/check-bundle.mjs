// SPDX-License-Identifier: GPL-3.0-or-later
// Checks the built package in dist/ (spec 8.7 and 8.11). Run after `npm run build`.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const problems = [];
const fail = (msg) => problems.push(msg);

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
if (!existsSync(dist)) {
  console.error('dist/ not found. Run npm run build first.');
  process.exit(1);
}
const files = walk(dist);

// No native binaries or Node-only packages.
for (const f of files) if (/\.node$|\.exe$|\.dll$/i.test(f)) fail(`native binary in package: ${relative(dist, f)}`);
for (const f of files.filter((x) => x.endsWith('.js'))) {
  const code = readFileSync(f, 'utf8');
  // Node-only packages must not be requested as modules. (The build replaces them with an empty stub.)
  for (const bad of ['onnxruntime-node', 'sharp', 'node:fs', 'fs']) {
    if (new RegExp(`(?:require\\(|import\\(|from\\s*)["'\`]${bad}["'\`]`).test(code)) fail(`${relative(dist, f)} requests the Node-only module ${bad}`);
  }
  if (/\bimport\s*\(|^\s*import\s.+from\s/m.test(code) && relative(dist, f) === 'extractor.bundle.js') fail('extractor.bundle.js has import statements');
}

// Remote URLs: only the SVG namespace, our own links, and URLs that appear inside comments or
// documentation strings of bundled libraries are expected. Anything else must be reviewed.
// Reviewed 2026-10-16 (@mozilla/readability 0.6.0): all five are inside the library's comments, or
// (schema.org) a string it compares JSON-LD "@context" against. None is ever requested.
const REVIEWED = new Set([
  'https://developer.mozilla.org/en-US/docs/Web/API/Node/nodeType',
  'https://en.wikipedia.org/wiki/Comma#Comma_variants',
  'https://schema.org/Article',
  'https://developer.mozilla.org/en-US/docs/Web/Guide/HTML/Content_categories#Phrasing_content',
  'https://searchfox.org/mozilla-central/rev/f82d5c549f046cb64ce5602bfd894b7ae807c8f8/accessible/generic/TableAccessible.cpp#19',
]);
// The Natural voice's one pinned address (constants.js bundles it into every script).
const PINNED = 'https://huggingface.co';
// Reviewed 2026-10-17 (onnxruntime-web 1.22.0-dev.20250409, phonemizer 1.2.1): the
// speech worker bundle contains a documentation link and error messages from the
// libraries (a web.dev guide in an error message). None is requested: the worker
// refuses every address outside the extension (net-guard.js, checked below), and the
// extension's CSP forbids remote scripts. Hosts only; anything on another
// host still fails.
const SPEECH_LIBRARY_DOC_HOSTS = new Set(['web.dev']); // onnxruntime-web: a link in an error message about threads

const ALLOWED = [/^https?:\/\/www\.w3\.org\//, /^https:\/\/github\.com\/RobertWalterJ\/lector\b/, /^chrome:\/\/extensions\/shortcuts/, { test: (u) => REVIEWED.has(u) }];
const SPEECH_WORKERS = ['piper-worker.js'];
const found = new Map();
for (const f of files.filter((x) => x.endsWith('.js'))) {
  const name = relative(dist, f).split('\\').join('/');
  for (const m of readFileSync(f, 'utf8').matchAll(/https?:\/\/[^\s'"`)<>\\]+/g)) {
    const url = m[0].replace(/[).,;'\]]+$/, '');
    if (url === PINNED || url === `${PINNED}/` || ALLOWED.some((re) => re.test(url))) continue;
    if (SPEECH_WORKERS.includes(name) && SPEECH_LIBRARY_DOC_HOSTS.has(new URL(url.replace(/\$$/, '')).hostname)) continue;
    if (!found.has(url)) found.set(url, name);
  }
}
for (const [url, file] of found) fail(`unreviewed URL in ${file}: ${url}`);

// The speech worker must carry its network guard, and must reference packaged runtime files only.
for (const workerFile of SPEECH_WORKERS) {
  if (!existsSync(join(dist, workerFile))) { fail(`missing ${workerFile}`); continue; }
  const worker = readFileSync(join(dist, workerFile), 'utf8');
  if (!worker.includes('network-blocked')) fail(`${workerFile} is missing the network guard`);
  if (/cdn\.jsdelivr\.net|unpkg\.com/.test(worker)) fail(`${workerFile} references a CDN`);
}
for (const gone of ['tts-worker.js', 'ort/ort-wasm-simd-threaded.jsep.wasm']) if (existsSync(join(dist, gone))) fail(`${gone} is from the removed graphics-card voice and must not ship`);
for (const f of ['ort/ort-wasm-simd-threaded.mjs', 'ort/ort-wasm-simd-threaded.wasm']) if (!existsSync(join(dist, f))) fail(`missing packaged runtime file ${f}`);

// Manifest: every referenced file exists, no host permissions.
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
const refs = [manifest.background?.service_worker, manifest.side_panel?.default_path, manifest.options_page, ...Object.values(manifest.icons ?? {}), ...Object.values(manifest.action?.default_icon ?? {})];
for (const r of refs) if (!r || !existsSync(join(dist, r))) fail(`manifest references a missing file: ${r}`);
if (manifest.host_permissions?.length) fail('host_permissions present');
if (manifest.permissions.length !== 5) fail(`unexpected permission count: ${manifest.permissions.join(', ')}`);

// Every HTML page's local scripts and stylesheets exist.
for (const html of files.filter((x) => x.endsWith('.html'))) {
  const text = readFileSync(html, 'utf8');
  for (const m of text.matchAll(/(?:src|href)="([^"#]+)"/g)) {
    if (/^(https?:|data:)/.test(m[1])) fail(`${relative(dist, html)} loads a remote resource: ${m[1]}`);
    else if (!existsSync(join(dirname(html), m[1]))) fail(`${relative(dist, html)} references missing ${m[1]}`);
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>[^<]/i.test(text)) fail(`${relative(dist, html)} has an inline script`);
}

// The messages file parses and every placeholder is defined.
// Chrome refuses to load an extension whose message names hold anything but ASCII letters, digits and underscores.
for (const key of Object.keys(JSON.parse(readFileSync(join(dist, '_locales/en/messages.json'), 'utf8')))) if (!/^[A-Za-z0-9_]+$/.test(key)) fail(`message name Chrome would reject: ${key}`);
const messages = JSON.parse(readFileSync(join(dist, '_locales/en/messages.json'), 'utf8'));
for (const [key, m] of Object.entries(messages)) {
  for (const p of m.message.matchAll(/\$([A-Za-z0-9_]+)\$/g)) if (!m.placeholders?.[p[1].toLowerCase()]) fail(`message ${key} uses undefined placeholder ${p[0]}`);
}

if (problems.length) {
  console.error(`Bundle check failed:\n - ${problems.join('\n - ')}`);
  process.exit(1);
}
const size = files.reduce((n, f) => n + statSync(f).size, 0);
console.log(`Bundle check passed: ${files.length} files, ${(size / 1024).toFixed(0)} KB, 5 permissions, no host permissions.`);
