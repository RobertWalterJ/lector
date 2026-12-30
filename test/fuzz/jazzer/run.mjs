// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the Jazzer.js targets (coverage-guided fuzzing) for a short time each. Optional: needs the Jazzer.js package,
// which is not a dependency of the project (it is a native add-on). Install it for one run with:
//   npm i --no-save @jazzer.js/core
//   node test/fuzz/jazzer/run.mjs [seconds per target, default 20] [target names...]
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const OUT = join(ROOT, 'reports', 'jazzer');
const seconds = Number(process.argv[2]) || 20;
const only = process.argv.slice(3);
if (!existsSync(join(ROOT, 'node_modules', '@jazzer.js', 'core'))) {
  console.error('Jazzer.js is not installed. Run: npm i --no-save @jazzer.js/core');
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
await build({ entryPoints: [join(HERE, 'targets.js')], bundle: true, platform: 'node', format: 'cjs', outfile: join(OUT, 'targets.cjs'), logLevel: 'error' });
let failed = 0;
for (const target of ['sentences', 'chunker', 'urls', 'blocks', 'markup'].filter((t) => !only.length || only.includes(t))) {
  console.log(`\n== ${target} (${seconds} s)`);
  const corpus = join(OUT, `corpus-${target}`);
  mkdirSync(corpus, { recursive: true });
  const r = spawnSync(join(ROOT, 'node_modules', '.bin', 'jazzer'), [join(OUT, 'targets.cjs'), corpus, '-f', target, '--sync', '-i', 'targets', '--', `-max_total_time=${seconds}`, `-artifact_prefix=${OUT}/crash-${target}-`], { cwd: ROOT, encoding: 'utf8', timeout: (seconds + 60) * 1000 });
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n').filter((l) => /DONE|Done|execs|cov:|ERROR|Error|crash|Uncaught|artifact/.test(l)).slice(-6).join('\n');
  console.log(tail);
  if (r.status !== 0) failed++;
}
console.log(failed ? `\n${failed} target(s) failed: crashing inputs are in reports/jazzer/` : '\nNo crashes.');
process.exit(failed ? 1 : 0);
