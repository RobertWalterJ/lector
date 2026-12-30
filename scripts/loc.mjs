#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Lines of code by module: source lines (not blank, not comment-only) per directory, split into code and tests.
//   node scripts/loc.mjs [--json]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', '.git', 'dist', 'www', 'build', '_obsolete', 'vendor', 'coverage', 'reports', 'results', 'out', 'libs', '.gradle', 'public']);
const LANG = { '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.java': 'Java', '.css': 'CSS', '.html': 'HTML', '.json': null, '.py': 'Python', '.sh': 'Shell', '.yml': 'YAML' };

function* walk(dir) {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    const s = statSync(p);
    if (s.isDirectory()) yield* walk(p);
    else yield p;
  }
}
function count(text, ext) {
  let n = 0;
  let block = false;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (['.js', '.mjs', '.cjs', '.java', '.css'].includes(ext)) {
      if (block) { if (l.includes('*/')) block = false; continue; }
      if (l.startsWith('/*')) { if (!l.includes('*/')) block = true; continue; }
      if (l.startsWith('//')) continue;
    } else if (['.py', '.sh', '.yml'].includes(ext) && l.startsWith('#')) continue;
    n++;
  }
  return n;
}
const rows = new Map();
for (const f of walk(ROOT)) {
  const rel = f.slice(ROOT.length + 1);
  const ext = extname(f);
  if (!LANG[ext]) continue;
  const parts = rel.split('/');
  const isTest = /(^|\/)(test|androidTest)\//.test(rel);
  let mod = parts[0];
  if (['src', 'mobile'].includes(parts[0])) mod = parts.slice(0, parts[0] === 'mobile' && parts[1] === 'android' ? 6 : 2).join('/');
  if (parts[0] === 'mobile' && parts[1] === 'android') mod = rel.includes('/test/') ? 'mobile/android (JUnit tests)' : 'mobile/android (Java, Gradle)';
  const key = `${isTest ? 'tests: ' : ''}${mod}`;
  const r = rows.get(key) ?? { module: key, files: 0, lines: 0 };
  r.files++;
  r.lines += count(readFileSync(f, 'utf8'), ext);
  rows.set(key, r);
}
const list = [...rows.values()].sort((a, b) => b.lines - a.lines);
const code = list.filter((r) => !r.module.startsWith('tests:') && !r.module.includes('JUnit')).reduce((s, r) => s + r.lines, 0);
const tests = list.filter((r) => r.module.startsWith('tests:') || r.module.includes('JUnit')).reduce((s, r) => s + r.lines, 0);
if (process.argv.includes('--json')) console.log(JSON.stringify({ code, tests, rows: list }, null, 2));
else {
  console.log('| Module | Files | Lines |\n|---|---:|---:|');
  for (const r of list) console.log(`| ${r.module} | ${r.files} | ${r.lines} |`);
  console.log(`\nCode ${code} lines, tests ${tests} lines (ratio ${(tests / code).toFixed(2)}).`);
}
