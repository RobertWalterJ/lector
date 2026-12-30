// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the hostile corpus, one file per process, each with a hard time limit and a memory cap, so a
// hang or a runaway allocation shows up as a failure here instead of freezing the test run.
//   node test/hostile/run.mjs            the corpus without the very large files
//   node test/hostile/run.mjs --big      everything (a few minutes, up to about 1 GB of memory)
//   node test/hostile/run.mjs <text>     only cases whose id contains <text>
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES } from './make-hostile.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const big = args.includes('--big');
const filter = args.find((a) => !a.startsWith('--'));
const TIME_LIMIT_MS = 120_000;
const HEAP_MB = 1536; // a phone gives the page about this much; more than this is a failure
const jobs = Math.max(1, Math.min(4, Number(process.env.HOSTILE_JOBS) || 3));

const cases = CASES.filter((c) => (big || !c.big) && (!filter || c.id.includes(filter)));

function runOne(c) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${HEAP_MB}`, join(HERE, 'child.mjs'), c.id], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), TIME_LIMIT_MS);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (codeNum, signal) => {
      clearTimeout(timer);
      const line = out.trim().split('\n').filter((l) => l.startsWith('{')).pop();
      if (signal === 'SIGKILL') return resolve({ id: c.id, problems: [`hung: killed after ${TIME_LIMIT_MS / 1000} s`] });
      if (!line) return resolve({ id: c.id, problems: [`no result (exit ${codeNum}): ${err.trim().split('\n').slice(-3).join(' | ').slice(0, 300)}`] });
      resolve(JSON.parse(line));
    });
  });
}

const results = [];
let next = 0;
await Promise.all(Array.from({ length: jobs }, async () => {
  while (next < cases.length) {
    const c = cases[next++];
    const r = await runOne(c);
    results.push(r);
    const mark = r.problems.length ? 'FAIL' : 'ok  ';
    const what = r.status === 'error' ? `error ${r.code}` : r.status === 'ok' ? `opened ${r.blocks} blocks` : (r.status ?? '');
    console.log(`${mark} ${c.id.padEnd(52)} ${what.padEnd(22)} ${String(r.ms ?? '').padStart(6)} ms ${String(r.rssMB ?? '').padStart(5)} MB`);
    for (const p of r.problems) console.log(`       ${p}`);
  }
}));

const failed = results.filter((r) => r.problems.length);
console.log(`\n${results.length - failed.length} of ${results.length} hostile files handled safely${failed.length ? `, ${failed.length} FAILED` : ''}.`);
process.exit(failed.length ? 1 : 0);
