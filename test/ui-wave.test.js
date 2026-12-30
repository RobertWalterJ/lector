// @vitest-environment jsdom
// The 0.7 screens: voices, the share sheet, book pages (matching), free books, shelves and the covers grid.
// Everything here runs without the phone: the plugins are not touched.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupVoices, installErrorCopy, sizeLabel, openVoicesSheet } from '../mobile/web/ui/voices-sheet.js';
import { previewModel, creditLine, drawQuotePreview } from '../mobile/web/ui/quote-preview.js';
import { durationLabel, textWithSource, loadLook, openShareSheet } from '../mobile/web/ui/share-sheet.js';
import { indexSection, matchSentences, sentenceAtPos } from '../mobile/web/ui/book-pane.js';
import { ocrBookPages, fitSide, COMIC_MAX_SIDE } from '../mobile/web/lib/comic-ocr.js';
import { BOOK_EXTENSIONS, ACCEPT } from '../mobile/web/ui/add-sheet.js';
import { BOOK_EXTENSIONS as LIB_BOOK_EXTENSIONS } from '../mobile/web/lib/book.js';
import { createLibrary } from '../mobile/web/ui/library.js';
import { openShelfPicker, openShelfEditor } from '../mobile/web/ui/shelf-sheets.js';
import { openProgressSheet } from '../mobile/web/ui/progress-sheet.js';


beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="sheet-root"></div>';
  localStorage.clear();
  globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
});

describe('voices screen', () => {
  const list = [
    { id: 'neural:kokoro:af_heart', name: 'Heart', engine: 'neural', lang: 'en-US', installed: false, sizeMB: 99, pack: 'kokoro' },
    { id: 'neural:kokoro:am_adam', name: 'Adam', engine: 'neural', lang: 'en-US', installed: false, sizeMB: 99, pack: 'kokoro' },
    { id: 'system:en-us-x-tpd', name: 'en-us-x-tpd-local', engine: 'system', lang: 'en-US', installed: true },
    { id: 'system:en-gb-x-gbb', name: 'en-gb-x-gbb-local', engine: 'system', lang: 'en-GB', installed: true },
    { id: 'system:fr-fr-x-vlf', name: 'fr-fr-x-vlf-local', engine: 'system', lang: 'fr-FR', installed: true },
  ];
  it('separates natural from phone voices and hides other languages until asked', () => {
    const g = groupVoices(list, { phoneLanguage: 'en-CA' });
    expect(g.neural.map((v) => v.name)).toEqual(['Heart', 'Adam']);
    expect(g.system).toHaveLength(2);
    expect(g.hiddenSystem).toBe(1);
    expect(groupVoices(list, { phoneLanguage: 'en-CA', showAll: true }).system).toHaveLength(3);
  });
  it('lists Supertonic first, then Piper, with Kokoro in its own slower list', () => {
    const v = (id, quality) => ({ id, name: id, engine: 'neural', quality });
    const g = groupVoices([v('k', 'natural'), v('p', 'good'), v('s', 'studio'), v('p2', 'good'), v('s2', 'studio')]);
    expect(g.neural.map((x) => x.id)).toEqual(['s', 's2', 'p', 'p2']);
    expect(g.slow.map((x) => x.id)).toEqual(['k']);
  });
  it('gives code-like phone voices a readable name', () => {
    const g = groupVoices(list, { phoneLanguage: 'en' });
    expect(g.system[0].label).toMatch(/English/);
    expect(g.system.every((v) => !/x-/.test(v.label))).toBe(true);
  });
  it('writes sizes and errors in plain words', () => {
    expect(sizeLabel(99)).toBe('99 MB');
    expect(sizeLabel(1200)).toBe('1.2 GB');
    expect(sizeLabel(0)).toBe('');
    expect(installErrorCopy('storage')).toMatch(/room/);
    expect(installErrorCopy('http-503')).toMatch(/503/);
    expect(installErrorCopy('whatever')).toMatch(/couldn't be downloaded/);
  });
  it('downloads with progress, then offers Use, a sample and Remove', async () => {
    const handlers = new Set();
    let finish;
    const c = {
      voices: async () => list.map((v) => ({ ...v })),
      installVoice: () => new Promise((res) => { finish = res; }),
      cancelVoiceInstall: async () => {},
      removeVoice: async () => {},
      on: (e, fn) => { handlers.add(fn); return () => handlers.delete(fn); },
    };
    const picked = [];
    openVoicesSheet({ controller: c, getVoiceId: () => 'system:default', onSelect: (id) => picked.push(id), onSample: async () => {}, say: () => {} });
    await vi.waitFor(() => expect(document.querySelector('.voice2')).toBeTruthy());
    const dl = document.querySelector('.voice2 .voice2-btn');
    expect(dl.textContent).toMatch(/Download 99 MB/);
    expect(dl.querySelector('svg path[d*="m7 10 5 5 5-5"]')).toBeTruthy(); // a down arrow, not an upload one
    expect(document.querySelector('.voice2 .voice2-actions .voice2-note').textContent).toMatch(/99 MB download.*hear a sample once it is on this phone/i);
    dl.click();
    await vi.waitFor(() => expect(document.querySelector('.prog-track')).toBeTruthy());
    for (const fn of handlers) fn({ pack: 'kokoro', phase: 'download', fraction: 0.5 });
    expect(document.querySelector('.prog-label').textContent).toBe('Downloading 50%');
    finish();
    await vi.waitFor(() => expect(document.querySelector('.voice2-remove')).toBeTruthy());
    const use = [...document.querySelectorAll('.voice2 .btn-secondary')].find((b) => /Use this voice/.test(b.textContent));
    use.click();
    expect(picked).toEqual(['neural:kokoro:af_heart']);
  });
});

describe('share a passage: preview and copy', () => {
  it('lays the card out the way the phone will', () => {
    const m = previewModel({ quote: 'It was the best of times, it was the worst of times.', template: 'night', aspect: 'story', title: 'A Tale', author: 'Dickens' });
    expect(m.size).toEqual({ width: 1080, height: 1920 });
    expect(m.template).toBe('night');
    expect(m.text.startsWith('“It was')).toBe(true);
    expect(m.fontPx).toBeGreaterThan(20);
  });
  it('falls back for a template or size it does not know', () => {
    const m = previewModel({ quote: 'Hi.', template: 'neon', aspect: 'tall' });
    expect(m.template).toBe('lamp');
    expect(m.aspect).toBe('square');
  });
  it('cuts a long quote and says so', () => {
    const quote = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
    const m = previewModel({ quote });
    expect(m.truncated).toBe(true);
    expect(m.text.endsWith('…”')).toBe(true);
  });
  it('draws without parsing markup', () => {
    const host = document.createElement('div');
    drawQuotePreview(host, { quote: '<img src=x onerror=alert(1)>', title: '<b>t</b>' }, 240);
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('b')).toBeNull();
    expect(host.style.width).toBe('240px');
  });
  it('credits the author, source and page', () => {
    expect(creditLine({ author: 'Austen', page: '12' })).toBe('Austen · p. 12');
    expect(creditLine({})).toBe('');
  });
  it('words durations and the text share', () => {
    expect(durationLabel(14_000)).toBe('about 14 seconds');
    expect(durationLabel(150_000)).toBe('about 3 minutes');
    expect(textWithSource('Call me Ishmael.', { title: 'Moby-Dick', author: 'Melville', page: '1' })).toBe('“Call me Ishmael.”\n\nMoby-Dick, Melville, p. 1\nRead with Lector');
    expect(textWithSource('Hi.')).toBe('“Hi.”\nRead with Lector');
  });
  it('remembers the look, and ignores a bad stored value', () => {
    expect(loadLook()).toEqual({ template: 'lamp', aspect: 'square' });
    localStorage.setItem('lector-share-look', JSON.stringify({ template: 'paper', aspect: 'wide' }));
    expect(loadLook()).toEqual({ template: 'paper', aspect: 'wide' });
    localStorage.setItem('lector-share-look', '{nope');
    expect(loadLook()).toEqual({ template: 'lamp', aspect: 'square' });
  });
  it('makes each kind from the sheet, and turns phone-only kinds off without the phone', () => {
    const made = [];
    const sentences = ['One.', 'Two.', 'Three.'].map((text) => ({ text }));
    openShareSheet({ sentences, start: 1, exportsOn: false, rate: 1, title: 'T', onMake: (k, o) => made.push([k, o]) });
    expect(document.querySelector('[data-make="card"]').disabled).toBe(true);
    expect(document.querySelector('[data-make="video"]').disabled).toBe(true);
    document.querySelector('[data-make="text"]').click();
    expect(made[0][0]).toBe('text');
    expect(made[0][1]).toMatchObject({ start: 1, end: 1, template: 'lamp', aspect: 'square' });
    document.body.innerHTML = '<div id="sheet-root"></div>';
    openShareSheet({ sentences, start: 0, exportsOn: true, rate: 1, title: 'T', onMake: (k) => made.push([k]) });
    expect(document.querySelector('[data-make="audio"]').disabled).toBe(false);
  });
});

describe('book pages: finding sentences in a chapter', () => {
  const chapter = (html) => new DOMParser().parseFromString(`<html><head><title>x</title></head><body>${html}</body></html>`, 'text/html');
  it('indexes visible text, spaces removed, skipping head and scripts', () => {
    const idx = indexSection(chapter('<p>Hello  <i>big</i> world.</p><script>var a = 1;</script>'));
    expect(idx.stripped).toBe('Hellobigworld.');
    expect(idx.node).toHaveLength(idx.stripped.length);
  });
  it('matches sentences in order, so a repeated line finds its own turn', () => {
    const idx = indexSection(chapter('<p>No. Yes. No. Maybe.</p>'));
    const m = matchSentences(idx.stripped, ['No.', 'Yes.', 'No.', 'Maybe.']);
    expect(m.map((x) => x.s)).toEqual([0, 3, 7, 10]);
  });
  it('leaves a sentence it cannot find as null and carries on', () => {
    const idx = indexSection(chapter('<p>Alpha beta. Gamma delta.</p>'));
    const m = matchSentences(idx.stripped, ['Alpha beta.', 'Not here at all.', 'Gamma delta.']);
    expect(m[1]).toBeNull();
    expect(m[2]).not.toBeNull();
  });
  it('finds the sentence at a position, skipping gaps', () => {
    const entries = [{ s: 0, e: 5 }, null, { s: 5, e: 9 }, { s: 9, e: 14 }];
    expect(sentenceAtPos(entries, 0)).toBe(0);
    expect(sentenceAtPos(entries, 5)).toBe(2);
    expect(sentenceAtPos(entries, 13)).toBe(3);
    expect(sentenceAtPos(entries, 99)).toBe(-1);
  });
});

describe('reading a comic: the words in its pictures', () => {
  const page = (text) => ({ load: async () => text, unload: vi.fn() });
  const result = (text) => ({ width: 1000, height: 1400, blocks: [{ text, confidence: 0.95, box: { x: 0, y: 0, w: 100, h: 20 } }] });
  it('reads every page in order and lets each picture go', async () => {
    const sections = [page('a'), page('b')];
    const seen = [];
    const r = await ocrBookPages({ sections, recognize: async ({ base64 }) => { seen.push(base64); return result(`Words on ${base64}.`); }, toBase64: async (s) => s });
    expect(seen).toEqual(['a', 'b']);
    expect(r.cancelled).toBe(false);
    expect(r.failed).toEqual([]);
    expect(sections.every((s) => s.unload.mock.calls.length === 1)).toBe(true);
  });
  it('keeps going when one page fails, and says which', async () => {
    const sections = [page('a'), page('boom'), page('c')];
    const r = await ocrBookPages({ sections, recognize: async ({ base64 }) => { if (base64 === 'boom') throw new Error('x'); return result('Fine.'); }, toBase64: async (s) => s });
    expect(r.failed).toEqual([2]);
  });
  it('stops when asked', async () => {
    const signal = { aborted: false };
    const r = await ocrBookPages({ sections: [page('a'), page('b')], signal, recognize: async () => { signal.aborted = true; return result('One.'); }, toBase64: async (s) => s, onProgress: () => {} });
    expect(r.cancelled).toBe(true);
  });
  it('shrinks big pictures to fit', () => {
    expect(fitSide(4800, 2400)).toEqual({ w: COMIC_MAX_SIDE, h: COMIC_MAX_SIDE / 2 });
    expect(fitSide(800, 600)).toEqual({ w: 800, h: 600 });
  });
});

describe('what the Add sheet accepts', () => {
  it('only offers book types the reader opens', () => {
    for (const e of BOOK_EXTENSIONS) expect(LIB_BOOK_EXTENSIONS).toContain(e);
    for (const e of ['epub', 'mobi', 'azw3', 'fb2', 'cbz']) expect(ACCEPT).toContain(`.${e}`);
  });
});

describe('library shelves and covers', () => {
  const items = [
    { id: 'a', kind: 'document', title: 'Alpha', source: 'EPUB', openedAt: 3, position: 4, progress: 4 / 9, sentences: 10, author: 'Ann', cover: '' },
    { id: 'b', kind: 'document', title: 'Beta', source: 'EPUB', openedAt: 2, position: 9, sentences: 10, author: 'Bo', cover: 'data:image/jpeg;base64,AAAA' },
    { id: 'c', kind: 'text', title: 'Gamma', source: '', openedAt: 1, position: 0, sentences: 3 },
  ];
  const make = (extra = {}) => {
    const cb = { onOpen: vi.fn(), onRemove: vi.fn(), onAdd: vi.fn(), onSettings: vi.fn(), onSort: vi.fn(), onMini: {}, onShelve: vi.fn(), onNewShelf: vi.fn(), onManageShelf: vi.fn(), ...extra };
    const lib = createLibrary(cb);
    document.getElementById('app').append(lib.el);
    lib.refresh(items);
    return { lib, cb };
  };
  const titles = (lib) => [...lib.el.querySelectorAll('.lib-title, .card-title')].map((e) => e.textContent);
  it('filters by shelf and by reading state', () => {
    const { lib } = make();
    lib.setShelves({ collections: [{ id: 's1', name: 'Train', color: 'teal' }], records: [{ itemKey: 'a', collections: ['s1'], state: 'reading' }, { itemKey: 'b', collections: [], state: 'finished' }] });
    expect(titles(lib)).toEqual(['Alpha', 'Beta', 'Gamma']);
    const opt = (name) => [...lib.el.querySelectorAll('[role="option"]')].find((b) => b.textContent === name);
    opt('Train').click();
    expect(titles(lib)).toEqual(['Alpha']);
    expect(opt('Train').getAttribute('aria-selected')).toBe('true');
    expect(opt('All').getAttribute('aria-selected')).toBe('false');
    // type and shelf are one choice: Books drops the shelf
    opt('Books').click();
    expect(lib.selection).toMatchObject({ scope: 'books', shelf: '' });
    opt('Train').click();
    lib.el.querySelector('.fbar-filter').click();
    [...document.querySelectorAll('[role="menuitemradio"]')].find((b) => /Finished/.test(b.textContent)).click();
    expect(titles(lib)).toEqual([]);
    expect(lib.el.querySelector('.tools-count').textContent).toBe('0 items \u00b7 Finished');
    expect(localStorage.getItem('lector-library-filter')).toContain('"state":"finished"');
  });
  const shelved = (lib) => lib.setShelves({
    collections: [{ id: 's1', name: 'Train', color: 'teal' }, { id: 's2', name: 'Someday', color: 'amber' }],
    records: [{ itemKey: 'a', collections: ['s1'], state: 'reading' }, { itemKey: 'b', collections: ['s1'], state: 'finished' }, { itemKey: 'c', collections: ['s1'], state: 'unread' }],
  });
  const opt = (lib, name) => [...lib.el.querySelectorAll('[role="option"]')].find((b) => b.textContent === name);
  it('has one filter row: a listbox, a new-shelf button and a reading-state button', () => {
    const { lib } = make();
    shelved(lib);
    expect(lib.el.querySelectorAll('[role="listbox"]')).toHaveLength(1);
    expect([...lib.el.querySelectorAll('[role="option"]')].map((b) => b.textContent)).toEqual(['All', 'Papers', 'Books', 'Shelves', 'Train', 'Someday']);
    expect(lib.el.querySelector('.fchip-new').getAttribute('aria-label')).toBe('New shelf');
    expect(lib.el.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
    expect(lib.el.querySelector('.fbar-dot').hidden).toBe(true);
  });
  it('shows a card for each shelf with its counts, and opens one', () => {
    const { lib } = make();
    shelved(lib);
    opt(lib, 'Shelves').click();
    const cards = [...lib.el.querySelectorAll('.shelf-card')];
    expect(cards).toHaveLength(3); // two shelves and the New shelf card
    expect(cards[0].getAttribute('aria-label')).toBe('Train, 3 items \u00b7 1 not started');
    expect(cards[1].getAttribute('aria-label')).toBe('Someday, Empty');
    expect(lib.el.querySelectorAll('.shelf-card .fan-tile')).toHaveLength(3);
    cards[0].click();
    expect(lib.selection).toMatchObject({ scope: 'shelf', shelf: 's1' });
    expect(lib.el.querySelector('.shelf-head-name').textContent).toBe('Train');
    expect(titles(lib)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(lib.handleBack()).toBe(true); // Back returns to the overview
    expect(lib.selection.scope).toBe('shelves');
    expect(lib.handleBack()).toBe(true);
    expect(lib.selection.scope).toBe('all');
    expect(lib.handleBack()).toBe(false);
  });
  it('asks for a new shelf from the overview', () => {
    const { lib, cb } = make();
    shelved(lib);
    opt(lib, 'Shelves').click();
    lib.el.querySelector('.shelf-new').click();
    expect(cb.onNewShelf).toHaveBeenCalled();
  });
  it('plays a shelf: only the unfinished items, in the order shown, and edits it', () => {
    const onPlayShelf = vi.fn();
    const { lib, cb } = make({ onPlayShelf });
    shelved(lib);
    opt(lib, 'Train').click();
    lib.el.querySelector('.shelf-play').click();
    expect(onPlayShelf).toHaveBeenCalledWith(['a', 'c'], 'Train');
    lib.el.querySelector('.shelf-edit').click();
    expect(cb.onManageShelf).toHaveBeenCalledWith('s1');
  });
  it('says how to fill an empty shelf', () => {
    const { lib } = make();
    shelved(lib);
    opt(lib, 'Someday').click();
    expect(lib.el.querySelector('.empty').textContent).toMatch(/Nothing on this shelf yet\.\s*Use the three-dot menu on any item to add it\./);
    expect(lib.el.querySelector('.shelf-play')).toBeNull();
  });
  it('remembers the choice and drops a shelf that has gone', () => {
    const { lib } = make();
    shelved(lib);
    opt(lib, 'Train').click();
    expect(JSON.parse(localStorage.getItem('lector-library-filter'))).toEqual({ scope: 'shelf', shelf: 's1', state: '' });
    const again = createLibrary({ onOpen: vi.fn(), onRemove: vi.fn(), onAdd: vi.fn(), onSettings: vi.fn(), onSort: vi.fn(), onMini: {}, onShelve: vi.fn() });
    document.getElementById('app').append(again.el);
    again.refresh(items);
    shelved(again);
    expect(again.selection).toMatchObject({ scope: 'shelf', shelf: 's1' });
    again.setShelves({ collections: [{ id: 's2', name: 'Someday', color: 'amber' }], records: [] });
    expect(again.selection.scope).toBe('all');
  });
  it('has a three-dot menu on every row with the item actions', () => {
    const onQueue = vi.fn();
    const onSetState = vi.fn();
    const { lib, cb } = make({ onQueue, onSetState, onUnqueue: vi.fn() });
    shelved(lib);
    const more = lib.el.querySelectorAll('.row-more');
    expect(more).toHaveLength(3);
    expect(more[0].getAttribute('aria-label')).toBe('Actions for Alpha');
    more[0].click();
    const labels = () => [...document.querySelectorAll('.popover-item')].map((b) => b.textContent);
    expect(labels()).toEqual(['Play next', 'Add to end of Up next', 'Add to shelf', 'Mark as finished', 'Remove']);
    [...document.querySelectorAll('.popover-item')].find((b) => /Mark as finished/.test(b.textContent)).click();
    expect(onSetState).toHaveBeenCalledWith(['a'], 'finished');
    lib.el.querySelectorAll('.row-more')[1].click(); // Beta is finished
    expect(labels()).toContain('Mark as not started');
    [...document.querySelectorAll('.popover-item')].find((b) => b.textContent === 'Add to shelf').click();
    expect(cb.onShelve).toHaveBeenCalledWith(['b']);
    lib.el.querySelectorAll('.row-more')[2].click();
    [...document.querySelectorAll('.popover-item')].find((b) => b.textContent === 'Remove').click();
    expect(cb.onRemove).toHaveBeenCalledWith(['c']);
  });
  it('shows Finished on a finished item', () => {
    const { lib } = make();
    lib.setShelves({ collections: [], records: [{ itemKey: 'b', collections: [], state: 'finished' }] });
    expect(lib.el.textContent).toMatch(/Finished/);
  });
  it('switches to covers and remembers it', () => {
    const { lib } = make();
    expect(lib.el.querySelector('.lib-list')).toBeTruthy();
    lib.el.querySelector('.view-btn').click();
    expect(lib.el.querySelector('.lib-grid')).toBeTruthy();
    expect(lib.el.querySelectorAll('.lib-card')).toHaveLength(3);
    expect(lib.el.querySelector('.card-cover').getAttribute('src')).toMatch(/^data:image\/jpeg/);
    expect(localStorage.getItem('lector-library-view')).toBe('grid');
  });
  it('asks for a new shelf, and an empty library reads well without extra buttons', () => {
    const { lib, cb } = make();
    lib.el.querySelector('.fchip-new').click();
    expect(cb.onNewShelf).toHaveBeenCalled();
    lib.refresh([]);
    // First run: a heading that says what Lector is for, and no buttons when no callbacks were given.
    expect(lib.el.querySelector('.empty').textContent).toMatch(/Listen to anything/);
    expect([...lib.el.querySelectorAll('.empty button')]).toHaveLength(0);
  });
});

describe('shelf sheets', () => {
  it('toggles membership and sets a state', async () => {
    const calls = [];
    openShelfPicker({
      count: 2,
      collections: [{ id: 's1', name: 'Favourites', color: 'amber' }],
      membership: () => 'some',
      state: null,
      onToggle: async (id, on) => calls.push(['toggle', id, on]),
      onState: async (s) => calls.push(['state', s]),
      countOf: () => 3,
      onCreate: async (name) => { calls.push(['create', name]); return { id: 's2', name, color: 'blue' }; },
    });
    expect(document.querySelector('.pick-row .action-detail').textContent).toBe('3 items');
    const row = document.querySelector('[role="checkbox"]');
    expect(row.getAttribute('aria-checked')).toBe('mixed');
    row.click();
    await Promise.resolve();
    expect(calls[0]).toEqual(['toggle', 's1', true]);
    [...document.querySelectorAll('[role="radio"]')].find((b) => /Finished/.test(b.textContent)).click();
    await Promise.resolve();
    expect(calls.at(-1)).toEqual(['state', 'finished']);
  });
  it('makes a new shelf from the picker and ticks it', async () => {
    const calls = [];
    openShelfPicker({
      count: 1, collections: [], membership: (id) => (calls.some((c) => c[0] === 'create') && id === 's2' ? 'all' : 'none'), state: null,
      onToggle: async () => {}, onState: async () => {},
      onCreate: async (name) => { calls.push(['create', name]); return { id: 's2', name, color: 'blue' }; },
    });
    document.querySelector('.pick-new button').click();
    const field = document.querySelector('.pick-make input');
    field.value = '  Essays ';
    document.querySelector('.pick-make-btn').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([['create', 'Essays']]);
    const row = document.querySelector('.pick-row');
    expect(row.textContent).toContain('Essays');
    expect(row.getAttribute('aria-checked')).toBe('true');
  });
  it('will not save a shelf with no name', () => {
    const onSave = vi.fn();
    openShelfEditor({ onSave });
    [...document.querySelectorAll('.btn-primary')].find((b) => /Save/.test(b.textContent)).click();
    expect(onSave).not.toHaveBeenCalled();
    const field = document.querySelector('input[type="text"]');
    field.value = '  For   the train ';
    [...document.querySelectorAll('.btn-primary')].find((b) => /Save/.test(b.textContent)).click();
    expect(onSave).toHaveBeenCalledWith('For the train', 'blue');
  });
});

describe('progress sheet', () => {
  it('moves the bar, fails in plain words and cancels once', () => {
    const onCancel = vi.fn();
    const p = openProgressSheet({ title: 'Making it', onCancel });
    p.set(0.5, 'Half way');
    expect(document.querySelector('.prog-fill').style.width).toBe('50%');
    expect(document.querySelector('.prog-label').textContent).toBe('Half way');
    document.querySelector('.prog-track').parentElement.querySelector('.btn').click();
    expect(onCancel).toHaveBeenCalledTimes(1);
    const q = openProgressSheet({ title: 'Again' });
    q.fail('That did not work.');
    expect(document.querySelector('[role="alert"]').textContent).toBe('That did not work.');
    expect(q.closed).toBe(true);
  });
});
