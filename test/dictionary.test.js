import { describe, it, expect } from 'vitest';
import { compileRules, applyPronunciations, mapToOriginal, parseDictionaryText, serializeDictionary, packForStorage } from '../src/pronunciation/dictionary.js';
import { PACKS } from '../src/pronunciation/rules.js';

const rules = (...layers) => compileRules(layers);

describe('applyPronunciations', () => {
  it('replaces whole words case-insensitively', () => {
    const r = rules([{ from: 'OPA', to: 'O P A' }]);
    expect(applyPronunciations('The OPA and the opa.', r).text).toBe('The O P A and the O P A.');
  });

  it('does not touch text inside longer words', () => {
    const r = rules([{ from: 'OPA', to: 'O P A' }]);
    expect(applyPronunciations('Opal and TOPAZ', r).text).toBe('Opal and TOPAZ');
  });

  it('prefers the longest match (OPA\'s over OPA)', () => {
    const r = rules([{ from: 'OPA', to: 'O P A' }, { from: "OPA's", to: "O P A's" }]);
    expect(applyPronunciations("The OPA's text", r).text).toBe("The O P A's text");
  });

  it('matches a curly apostrophe', () => {
    const r = rules([{ from: "OPA's", to: "O P A's" }]);
    expect(applyPronunciations('The OPA’s text', r).text).toBe("The O P A's text");
  });

  it('lets the user\'s entries win over a pack', () => {
    const r = rules([{ from: 'OLT', to: 'O L T' }], [{ from: 'OLT', to: 'the tribunal' }]);
    expect(applyPronunciations('The OLT ruled.', r).text).toBe('The the tribunal ruled.');
  });

  it('applies a number-only rule only before a number', () => {
    const r = rules(PACKS.planning.entries);
    expect(applyPronunciations('See s. 34 and ss. 35 to 36.', r).text).toBe('See section 34 and sections 35 to 36.');
    expect(applyPronunciations('The letter s. was missing.', r).text).toBe('The letter s. was missing.');
  });

  it('handles multi-word entries', () => {
    const r = rules(PACKS.planning.entries);
    expect(applyPronunciations('O. Reg. 543/06 applies.', r).text).toBe('Ontario Regulation 543/06 applies.');
  });

  it('returns the text unchanged with no rules', () => {
    expect(applyPronunciations('Anything.', rules([])).text).toBe('Anything.');
  });
});

describe('mapToOriginal', () => {
  const r = rules([{ from: 'OPA', to: 'O P A' }]);
  const original = 'The OPA is here';
  const { text, spans } = applyPronunciations(original, r);

  it('maps text before a substitution straight through', () => {
    expect(mapToOriginal(spans, 1).index).toBe(1);
  });
  it('maps inside a substitution to the whole replaced span', () => {
    const inside = text.indexOf('P');
    expect(mapToOriginal(spans, inside).span).toEqual({ oStart: 4, oEnd: 7 });
  });
  it('maps text after a substitution with the right shift', () => {
    const at = text.indexOf('is');
    expect(original.slice(mapToOriginal(spans, at).index, mapToOriginal(spans, at).index + 2)).toBe('is');
  });
});

describe('import / export', () => {
  it('parses one entry per line, ignoring blanks and comments', () => {
    const { entries, errors } = parseDictionaryText('# mine\nOPA -> O P A\n\nZBA->Z B A\n');
    expect(entries).toEqual([{ from: 'OPA', to: 'O P A' }, { from: 'ZBA', to: 'Z B A' }]);
    expect(errors).toEqual([]);
  });
  it('reports bad lines instead of dropping them silently', () => {
    const { entries, errors } = parseDictionaryText('good -> fine\nno arrow here\n -> empty\n');
    expect(entries).toHaveLength(1);
    expect(errors.map((e) => e.line)).toEqual([2, 3]);
  });
  it('rejects oversized files', () => {
    expect(parseDictionaryText('a -> b\n'.repeat(30000)).errors[0].reason).toBe('too-large');
  });
  it('rejects control characters', () => {
    expect(parseDictionaryText('a -> b\u0007c').errors[0].reason).toBe('bad-characters');
  });
  it('round-trips', () => {
    const entries = [{ from: 'OPA', to: 'O P A' }];
    expect(parseDictionaryText(serializeDictionary(entries)).entries).toEqual(entries);
  });
  it('treats markup as plain text', () => {
    const { entries } = parseDictionaryText('<img src=x onerror=alert(1)> -> bang');
    expect(entries[0].from).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('packForStorage', () => {
  it('splits entries so no item exceeds the limit', () => {
    const entries = Array.from({ length: 500 }, (_, i) => ({ from: `term${i}`, to: `spoken ${i}` }));
    const { items } = packForStorage(entries, 1000);
    expect(items.length).toBeGreaterThan(1);
    expect(items.every((it) => new TextEncoder().encode(JSON.stringify(it)).length <= 1000)).toBe(true);
    expect(items.flat()).toEqual(entries);
  });
});
