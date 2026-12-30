#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Compares test/bench/results/latest.json with the committed baseline (test/bench/baseline.json).
// A benchmark regresses when its median is more than `tolerance` times the baseline median AND more than `floor` ms
// slower (so a 0.1 ms task that wobbles to 0.4 ms is not a regression). The default tolerance is generous (3x) because a
// CI runner is a different machine from the one that made the baseline; it catches an accidental quadratic loop, not 10%.
//   node scripts/bench-compare.mjs [--tolerance 3] [--floor 5] [--update]
import { readFileSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LATEST = join(ROOT, 'test/bench/results/latest.json');
const BASE = join(ROOT, 'test/bench/baseline.json');
const argv = process.argv.slice(2);
const opt = (name, d) => (argv.includes(name) ? Number(argv[argv.indexOf(name) + 1]) : d);
const tolerance = opt('--tolerance', 3);
const floor = opt('--floor', 5);

if (argv.includes('--update')) {
  copyFileSync(LATEST, BASE);
  console.log('Baseline updated from the latest run.');
  process.exit(0);
}
if (!existsSync(LATEST) || !existsSync(BASE)) {
  console.error('Missing test/bench/results/latest.json or test/bench/baseline.json. Run: npm run bench');
  process.exit(2);
}
const latest = JSON.parse(readFileSync(LATEST, 'utf8'));
const base = JSON.parse(readFileSync(BASE, 'utf8'));
const key = (r) => `${r.group} | ${r.name}`;
const baseRows = new Map(base.rows.map((r) => [key(r), r]));
const problems = [];
let compared = 0;
console.log(`Baseline: ${base.machine.cpu} (${base.machine.date.slice(0, 10)}). Now: ${latest.machine.cpu}. Tolerance ${tolerance}x, floor ${floor} ms.\n`);
for (const r of latest.rows) {
  const b = baseRows.get(key(r));
  if (!b) { console.log(`  new       ${key(r)}`); continue; }
  compared++;
  const ratio = r.median / b.median;
  const slower = r.median - b.median;
  const bad = ratio > tolerance && slower > floor;
  if (bad) problems.push(`${key(r)}: ${b.median} ms -> ${r.median} ms (${ratio.toFixed(1)}x)`);
  if (bad || ratio > 1.5 || ratio < 0.5) console.log(`  ${bad ? 'REGRESSED' : ratio > 1 ? 'slower   ' : 'faster   '} ${key(r)}: ${b.median} -> ${r.median} ms (${ratio.toFixed(2)}x)`);
}
const baseMem = new Map((base.memory ?? []).map((m) => [m.name, m]));
for (const m of latest.memory ?? []) {
  const b = baseMem.get(m.name);
  if (!b) continue;
  compared++;
  const added = m.peakRssMB - m.baseRssMB;
  const addedBase = b.peakRssMB - b.baseRssMB;
  if (added > addedBase * 2 + 100) problems.push(`memory ${m.name}: +${addedBase} MB -> +${added} MB`);
}
console.log(`\n${compared} benchmarks compared.`);
if (problems.length) {
  console.error(`\n${problems.length} regression(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('No regression beyond the tolerance.');
