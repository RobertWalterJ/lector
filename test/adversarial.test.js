// SPDX-License-Identifier: GPL-3.0-or-later
// Found by adversarial testing after 0.9.1: late events from the Android service, and cuts in the middle of a character.
import { describe, it, expect } from 'vitest';
import { NativeReader, STATES } from '../mobile/web/lib/native-reader.js';
import { buildDocument } from '../src/playback/document-model.js';
import { splitToLimit } from '../src/playback/chunker.js';

const longDoc = (n) => buildDocument(Array.from({ length: n }, (_, i) => ({ id: i + 1, type: 'paragraph', text: `Sentence number ${i}.` })));

class FakePlugin {
  calls = [];
  listeners = new Map();
  addListener(name, fn) { this.listeners.set(name, fn); return Promise.resolve({ remove() {} }); }
  fire(name, data) { this.listeners.get(name)?.(data); }
  async load(o) { this.calls.push(['load', o]); }
  async play() { this.calls.push(['play']); }
  async pause() { this.calls.push(['pause']); }
  async seek(o) { this.calls.push(['seek', o]); }
  async setRate() {}
  async setVoice() {}
  async stop() { this.calls.push(['stop']); }
  async state() { return { state: 'idle', index: 0 }; }
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const start = async (doc, at = 0) => {
  const plugin = new FakePlugin();
  const r = new NativeReader(plugin);
  const log = { finished: 0, states: [] };
  r.on('finished', () => log.finished++);
  r.on('state', (s) => log.states.push(s));
  r.setDocument(doc, at);
  r.play();
  await tick();
  plugin.fire('sentence', { index: at, audible: true });
  return { plugin, r, log };
};

describe('late events from the service after the app has let go of a queue', () => {
  it('a sentence event from the old document does not move the new one', async () => {
    const { plugin, r } = await start(longDoc(100), 50);
    expect(r.state).toBe(STATES.PLAYING);
    r.setDocument(longDoc(100), 10);
    plugin.fire('sentence', { index: 51, audible: true });
    plugin.fire('word', { index: 51, start: 0, end: 4 });
    expect(r.index).toBe(10);
  });

  it('a late "ended" from the old document does not finish the new one', async () => {
    const { plugin, r, log } = await start(longDoc(5), 4);
    r.setDocument(longDoc(30), 3);
    plugin.fire('state', { state: 'ended' });
    expect(log.finished).toBe(0);
    expect(r.index).toBe(3);
  });

  it('a late "playing" after Stop does not put the screen back to playing over silence', async () => {
    const { plugin, r } = await start(longDoc(5), 1);
    r.stop();
    expect(r.state).toBe(STATES.IDLE);
    plugin.fire('state', { state: 'playing' });
    plugin.fire('state', { state: 'paused' });
    expect(r.state).toBe(STATES.IDLE);
  });

  it('the "stopped" that answers our own stop does not undo a play issued right after it', async () => {
    const { plugin, r } = await start(longDoc(5), 1);
    r.stop();
    r.play();
    expect(r.state).toBe(STATES.PREPARING);
    plugin.fire('state', { state: 'stopped' }); // arrives before the new load has come back
    expect(r.state).toBe(STATES.PREPARING);
    await tick();
    plugin.fire('sentence', { index: 1, audible: true });
    expect(r.state).toBe(STATES.PLAYING);
  });

  it('a "stopped" while reading (the service died) still ends reading', async () => {
    const { plugin, r } = await start(longDoc(5), 1);
    plugin.fire('state', { state: 'stopped' });
    expect(r.state).toBe(STATES.IDLE);
  });
});

describe('cutting a very long unbroken run', () => {
  it('never splits an emoji sequence or a surrogate pair', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
    const text = family.repeat(30);
    for (const limit of [3, 5, 7, 11, 13]) {
      const parts = splitToLimit(text, limit);
      expect(parts.join('')).toBe(text);
      for (const p of parts) {
        expect(p).not.toMatch(/[\ud800-\udbff]$/);
        expect(p).not.toMatch(/^[\udc00-\udfff]/);
      }
    }
  });
  it('keeps a combining mark with its letter', () => {
    const parts = splitToLimit('a'.repeat(9) + 'e\u0301' + 'b'.repeat(9), 10);
    expect(parts.join('')).toBe('a'.repeat(9) + 'e\u0301' + 'b'.repeat(9));
    expect(parts.every((p) => !/^\u0301/.test(p))).toBe(true);
  });
});

import { openDocument, decodeText } from '../src/documents/index.js';

describe('text files in the encodings real people have', () => {
  const body = 'Café société. Le garçon a dit: « Bonjour. » Ça va très bien.\nSecond line here.';
  const u16le = (s, bom = true) => { const b = new Uint8Array((s.length + (bom ? 1 : 0)) * 2); let o = 0; if (bom) { b[o++] = 0xff; b[o++] = 0xfe; } for (const c of s) { const k = c.charCodeAt(0); b[o++] = k & 255; b[o++] = k >> 8; } return b; };
  const u16be = (s) => { const b = new Uint8Array(s.length * 2 + 2); b[0] = 0xfe; b[1] = 0xff; let o = 2; for (const c of s) { const k = c.charCodeAt(0); b[o++] = k >> 8; b[o++] = k & 255; } return b; };
  const cp1252 = (s) => Uint8Array.from([...s].map((c) => (c === '«' ? 0xab : c === '»' ? 0xbb : c.charCodeAt(0) & 255)));
  const text = async (bytes) => (await openDocument(bytes, { name: 'a.txt' })).blocks.map((b) => b.text).join('\n');

  it('reads UTF-16 with a byte order mark (Windows Notepad), either way round', async () => {
    expect(await text(u16le(body))).toContain('Café société');
    expect(await text(u16be(body))).toContain('Café société');
  });
  it('reads UTF-16 with no byte order mark', async () => {
    expect(await text(u16le(body, false))).toContain('Café société');
  });
  it('reads Windows-1252 text instead of showing broken characters', async () => {
    const t = await text(cp1252(body));
    expect(t).toContain('Café société');
    expect(t).toContain('« Bonjour. »');
    expect(t).not.toContain('\ufffd');
  });
  it('still reads UTF-8 with and without a byte order mark, and still refuses real binary', async () => {
    const enc = new TextEncoder().encode(body);
    expect(await text(enc)).toContain('Café');
    expect(await text(Uint8Array.from([0xef, 0xbb, 0xbf, ...enc]))).toContain('Café');
    expect(decodeText(new Uint8Array([0x68, 0x69]))).toBe('hi');
    await expect(openDocument(Uint8Array.from({ length: 2000 }, (_, i) => (i % 7 === 0 ? 0 : i % 251)), { name: 'a.txt' })).rejects.toMatchObject({ code: 'unsupported' });
  });
  it('a text file that merely mentions %PDF is not taken for a PDF', async () => {
    expect(await text(new TextEncoder().encode('The header of a file begins %PDF and then a version number. Nothing more here.'))).toContain('header');
  });
});

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';

describe('restoring a backup keeps every readable item', () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const backup = (history) => new Blob([JSON.stringify({ app: 'lector', format: 1, prefs: null, history, notes: [] })]);
  const row = (n, openedAt) => ({ id: `text:${n}`, kind: 'text', title: `Item ${n}`, blocks: [{ id: 0, type: 'paragraph', text: `Text ${n}.` }], position: 0, sentences: 1, addedAt: openedAt, openedAt });
  const DAY = 86_400_000;

  it('keeps old items and more than 30 items; a second import adds nothing', async () => {
    const { importBackup } = await import('../mobile/web/lib/backup.js');
    const { createHistory } = await import('../mobile/web/lib/history.js');
    const idb = new IDBFactory();
    const now = Date.now();
    const rows = [...Array.from({ length: 44 }, (_, i) => row(i, now - (i + 1) * 60_000)), row(99, now - 90 * DAY)];
    const first = await importBackup(backup(rows), { idb, storage: mem(), now });
    expect(first.history).toMatchObject({ added: 45, skipped: 0 });
    expect(await createHistory(idb).list()).toHaveLength(45);
    const again = await importBackup(backup(rows), { idb, storage: mem(), now });
    expect(again.history).toMatchObject({ added: 0, updated: 0 });
  });

  it('counts only rows that cannot be read as skipped', async () => {
    const { importBackup } = await import('../mobile/web/lib/backup.js');
    const r = await importBackup(backup([row(1, Date.now()), { id: 'x', blocks: [] }, null]), { idb: new IDBFactory(), storage: mem() });
    expect(r.history).toMatchObject({ added: 1, skipped: 2 });
  });
});

import { textBlocks, blocksFromText } from '../src/extractor/blocks.js';

describe('pasted text', () => {
  it('keeps all of one enormous line instead of cutting it at 200 000 characters', () => {
    const line = 'A sentence that is of a fairly ordinary length. '.repeat(20_000); // about 960 000 characters, no line break
    const r = textBlocks(line);
    expect(r.truncated).toBe(false);
    expect(r.blocks.length).toBeGreaterThan(40);
    expect(r.blocks.every((b) => b.text.length <= 20_000)).toBe(true);
    expect(r.blocks.map((b) => b.text).join(' ').length).toBeGreaterThan(line.length - 100);
  });
  it('says so when text is beyond the size limit, and keeps the beginning', () => {
    const r = textBlocks('Another ordinary sentence here. '.repeat(100_000)); // 3.2 million characters
    expect(r.truncated).toBe(true);
    expect(r.blocks[0].text.startsWith('Another ordinary')).toBe(true);
  });
  it('a long unbroken run is cut without splitting an emoji pair', () => {
    const r = textBlocks('\u{1F389}'.repeat(30_000));
    for (const b of r.blocks) expect(b.text).not.toMatch(/[\ud800-\udbff]$|^[\udc00-\udfff]/);
  });
  it('whitespace-only and invisible-only text gives no blocks, ordinary text is unchanged', () => {
    expect(blocksFromText(' \n\t\u200b\u00ad \n')).toEqual([]);
    expect(blocksFromText('One.\n\nTwo.').map((b) => b.text)).toEqual(['One.', 'Two.']);
    expect(textBlocks('...').blocks).toHaveLength(1);
  });
});

import { splitSentences } from '../src/playback/sentences.js';

describe('sentence splitting in the wild', () => {
  const split = (t) => splitSentences(t).map((s) => t.slice(s.start, s.end));
  it('leaves speech tags as they were, so saved reading places in a novel do not move', () => {
    expect(split('"Stop!" she said. Then left.')).toEqual(['"Stop!"', 'she said.', 'Then left.']);
  });
  it('does not cut a web address at its question mark', () => {
    expect(split('Visit https://a.com/x?y=1&z=2 now. Done.')).toEqual(['Visit https://a.com/x?y=1&z=2 now.', 'Done.']);
  });
  it('still splits ordinary sentences, CJK and Arabic', () => {
    expect(split('Really? Yes. Fine! OK?')).toEqual(['Really?', 'Yes.', 'Fine!', 'OK?']);
    expect(split('日本語です。次の文。')).toEqual(['日本語です。', '次の文。']);
    expect(split('مرحبا. كيف حالك؟ جيد.')).toHaveLength(3);
  });
});

describe('one huge word', () => {
  it('pasted text with no spaces is broken into speakable words, as a file would be', () => {
    const r = textBlocks('x'.repeat(5_000));
    expect(r.blocks.flatMap((b) => b.text.split(' ')).every((w) => w.length <= 200)).toBe(true);
  });
});

import { createUpdater } from '../mobile/web/lib/updates.js';

describe('an update check that never answers', () => {
  it('ends with a plain message and leaves the updater free for the next try', async () => {
    const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
    let calls = 0;
    const plugin = { check: () => { calls++; return calls === 1 ? new Promise(() => {}) : Promise.resolve({ available: false }); }, addListener: async () => ({ remove() {} }), hasToken: async () => ({ has: true }) };
    const u = createUpdater({ plugin, storage: mem(), checkTimeoutMs: 20 });
    expect(await u.check()).toBeNull();
    expect(u.state().busy).toBe('');
    expect(u.state().error).toMatch(/reach GitHub/);
    expect(await u.check()).toBeNull();
    expect(calls).toBe(2);
    expect(u.state().error).toBe('');
  });
});

import { findInDocument } from '../mobile/web/lib/search.js';

describe('search in a document', () => {
  const doc = buildDocument([{ id: 0, type: 'paragraph', text: 'The \uFB01nest caf\u00e9 in town (really) costs 5+5.' }]);
  it('finds a word set in a ligature, and treats punctuation as plain text', () => {
    expect(findInDocument(doc, 'finest')).toHaveLength(1);
    expect(findInDocument(doc, 'cafe')).toHaveLength(1);
    expect(findInDocument(doc, '(really)')).toHaveLength(1);
    expect(findInDocument(doc, '5+5')).toHaveLength(1);
    expect(findInDocument(doc, '.*')).toHaveLength(0);
  });
});
