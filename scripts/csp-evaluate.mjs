#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// A small Content Security Policy evaluator that applies the main rules of Google's CSP Evaluator
// (https://csp-evaluator.withgoogle.com) to the two policies Lector ships:
//   - mobile/web/index.html   (<meta http-equiv="Content-Security-Policy">, Android app)
//   - src/manifest.json       (content_security_policy.extension_pages, Chrome extension)
// Severity follows the evaluator: HIGH (a script can run), MEDIUM_MAYBE, INFO. Exit 1 when any HIGH is found.
//   node scripts/csp-evaluate.mjs [--json]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Hosts that serve user-controlled scripts or JSONP, which make an allowlist bypassable (subset of the evaluator's list). */
const BYPASS_HOSTS = ['googleapis.com', 'gstatic.com', 'ajax.googleapis.com', 'cdnjs.cloudflare.com', 'unpkg.com', 'cdn.jsdelivr.net', 'github.io', 'githubusercontent.com', 'raw.githack.com', 'accounts.google.com', 'google.com'];

export function parseCsp(text) {
  const d = new Map();
  for (const part of text.split(';')) {
    const [name, ...vals] = part.trim().split(/\s+/);
    if (name && !d.has(name.toLowerCase())) d.set(name.toLowerCase(), vals);
  }
  return d;
}

/** @returns {{severity: 'HIGH'|'MEDIUM'|'INFO', directive: string, message: string}[]} */
export function evaluateCsp(text) {
  const d = parseCsp(text);
  const out = [];
  const add = (severity, directive, message) => out.push({ severity, directive, message });
  const eff = (name) => d.get(name) ?? d.get('default-src');
  const script = eff('script-src');
  const lower = (v) => v.map((x) => x.toLowerCase());

  if (!script) add('HIGH', 'script-src', 'No script-src or default-src: any script may run.');
  else {
    const v = lower(script);
    const hasNonceOrHash = v.some((x) => /^'(nonce|sha(256|384|512))-/.test(x));
    if (v.includes("'unsafe-inline'") && !hasNonceOrHash) add('HIGH', 'script-src', "'unsafe-inline' allows inline scripts (no nonce or hash to neutralise it).");
    if (v.includes("'unsafe-eval'")) add('HIGH', 'script-src', "'unsafe-eval' allows eval() and string timers.");
    for (const x of v) {
      if (x === '*' || /^https?:\/?\/?\*?$/.test(x) || x === 'https:' || x === 'http:') add('HIGH', 'script-src', `${x} allows scripts from anywhere.`);
      else if (x === 'data:') add('HIGH', 'script-src', 'data: URLs can carry scripts.');
      else if (x === 'blob:') add('MEDIUM', 'script-src', 'blob: URLs can carry scripts created by the page.');
      else if (/^\*\./.test(x) || /^https?:\/\/\*\./.test(x)) add('MEDIUM', 'script-src', `${x} is a wildcard host.`);
      else if (BYPASS_HOSTS.some((h) => x.includes(h))) add('HIGH', 'script-src', `${x} hosts JSONP or user content that can bypass the allowlist.`);
      else if (/^https?:\/\//.test(x)) add('INFO', 'script-src', `${x} is an allowed script host: keep the list minimal.`);
    }
    if (v.includes("'wasm-unsafe-eval'")) add('INFO', 'script-src', "'wasm-unsafe-eval' lets WebAssembly compile (needed by onnxruntime). It does not allow eval().");
  }
  const obj = eff('object-src');
  if (!obj) add('HIGH', 'object-src', "Missing object-src: plugins (Flash-era) could load script. Set object-src 'none'.");
  else if (!lower(obj).includes("'none'")) add('MEDIUM', 'object-src', "object-src is not 'none'.");
  if (!d.has('base-uri')) add('MEDIUM', 'base-uri', "Missing base-uri: an injected <base> could redirect relative script URLs. Set base-uri 'none'.");
  const style = eff('style-src');
  if (style && lower(style).includes("'unsafe-inline'")) add('INFO', 'style-src', "'unsafe-inline' for styles only: cannot run script, but allows CSS-based data exfiltration if markup is ever injected.");
  const conn = eff('connect-src');
  if (conn && lower(conn).some((x) => x === '*' || x === 'https:' || x === 'http:')) add('MEDIUM', 'connect-src', 'connect-src allows any origin: injected code could send data out.');
  if (!d.has('form-action')) add('INFO', 'form-action', 'form-action is not set (it does not fall back to default-src).');
  if (!d.has('frame-ancestors')) add('INFO', 'frame-ancestors', 'frame-ancestors cannot be set in a <meta> CSP or an extension manifest; the app is not framed by other sites.');
  const frame = d.get('frame-src');
  if (frame && lower(frame).some((x) => x === '*' || x === 'https:' || x === 'http:')) add('MEDIUM', 'frame-src', 'frame-src allows any origin.');
  return out;
}

export function loadPolicies() {
  const html = readFileSync(join(ROOT, 'mobile/web/index.html'), 'utf8');
  const meta = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
  const manifest = JSON.parse(readFileSync(join(ROOT, 'src/manifest.json'), 'utf8'));
  return [
    { name: 'Android app (mobile/web/index.html)', csp: meta?.[1] ?? '' },
    { name: 'Chrome extension (src/manifest.json)', csp: manifest.content_security_policy?.extension_pages ?? '' },
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const json = process.argv.includes('--json');
  const results = loadPolicies().map((p) => ({ ...p, findings: p.csp ? evaluateCsp(p.csp) : [{ severity: 'HIGH', directive: '-', message: 'No policy found.' }] }));
  if (json) console.log(JSON.stringify(results, null, 2));
  else {
    for (const r of results) {
      console.log(`\n${r.name}\n  ${r.csp}`);
      for (const f of r.findings) console.log(`  [${f.severity}] ${f.directive}: ${f.message}`);
      if (!r.findings.length) console.log('  no findings');
    }
  }
  process.exit(results.some((r) => r.findings.some((f) => f.severity === 'HIGH')) ? 1 : 0);
}
