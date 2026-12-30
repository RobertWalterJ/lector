#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Reads coverage/coverage-summary.json (from `npm run coverage`) and prints line, branch and function coverage by directory.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sum = JSON.parse(readFileSync(join(ROOT, 'coverage/coverage-summary.json'), 'utf8'));
const dirs = new Map();
const bump = (key, m) => {
  const d = dirs.get(key) ?? { files: 0, lines: [0, 0], branches: [0, 0], functions: [0, 0], statements: [0, 0] };
  d.files++;
  for (const k of ['lines', 'branches', 'functions', 'statements']) { d[k][0] += m[k].covered; d[k][1] += m[k].total; }
  dirs.set(key, d);
};
for (const [file, m] of Object.entries(sum)) {
  if (file === 'total') continue;
  const rel = file.slice(ROOT.length + 1);
  const parts = rel.split('/');
  const depth = rel.startsWith('src/') ? 2 : rel.startsWith('mobile/web/lib') ? 3 : 1;
  bump(parts.length <= depth ? `${parts.slice(0, -1).join('/')}/ (top level files)` : `${parts.slice(0, depth).join('/')}/`, m);
  bump('ALL', m);
}
const pct = ([c, t]) => (t ? `${((100 * c) / t).toFixed(1)}%` : 'n/a');
const rows = [...dirs.entries()].sort(([a], [b]) => (a === 'ALL' ? 1 : b === 'ALL' ? -1 : a.localeCompare(b)));
console.log('| Directory | Files | Lines | Branches | Functions |\n|---|---:|---:|---:|---:|');
for (const [k, d] of rows) console.log(`| ${k === 'ALL' ? '**All**' : k} | ${d.files} | ${pct(d.lines)} | ${pct(d.branches)} | ${pct(d.functions)} |`);
