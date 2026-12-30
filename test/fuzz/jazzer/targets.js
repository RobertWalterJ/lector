// SPDX-License-Identifier: GPL-3.0-or-later
// Coverage-guided fuzz targets for Jazzer.js (libFuzzer for Node). Each export takes random bytes and throws when an
// invariant breaks. Bundled to CommonJS by run.mjs, which then runs them. Optional and short: npm run fuzz:coverage
import { splitSentences } from '../../../src/playback/sentences.js';
import { splitToLimit } from '../../../src/playback/chunker.js';
import { checkFetchUrl, safeLinkUrl, isPrivateIpv4 } from '../../../src/shared/url-safety.js';
import { textBlocks } from '../../../src/extractor/blocks.js';
import { decodeText } from '../../../src/documents/index.js';
import { hasDangerousEntities, markupDepth } from '../../../src/documents/limits.js';

const nonWs = (s) => [...s].filter((c) => !/\s/u.test(c)).join('');
const must = (ok, msg) => { if (!ok) throw new Error(msg); };

export function sentences(data) {
  const t = data.toString('utf16le');
  let prev = 0;
  const parts = splitSentences(t);
  for (const { start, end } of parts) {
    must(start >= prev && end > start && end <= t.length, `span ${start}-${end} of ${t.length}`);
    prev = end;
  }
  must(nonWs(parts.map((p) => t.slice(p.start, p.end)).join('')) === nonWs(t), 'sentence splitter lost text');
}

export function chunker(data) {
  const t = data.subarray(1).toString('utf16le');
  const limit = 2 + (data[0] % 60);
  const out = splitToLimit(t, limit);
  must(out.join('') === t, 'chunker lost text');
  if (t.isWellFormed()) for (const p of out) must(p.length <= limit && p.isWellFormed(), `chunk ${p.length} over ${limit} or split a pair`);
}

export function urls(data) {
  const s = data.toString('latin1');
  const r = checkFetchUrl(s);
  if (r.ok) {
    const u = new URL(r.url);
    must(u.protocol === 'https:' && !u.username && !u.password, `accepted ${r.url}`);
    const quad = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(u.hostname);
    must(!quad || !isPrivateIpv4(quad.slice(1).map(Number)), `accepted private address ${u.hostname}`);
    must(u.hostname !== 'localhost' && !u.hostname.endsWith('.localhost'), `accepted ${u.hostname}`);
  }
  const l = safeLinkUrl(s, 'https://base.test/');
  if (l) must(/^https?:$/.test(new URL(l).protocol), `link ${l}`);
}

export function blocks(data) {
  const t = data.toString('utf16le');
  for (const b of textBlocks(t).blocks) must(b.text === b.text.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(b.text), 'dirty block');
  must(decodeText(data).isWellFormed(), 'decodeText returned a lone surrogate');
}

export function markup(data) {
  const t = data.toString('utf8');
  hasDangerousEntities(t);
  try { markupDepth(t, 64, true); } catch (e) { must(e instanceof RangeError && e.message === 'too-deep', `markupDepth threw ${e}`); } // too deep is the documented refusal
}
