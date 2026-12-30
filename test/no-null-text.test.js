// @vitest-environment jsdom
// SPDX-License-Identifier: GPL-3.0-or-later
// Element.append(), prepend(), before(), after() and replaceChildren() turn a null into the word "null". h() skips nulls, but a
// native call does not, so a conditional child must be spread: append(...(cond ? [x] : [])). This guard reads the UI source and
// fails on any native call with a top-level argument that can be null, undefined or false. The browser guards (test/robust/lib.mjs,
// inspect) also fail on any "null" or "undefined" text node on screen.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { h } from '../src/shared/dom.js';

const WEB = join(import.meta.dirname, '..', 'mobile', 'web');

function topLevelArgs(body) {
  const args = [];
  let depth = 0;
  let cur = '';
  let quote = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      cur += c;
      if (c === '\\') cur += body[++i] ?? '';
      else if (c === quote) quote = null;
    } else if (c === '\'' || c === '"' || c === '`') { quote = c; cur += c; }
    else if ('([{'.includes(c)) { depth++; cur += c; }
    else if (')]}'.includes(c)) { depth--; cur += c; }
    else if (c === ',' && depth === 0) { args.push(cur); cur = ''; }
    else cur += c;
  }
  args.push(cur);
  return args.map((a) => a.trim()).filter(Boolean);
}

export function nullishAppends(source) {
  const found = [];
  const re = /(?<![\w$])([\w$.[\]]+)\.(append|prepend|replaceChildren|before|after)\(/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    let depth = 1;
    let j = re.lastIndex;
    for (; j < source.length && depth; j++) {
      if (source[j] === '(') depth++;
      else if (source[j] === ')') depth--;
    }
    for (const a of topLevelArgs(source.slice(re.lastIndex, j - 1))) {
      if (a.startsWith('...')) continue;
      if (/^(null|undefined|false)$/.test(a) || /\?[^?]*:\s*(null|undefined|false)$/.test(a) || (/&&/.test(a) && !/^h\(/.test(a))) {
        found.push(`${source.slice(0, m.index).split('\n').length}: ${m[1]}.${m[2]}(${a.replace(/\s+/g, ' ').slice(0, 80)})`);
      }
    }
  }
  return found;
}

describe('no "null" or "undefined" printed on screen', () => {
  const files = [...readdirSync(join(WEB, 'ui')).filter((f) => f.endsWith('.js')).map((f) => join(WEB, 'ui', f)), join(WEB, 'main.js')];
  it('the detector finds the slip', () => {
    expect(nullishAppends('el.append(a, x ? h("p") : null);')).toHaveLength(1);
    expect(nullishAppends('el.append(a, ...(x ? [h("p")] : []));')).toHaveLength(0);
    expect(nullishAppends('el.append(a, ok && h("p"));')).toHaveLength(1);
  });
  it.each(files)('%s has no native append of a possibly-null child', (file) => {
    expect(nullishAppends(readFileSync(file, 'utf8'))).toEqual([]);
  });
  it('h() drops null, undefined and false children', () => {
    document.body.replaceChildren();
    const el = h('div', {}, null, undefined, false, 'ok');
    expect(el.textContent).toBe('ok');
  });
});
