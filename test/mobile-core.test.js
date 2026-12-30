// Lector 0.4 core modules (mobile/web/lib): document cache, notes, backup, academic mode, search.
import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect } from 'vitest';
import { createDocCache, sizeOf } from '../mobile/web/lib/doc-cache.js';
import { createNotes } from '../mobile/web/lib/notes.js';
import { exportBackup, importBackup, BackupError } from '../mobile/web/lib/backup.js';
import { academicRules, academicEntries } from '../mobile/web/lib/academic.js';
import { findInDocument } from '../mobile/web/lib/search.js';
import { createHistory } from '../mobile/web/lib/history.js';
import { PREFS_KEY } from '../mobile/web/lib/prefs.js';
import { applyPronunciations, mapToOriginal, compileRules } from '../src/pronunciation/dictionary.js';
import { buildDocument } from '../src/playback/document-model.js';
import general from '../src/pronunciation/packs/general.json';
import academicPack from '../src/pronunciation/packs/academic-citations.json';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
const blocks = (...texts) => texts.map((text, id) => ({ id, type: 'p', text }));

describe('document cache', () => {
  it('keys by SHA-256 of the bytes', async () => {
    const c = createDocCache(new IDBFactory());
    expect(await c.keyFor(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const view = new Uint8Array([0, 1, 2, 3, 4]).subarray(1, 4);
    expect(await c.keyFor(view)).toBe(await c.keyFor(new Uint8Array([1, 2, 3])));
  });
  it('stores and returns a document, null when absent', async () => {
    const c = createDocCache(new IDBFactory());
    const doc = { title: 'T', blocks: blocks('One.', 'Two.'), headings: [] };
    expect(await c.get('k')).toBeNull();
    expect(await c.put('k', doc)).toBe(true);
    expect(await c.get('k')).toEqual(doc);
  });
  it('evicts the least recently used past the cap', async () => {
    const big = (n) => ({ blocks: blocks('x'.repeat(n)) });
    const one = sizeOf(big(1000));
    const c = createDocCache(new IDBFactory(), { maxBytes: one * 2.5 });
    await c.put('a', big(1000), 1);
    await c.put('b', big(1000), 2);
    await c.get('a', 3); // a is now newer than b
    await c.put('c', big(1000), 4);
    expect(await c.get('b')).toBeNull();
    expect(await c.get('a')).not.toBeNull();
    expect(await c.get('c')).not.toBeNull();
    expect((await c.stats()).count).toBe(2);
  });
  it('does not keep a document bigger than the whole cap', async () => {
    const c = createDocCache(new IDBFactory(), { maxBytes: 100 });
    expect(await c.put('x', { blocks: blocks('y'.repeat(500)) })).toBe(false);
    expect(await c.get('x')).toBeNull();
  });
});

describe('notes', () => {
  it('keeps bookmarks and highlights per item, in reading order', async () => {
    const n = createNotes(new IDBFactory());
    await n.addHighlight('a', { start: 5, end: 12, text: 'a phrase', note: 'check this', sentence: 7 });
    await n.addBookmark('a', { sentence: 2, label: 'Methods' });
    await n.addBookmark('b', { sentence: 1, label: 'Other item' });
    const list = await n.list('a');
    expect(list.map((x) => x.type)).toEqual(['bookmark', 'highlight']);
    expect(await n.list('b')).toHaveLength(1);
    await n.remove(list[0].id);
    expect(await n.list('a')).toHaveLength(1);
  });
  it('exports markdown without em dashes', async () => {
    const n = createNotes(new IDBFactory());
    await n.addBookmark('a', { sentence: 0, label: 'Start — intro' });
    await n.addBookmark('a', { sentence: 4, label: '' });
    await n.addHighlight('a', { start: 0, end: 3, text: 'Line one\nline two', note: 'why — because', sentence: 9 });
    const md = await n.exportMarkdown('a', 'My — Paper');
    expect(md.startsWith('# My, Paper\n')).toBe(true);
    expect(md).toContain('## Bookmarks');
    expect(md).toContain('- Start, intro');
    expect(md).toContain('- Sentence 5');
    expect(md).toContain('> Line one\n> line two\n\nwhy, because');
    expect(md).not.toMatch(/—/);
    expect(await n.exportMarkdown('none', 'Empty')).toContain('No bookmarks or highlights yet.');
  });
});

describe('backup', () => {
  const setup = async () => {
    const idb = new IDBFactory();
    const storage = memStorage();
    const history = createHistory(idb);
    return { idb, storage, history, notes: createNotes(idb) };
  };
  it('round-trips history, positions, prefs and notes', async () => {
    const a = await setup();
    const id = await a.history.save({ kind: 'text', title: 'Memo', blocks: blocks('Hello there.'), position: 3, sentences: 10 });
    await a.notes.addBookmark(id, { sentence: 3, label: 'Here' });
    a.storage.setItem(PREFS_KEY, JSON.stringify({ speed: 1.5 }));
    const blob = await exportBackup(a);
    const b = await setup();
    const r = await importBackup(blob, b);
    expect(r).toMatchObject({ prefs: true, history: { added: 1 }, notes: { added: 1 } });
    const got = await b.history.get(id);
    expect(got.position).toBe(3);
    expect(got.blocks[0].text).toBe('Hello there.');
    expect(await b.notes.list(id)).toHaveLength(1);
    expect(JSON.parse(b.storage.getItem(PREFS_KEY)).speed).toBe(1.5);
  });
  it('merges rather than wipes, and keeps the more recently opened copy', async () => {
    const a = await setup();
    const id = await a.history.save({ kind: 'text', title: 'Old', blocks: blocks('Shared text.'), position: 1 }, 1000);
    const blob = await exportBackup(a);
    const b = await setup();
    await b.history.save({ kind: 'text', title: 'Shared', blocks: blocks('Shared text.'), position: 9 }, 5000);
    const mine = await b.history.save({ kind: 'text', title: 'Mine', blocks: blocks('Only here.') }, 5000);
    const r = await importBackup(blob, b);
    expect(r.history).toEqual({ added: 0, updated: 0, kept: 1, skipped: 0 });
    expect((await b.history.get(id)).position).toBe(9);
    expect(await b.history.get(mine)).not.toBeNull();
  });
  it('rejects other files and unknown versions, and cleans prefs', async () => {
    const d = await setup();
    const blob = (o) => new Blob([typeof o === 'string' ? o : JSON.stringify(o)]);
    await expect(importBackup(blob('nope'), d)).rejects.toMatchObject({ code: 'bad-file' });
    await expect(importBackup(blob({ hello: 1 }), d)).rejects.toBeInstanceOf(BackupError);
    await expect(importBackup(blob({ app: 'lector', format: 2 }), d)).rejects.toMatchObject({ code: 'unknown-version' });
    await importBackup(blob({ app: 'lector', format: 1, prefs: { speed: 99, background: 'bogus' }, history: [{ id: 5 }, { id: 'ok', blocks: [{ id: 0, text: 'x' }, 7] }] }), d);
    const prefs = JSON.parse(d.storage.getItem(PREFS_KEY));
    expect(prefs.speed).toBeLessThanOrEqual(4);
    expect(prefs.background).not.toBe('bogus');
    expect((await d.history.get('ok')).blocks).toHaveLength(1);
    expect((await d.history.list(Date.now())).map((i) => i.id)).toEqual(['ok']);
  });
});

describe('academic mode', () => {
  const layers = [general.entries, academicPack.entries];
  const rules = academicRules({ layers });
  const say = (t) => applyPronunciations(t, rules).text;
  it.each([
    ['As shown (Smith, 2020) it works.', 'As shown it works.'],
    ['Known (Smith et al., 2020; Other, 2019).', 'Known.'],
    ['Known (Smith and Lee, 2020a, p. 4) here.', 'Known here.'],
    ['It holds [12] and [3-5] and [1, 4] too.', 'It holds and and too.'],
    ['Smith (2020) found it.', 'Smith found it.'],
    ['Done(Smith, 2020).', 'Done.'],
    ['Results[12].', 'Results.'],
    ['Plain results (see Figure 3) hold.', 'Plain results hold.'],
    ['Plain results (Table 2).', 'Plain results.'],
    ['Plain (see Figures 2 and 3) hold.', 'Plain hold.'],
    ['Read https://example.org/a/b?c=1 now.', 'Read now.'],
    ['See doi:10.1000/xyz123 for more.', 'See for more.'],
    ['See https://doi.org/10.1000/xyz123.', 'See.'],
  ])('%s', (input, spoken) => expect(say(input)).toBe(spoken));

  it('leaves no double spaces and keeps ordinary brackets and years', () => {
    for (const t of ['a (Smith, 2020) b', 'a [1] b', 'a (Figure 2) b', '(Smith, 2020) b', 'b (Smith, 2020)']) expect(say(t)).not.toMatch(/\s{2}|^\s|\s$|\s[.,]/);
    expect(say('In 2020 the (small) value [x] rose.')).toBe('In 2020 the (small) value [x] rose.');
    expect(say('Built (c. 1850) here.')).toContain('circa 1850');
  });
  it('a sentence that is only a citation becomes empty', () => {
    expect(say('(Smith, 2020)')).toBe('');
    expect(say('[12]')).toBe('');
  });
  it('maps spoken positions back to the displayed text', () => {
    const text = 'As shown (Smith, 2020) it works.';
    const { text: spoken, spans } = applyPronunciations(text, rules);
    expect(spoken).toBe('As shown it works.');
    const at = spoken.indexOf('works');
    expect(mapToOriginal(spans, at).index).toBe(text.indexOf('works'));
    expect(mapToOriginal(spans, spoken.indexOf('it')).index).toBe(text.indexOf('it works'));
  });
  it('options switch parts off', () => {
    const r = academicRules({ brackets: false, urls: false });
    expect(applyPronunciations('a [1] (Smith, 2020) b', r).text).toBe('a [1] b');
    expect(academicEntries({ citations: false, brackets: false, figures: false, urls: false, dois: false })).toEqual([]);
  });
  it('an empty replacement works for any rule layer', () => {
    expect(applyPronunciations('x REMOVE y', compileRules([[{ from: 'REMOVE', to: '' }]])).text).toBe('x y');
  });
});

describe('search in text', () => {
  const doc = buildDocument([
    { id: 0, type: 'heading', level: 1, text: 'Café culture' },
    { id: 1, type: 'p', text: 'The cafe on the corner opens early. Everyone loves the CAFÉ and its coffee, especially in the long, cold, grey months of winter in the north.' },
    { id: 2, type: 'p', text: 'Nothing here.' },
  ]);
  it('finds ignoring case and accents, in reading order', () => {
    const r = findInDocument(doc, 'cafe');
    expect(r).toHaveLength(3);
    expect(r.map((m) => m.sentenceIndex)).toEqual([...r.map((m) => m.sentenceIndex)].sort((a, b) => a - b));
    const m = r[2];
    expect(doc.sentences[m.sentenceIndex].text.slice(m.start, m.end)).toBe('CAFÉ');
    expect(doc.blocks[m.blockIndex].text.slice(m.blockStart, m.blockEnd)).toBe('CAFÉ');
  });
  it('finds with an accented query and across whitespace', () => {
    expect(findInDocument(doc, 'CAFÉ')).toHaveLength(3);
    expect(findInDocument(doc, 'the   corner')).toHaveLength(1);
  });
  it('snippets are about 60 characters and include the match', () => {
    for (const m of findInDocument(doc, 'cafe')) {
      expect(m.snippet.length).toBeLessThanOrEqual(64);
      expect(m.snippet.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')).toContain('cafe');
    }
  });
  it('returns nothing for an empty or absent query', () => {
    expect(findInDocument(doc, '')).toEqual([]);
    expect(findInDocument(doc, 'zebra')).toEqual([]);
  });
});
