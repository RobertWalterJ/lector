// SPDX-License-Identifier: GPL-3.0-or-later
// The hostile corpus: its shape is checked here, and a quick slice of it is run through the real runner
// (one case per process, memory capped). `npm run hostile` runs all of it.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES } from './hostile/make-hostile.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('hostile corpus', () => {
  it('has unique ids and covers every format family', () => {
    const ids = CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(CASES.length).toBeGreaterThanOrEqual(100);
    for (const path of ['doc', 'book', 'html', 'backup']) expect(CASES.some((c) => c.path === path), path).toBe(true);
    for (const word of ['pdf', 'epub', 'docx', 'txt', 'fb2', 'cbz', 'mobi', 'html', 'backup', 'zip', 'xml']) {
      expect(ids.some((i) => i.includes(word)), word).toBe(true);
    }
  });
  it('every non-big case builds bytes without network or disk', () => {
    for (const c of CASES.filter((x) => !x.big && !/three-hundred|many-paragraphs|heading-flood|six-thousand/.test(x.id))) {
      const bytes = c.make();
      expect(bytes instanceof Uint8Array, c.id).toBe(true);
    }
  });
  for (const filter of ['billion-laughs', 'slip', 'deep-nesting', 'javascript', 'active-content']) {
    it(`runner: ${filter} cases are handled safely`, () => {
      const r = spawnSync(process.execPath, [join(HERE, 'hostile', 'run.mjs'), filter], { encoding: 'utf8', timeout: 170000 });
      expect(r.stdout + r.stderr).toMatch(/handled safely/);
      expect(r.stdout).not.toMatch(/^FAIL/m);
      expect(r.status).toBe(0);
    }, 180000);
  }
});
