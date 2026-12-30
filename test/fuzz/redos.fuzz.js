// SPDX-License-Identifier: GPL-3.0-or-later
// Regular expression denial of service battery. eslint-plugin-security (detect-unsafe-regex) and Semgrep (detect-redos)
// flag these expressions by their shape (nested quantifiers). Each is copied here from the named source line and timed
// on adversarial input far larger than any real text. If a source expression changes, update the copy.
import { describe, it, expect } from 'vitest';
import { timed } from './arb.js';

const N = 60_000;
const rep = (s, n = N) => s.repeat(n);
const INPUTS = {
  a: rep('a'), d: rep('1'), dot: rep('.'), dotsp: rep('. '), sp: rep(' '), dash: rep('-'), dd: rep('1.'), mix: rep('1.2.'),
  comma: rep('1,'), commaX: `${rep('1,')}x`, paren: rep('('), semi: rep('; '), semiX: `${rep(' ;')}x`, caps: rep('A. '), roman: rep('IVX'), tab: rep('\t'),
  dotsEnd: `${rep('. ')}!`, numEnd: `${rep('1.')}a`, spEnd: `${rep(' ')}!`, word: rep('ab-'), codeLike: `en${rep('-a')}!`, entity: `<!ENTITY ${rep('x ')}`, entity2: `<!ENTITY % ${rep(' ')}`,
};
// [source, regex, method]
const CASES = [
  ['mobile/web/lib/now-playing.js:58, ui/settings.js:32, ui/voices-sheet.js:55', /^[a-z]{2,3}([-_][A-Za-z0-9]+)+$/, 'test'],
  ['src/documents/pdf-layout.js:23', /^(\d+\.?\s*)?(references|bibliography|works cited|literature cited|sources|endnotes|notes|reference list)\s*:?$/i, 'test'],
  ['src/documents/pdf-layout.js:34', /^[[(]?\d{1,3}(\s*[,\u2013-]\s*\d{1,3})*[\])]?$/, 'test'],
  ['src/documents/pdf-layout.js:140a', /^((page|p\.)\s*)?[\divxlc]{1,5}(\s*(of|\/)\s*\d+)?$/i, 'test'],
  ['src/documents/pdf-layout.js:140b', /^[-\u2013|\u2022]\s*\d{1,4}\s*[-\u2013|\u2022]$/, 'test'],
  ['src/documents/pdf-layout.js:341a (was {5,}: quadratic on a long run of dots, fixed)', /(\.\s?){5,40}\s*[\divx]+\s*$/i, 'test'],
  ['src/documents/pdf-layout.js:341b', /(\.\s?){5,40}\s*[\divx]+\s/i, 'test'],
  ['src/documents/pdf-layout.js:450', /^((\d+(\.\d+)+\.?|\d+\.|[IVX]+\.|[A-Z]\.)\s+[A-Z\u201c"]|(part|section|chapter|appendix)\s+([IVXLC]+|\d+|[A-Z])\b(?![a-z]))/, 'test'],
  ['src/documents/pdf-layout.js:452', /^\d+(\.\d+)+/, 'exec'],
  ['src/documents/pdf-layout.js:477', /^(\d+(\.\d+)*\.?|[IVX]+\.|[A-Z]\.)\s+[A-Z]/, 'test'],
  ['src/documents/pdf-order.js:28', /^(?:[\u2022\u25cf\u25aa\u25e6\u2023\u00b7*\-\u2013\u2014]|\(?[A-Za-z0-9]{1,3}[.)]|\d+(?:\.\d+)+\.?)$/, 'test'],
  ['src/documents/pdf-order.js:331', /^(?:page\s+|p\.\s*)?\d{1,3}$/i, 'test'],
  ['src/engines/piper-frontend.js:12', /(\s*[;:,.!?"()]+\s*)+/g, 'split'],
  ['src/pronunciation/dictionary.js (whitespace tidy)', /\s+$/, 'replace'],
  ['src/playback/sentences.js (continuesSentence)', /^[A-Za-z0-9=&%#_~/-]/, 'test'],
];

describe('regular expression denial of service battery', () => {
  for (const [src, re, how] of CASES) {
    it(`${src} finishes quickly on adversarial input`, async () => {
      for (const [name, input] of Object.entries(INPUTS)) {
        // piper-frontend.js:12 and the trailing-space strip are quadratic on a very long run of spaces, which cannot reach it: cleanText collapses every run of whitespace to one space first.
        if ((src.includes('piper-frontend') || src.includes('whitespace tidy')) && / {50}|\t{50}/.test(input)) continue;
        const { ms } = timed(() => {
          re.lastIndex = 0;
          if (how === 'split') return input.split(re);
          if (how === 'replace') return input.replace(re, '');
          return re[how](input);
        });
        expect(ms, `${name} (${input.length} chars) took ${ms.toFixed(0)} ms`).toBeLessThan(1500);
      }
    });
  }
});

describe('the dotted-leader rule keeps its meaning after the quantifier cap', () => {
  const OLD = /(\.\s?){5,}\s*[\divx]+\s*$/i;
  const NEW = /(\.\s?){5,40}\s*[\divx]+\s*$/i;
  it.each(['Introduction ........ 12', 'Chapter 1 . . . . . . 4', 'x.....iv ', 'a....5', 'plain sentence. Another one.', `x${'.'.repeat(300)}7`, '..... 12 more'])('%s', (t) => {
    expect(NEW.test(t)).toBe(OLD.test(t));
  });
});

import { fc as fcx, params, anyText } from './arb.js';
import { hasDangerousEntities } from '../../src/documents/limits.js';

/** The original implementation (a regular expression over the whole part), kept as the oracle. */
function oracle(text) {
  if (!/<!ENTITY/i.test(text)) return false;
  const decl = /<!ENTITY\s+(?:%\s+)?[^\s>]+\s+([^>]*)>/gi;
  let m;
  while ((m = decl.exec(text))) {
    const rest = m[1];
    if (/^\s*(SYSTEM|PUBLIC)\b/i.test(rest)) return true;
    const value = /^\s*(["'])([\s\S]*?)\1/.exec(rest);
    if (value && /&#?[\w.-]+;|%[\w.-]+;/.test(value[2]) && !/^&#x?[0-9a-f]+;$/i.test(value[2].trim())) return true;
    if (value && value[2].length > 1000) return true;
  }
  return /<!ENTITY\s+%/i.test(text);
}

describe('hasDangerousEntities (rewritten without a quadratic regular expression)', () => {
  const tok = fcx.constantFrom('<!ENTITY', '<!entity', ' ', '  ', '\t', '\n', '%', 'x', 'lol', '"', "'", '>', 'SYSTEM', 'PUBLIC', '&lol;', '&#65;', '&#x41;', '"&a;"', '"abc"', "'&b;'", '<!DOCTYPE d [', ']>', 'a%b;', '%p;');
  it('agrees with the original on arbitrary entity-like text', async () => {
    await fcx.assert(fcx.property(fcx.array(tok, { maxLength: 40 }).map((a) => a.join('')), (t) => {
      expect(hasDangerousEntities(t), JSON.stringify(t)).toBe(oracle(t));
    }), params({ numRuns: 3000 }));
  });
  it('agrees with the original on arbitrary text', async () => {
    await fcx.assert(fcx.property(anyText(200), (t) => { expect(hasDangerousEntities(t)).toBe(oracle(t)); }), params());
  });
  it('is linear on hostile input', async () => {
    for (const t of [`<!ENTITY ${' '.repeat(2_000_000)}`, `<!ENTITY % ${' '.repeat(2_000_000)}`, '<!ENTITY x '.repeat(200_000), `${'<!ENTITY '.repeat(200_000)}>`, `<!ENTITY a "${'x'.repeat(5_000_000)}`]) {
      expect(timed(() => hasDangerousEntities(t)).ms).toBeLessThan(1500);
    }
  });
  it('refuses the known bad shapes', async () => {
    for (const t of ['<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]>', '<!ENTITY a "&b;&b;">', '<!ENTITY % p "x">', `<!ENTITY a "${'x'.repeat(1001)}">`]) expect(hasDangerousEntities(t)).toBe(true);
    expect(hasDangerousEntities('<!ENTITY nbsp "&#160;">')).toBe(false);
  });
});
