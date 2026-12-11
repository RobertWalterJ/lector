// SPDX-License-Identifier: GPL-3.0-or-later
// Opens ONE file of the hostile corpus in its own process (the runner sets the memory cap and the
// time limit) and prints one JSON line. Usage: node child.mjs <case-id>
import { CASES } from './make-hostile.mjs';
import { installDom, openCase, judge } from './open.mjs';

const id = process.argv[2];
const c = CASES.find((x) => x.id === id);
if (!c) {
  console.log(JSON.stringify({ id, problems: ['no such case'] }));
  process.exit(2);
}
await installDom();
// No network: anything that tries is recorded, and fails the case.
const attempts = [];
const refuse = (what) => (...a) => {
  attempts.push(`${what} ${String(a[0]?.url ?? a[0]).slice(0, 80)}`);
  throw new TypeError('network-blocked');
};
globalThis.fetch = refuse('fetch');
globalThis.XMLHttpRequest = class { constructor() { refuse('XMLHttpRequest')(); } };
globalThis.WebSocket = class { constructor(u) { refuse('WebSocket')(u); } };
globalThis.__HOSTILE_RAN = undefined;

const started = Date.now();
const bytes = c.make();
const r = await openCase(c, bytes);
const problems = judge(c, r);
if (attempts.length) problems.push(`tried the network: ${attempts.join('; ')}`);
if (globalThis.__HOSTILE_RAN) problems.push('script from the file ran');
const mem = process.memoryUsage();
console.log(JSON.stringify({ id, status: r.status, code: r.code, blocks: r.blocks, chars: r.chars, ms: Date.now() - started, rssMB: Math.round(mem.rss / 1048576), problems }));
process.exit(0);
