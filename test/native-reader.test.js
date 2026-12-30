// The native reader adapter (mobile/web/lib/native-reader.js): the pure parts and the event wiring,
// against a fake Reader plugin. The Java side is checked on the phone.
import { describe, it, expect } from 'vitest';
import {
  NativeReader, STATES, buildQueue, wordRangeFor, estimateWordTimings, toVoiceId, fromVoiceId,
  isNeuralVoice, progressFraction, readerAvailable, pickController,
} from '../mobile/web/lib/native-reader.js';
import { buildDocument } from '../src/playback/document-model.js';
import { compileRules } from '../src/pronunciation/dictionary.js';

const doc = () => buildDocument([
  { id: 1, type: 'heading', level: 1, text: 'Chapter One' },
  { id: 2, type: 'paragraph', text: 'It was a dark night. The wind blew hard.' },
  { id: 3, type: 'paragraph', text: 'Dr. Who arrived at 5 p.m.' },
]);

class FakePlugin {
  calls = [];
  listeners = new Map();
  addListener(name, fn) {
    this.listeners.set(name, fn);
    return Promise.resolve({ remove: () => this.listeners.delete(name) });
  }
  fire(name, data) { this.listeners.get(name)?.(data); }
  async load(o) { this.calls.push(['load', o]); }
  async play() { this.calls.push(['play']); }
  async pause() { this.calls.push(['pause']); }
  async seek(o) { this.calls.push(['seek', o]); }
  async setRate(o) { this.calls.push(['setRate', o]); }
  async setVoice(o) { this.calls.push(['setVoice', o]); }
  async stop() { this.calls.push(['stop']); }
  async fadeOutAndPause(o) { this.calls.push(['fade', o]); }
  async holdOnEnd(o) { this.calls.push(['holdOnEnd', o]); }
  async state() { return this.snapshot ?? { state: 'idle', index: 0 }; }
  async voices() { return { voices: [{ id: 'neural:kokoro-bella' }] }; }
  names() { return this.calls.map((c) => c[0]); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('voice ids', () => {
  it('keeps neural and system ids, and treats a bare phone voice as a system voice', () => {
    expect(toVoiceId('neural:kokoro-bella')).toBe('neural:kokoro-bella');
    expect(toVoiceId('system:en-us-x-tpf-local')).toBe('system:en-us-x-tpf-local');
    expect(toVoiceId('en-us-x-tpf-local')).toBe('system:en-us-x-tpf-local');
    expect(toVoiceId('')).toBe('system:default');
    expect(toVoiceId(undefined)).toBe('system:default');
  });
  it('turns an id back into what the old code stored', () => {
    expect(fromVoiceId('system:en-us-x-tpf-local')).toBe('en-us-x-tpf-local');
    expect(fromVoiceId('system:default')).toBe('');
    expect(fromVoiceId('neural:piper-alba')).toBe('neural:piper-alba');
    expect(isNeuralVoice('neural:piper-alba')).toBe(true);
    expect(isNeuralVoice('system:x')).toBe(false);
  });
});

describe('the queue sent to the plugin', () => {
  it('sends every sentence in order, with longer pauses between blocks and none inside one', () => {
    const { sentences } = buildQueue(doc(), null, { paragraphPauseMs: 400, headingPauseMs: 300 });
    expect(sentences.map((s) => s.text)).toEqual(['Chapter One', 'It was a dark night.', 'The wind blew hard.', 'Dr. Who arrived at 5 p.m.']);
    expect(sentences.map((s) => s.pauseMs)).toEqual([400, -1, 400, -1]);
  });
  it('sends the spoken text after pronunciation rules, and keeps the spans for mapping words back', () => {
    const rules = compileRules([[{ from: 'Dr.', to: 'Doctor' }]]);
    const { sentences, spans } = buildQueue(doc(), rules);
    expect(sentences[3].text).toBe('Doctor Who arrived at 5 p.m.');
    expect(spans[3].length).toBeGreaterThan(0);
  });
  it('a heading after a paragraph gets at least the heading pause', () => {
    const d = buildDocument([{ id: 1, type: 'paragraph', text: 'One.' }, { id: 2, type: 'heading', level: 2, text: 'Two' }]);
    expect(buildQueue(d, null, { paragraphPauseMs: 100, headingPauseMs: 500 }).sentences[0].pauseMs).toBe(500);
  });
  it('a sentence that is silent after the rules is sent empty, so the index still advances', () => {
    const rules = compileRules([[{ from: '[1]', to: '', loose: true }]]);
    const d = buildDocument([{ id: 1, type: 'paragraph', text: '[1]' }]);
    expect(buildQueue(d, rules).sentences).toEqual([{ text: '', pauseMs: -1 }]);
  });
});

describe('mapping a word back to the written text', () => {
  it('maps plain words to a range in the block', () => {
    const d = doc();
    const s = d.sentences[2]; // "The wind blew hard." starts at 21 in block 2
    const r = wordRangeFor(s, [], { start: 4, end: 8 });
    expect(r).toEqual({ blockId: 2, start: s.start + 4, end: s.start + 8 });
    expect(d.blocks[1].text.slice(r.start, r.end)).toBe('wind');
  });
  it('highlights the whole written span when the spoken word came from a replacement', () => {
    const rules = compileRules([[{ from: 'Dr.', to: 'Doctor' }]]);
    const d = doc();
    const { spans } = buildQueue(d, rules);
    const s = d.sentences[3];
    const r = wordRangeFor(s, spans[3], { start: 0, end: 6 });
    expect(d.blocks[2].text.slice(r.start, r.end)).toBe('Dr.');
  });
  it('returns null for nonsense', () => {
    expect(wordRangeFor(null, [], { start: 0 })).toBeNull();
    expect(wordRangeFor(doc().sentences[0], [], { start: NaN })).toBeNull();
  });
});

describe('estimated word timings', () => {
  it('shares the sentence time by word length, in order, covering the whole time', () => {
    const rows = estimateWordTimings('Go slowly now', 1700);
    expect(rows.map((r) => [r.start, r.end])).toEqual([[0, 2], [3, 9], [10, 13]]);
    expect(rows[0].startMs).toBe(0);
    expect(rows.at(-1).endMs).toBe(1700);
    for (let i = 1; i < rows.length; i++) expect(rows[i].startMs).toBe(rows[i - 1].endMs);
    expect(rows[1].endMs - rows[1].startMs).toBeGreaterThan(rows[0].endMs - rows[0].startMs);
  });
  it('handles empty text and a single word', () => {
    expect(estimateWordTimings('', 1000)).toEqual([]);
    expect(estimateWordTimings('Hi', 500)).toEqual([{ start: 0, end: 2, startMs: 0, endMs: 500 }]);
  });
});

describe('download progress', () => {
  it('is monotonic through the phases and ends at 1', () => {
    const a = progressFraction({ phase: 'download', done: 50, total: 100 });
    const b = progressFraction({ phase: 'download', done: 100, total: 100 });
    const c = progressFraction({ phase: 'verify', done: 1, total: 2 });
    const d = progressFraction({ phase: 'unpack', done: 10, total: -1 });
    expect(a).toBeCloseTo(0.45);
    expect([a, b, c, d].every((v, i, arr) => i === 0 || v >= arr[i - 1])).toBe(true);
    expect(progressFraction({ phase: 'done' })).toBe(1);
    expect(progressFraction({})).toBe(0);
  });
});

describe('choosing the controller', () => {
  const cap = (native, has) => ({ isNativePlatform: () => native, isPluginAvailable: () => has });
  it('uses the native reader only on the phone with the plugin present', () => {
    expect(readerAvailable(cap(true, true))).toBe(true);
    expect(readerAvailable(cap(true, false))).toBe(false);
    expect(readerAvailable(cap(false, true))).toBe(false);
    expect(readerAvailable(undefined)).toBe(false);
    const fallback = () => 'old';
    expect(pickController({ plugin: new FakePlugin(), capacitor: cap(false, false), fallback })).toBe('old');
    expect(pickController({ plugin: new FakePlugin(), capacitor: cap(true, true), fallback })).toBeInstanceOf(NativeReader);
  });
});

describe('NativeReader', () => {
  const make = () => {
    const plugin = new FakePlugin();
    const r = new NativeReader(plugin);
    const d = doc();
    const log = { positions: [], words: [], states: [], errors: [], finished: 0 };
    r.on('position', (p) => log.positions.push(p.index));
    r.on('word', (w) => log.words.push(w));
    r.on('state', (s) => log.states.push(s));
    r.on('error', (e) => log.errors.push(e));
    r.on('finished', () => log.finished++);
    return { plugin, r, d, log };
  };

  it('loads the queue at the current sentence on first play, then plays; preparing until sound arrives', async () => {
    const { plugin, r, d, log } = make();
    r.setMeta({ title: 'A book', subtitle: 'An author' });
    r.setVoice('neural:kokoro-bella');
    r.setSpeed(1.2);
    r.setDocument(d, 2);
    r.play();
    expect(r.state).toBe(STATES.PREPARING);
    await tick();
    const load = plugin.calls.find((c) => c[0] === 'load')[1];
    expect(load).toMatchObject({ start: 2, voiceId: 'neural:kokoro-bella', rate: 1.2, title: 'A book', subtitle: 'An author' });
    expect(load.sentences).toHaveLength(4);
    expect(plugin.names()).toEqual(['load', 'play']);
    plugin.fire('sentence', { index: 2, audible: false }); // the queue move itself is not sound
    expect(r.state).toBe(STATES.PREPARING);
    plugin.fire('sentence', { index: 2, audible: true });
    expect(r.state).toBe(STATES.PLAYING);
    expect(log.states).toEqual(['preparing', 'playing']);
  });

  it('follows the plugin from sentence to sentence and maps words to the written text', async () => {
    const { plugin, r, d, log } = make();
    r.setDocument(d, 1);
    r.play();
    await tick();
    plugin.fire('sentence', { index: 1, audible: true });
    plugin.fire('word', { index: 1, start: 7, end: 8 }); // "a" in "It was a dark night."
    expect(log.words.at(-1)).toMatchObject({ blockId: 2 });
    plugin.fire('sentence', { index: 2, audible: true });
    expect(r.index).toBe(2);
    expect(log.positions.at(-1)).toBe(2);
    expect(log.words.at(-1)).toBeNull(); // the old word is cleared when the sentence changes
    expect(r.wordTimingsAvailable).toBe(true);
  });

  it('ignores events for sentences that do not exist', async () => {
    const { plugin, r, d } = make();
    r.setDocument(d, 0);
    plugin.fire('sentence', { index: 99, audible: true });
    plugin.fire('word', { index: 99, start: 0, end: 1 });
    expect(r.index).toBe(0);
  });

  it('jumping moves at once and tells the plugin only when it holds the queue', async () => {
    const { plugin, r, d, log } = make();
    r.setDocument(d, 0);
    r.jumpTo(3);
    expect(r.index).toBe(3);
    expect(plugin.names()).toEqual([]); // nothing loaded yet: the first play starts there
    r.play();
    await tick();
    expect(plugin.calls.find((c) => c[0] === 'load')[1].start).toBe(3);
    r.next(); // already at the end: stays
    r.previous();
    await tick();
    expect(plugin.calls.filter((c) => c[0] === 'seek').map((c) => c[1].index)).toEqual([3, 2]);
    expect(log.positions.at(-1)).toBe(2);
  });

  it('pause and resume go through the plugin and resume does not reload', async () => {
    const { plugin, r, d } = make();
    r.setDocument(d, 0);
    r.play();
    await tick();
    plugin.fire('sentence', { index: 0, audible: true });
    r.pause();
    expect(r.state).toBe(STATES.PAUSED);
    r.play();
    expect(r.state).toBe(STATES.PLAYING);
    await tick();
    expect(plugin.names()).toEqual(['load', 'play', 'pause', 'play']);
  });

  it('follows the lock screen and headphones: native pause and play change the state', async () => {
    const { plugin, r, d } = make();
    r.setDocument(d, 0);
    r.play();
    await tick();
    plugin.fire('sentence', { index: 0, audible: true });
    plugin.fire('state', { state: 'paused' });
    expect(r.state).toBe(STATES.PAUSED);
    plugin.fire('state', { state: 'playing' });
    expect(r.state).toBe(STATES.PLAYING);
  });

  it('reports the end, and playing again starts from the top', async () => {
    const { plugin, r, d, log } = make();
    r.setDocument(d, 3);
    r.play();
    await tick();
    plugin.fire('sentence', { index: 3, audible: true });
    plugin.fire('state', { state: 'ended' });
    expect(r.state).toBe(STATES.IDLE);
    expect(log.finished).toBe(1);
    r.play();
    await tick();
    expect(r.index).toBe(0);
    expect(plugin.calls.filter((c) => c[0] === 'load').at(-1)[1].start).toBe(0);
  });

  it('turns a plugin error into the controller error', async () => {
    const { plugin, r, d, log } = make();
    r.setDocument(d, 0);
    r.play();
    await tick();
    plugin.fire('error', { code: 'not-installed', index: 0 });
    expect(r.state).toBe(STATES.IDLE);
    expect(log.errors).toEqual([{ code: 'not-installed', engineId: 'native', index: 0 }]);
  });

  it('a failing plugin call is reported, not thrown', async () => {
    const { plugin, r, d, log } = make();
    plugin.load = async () => { throw new Error('no-sentences'); };
    r.setDocument(d, 0);
    r.play();
    await tick();
    expect(log.errors[0].code).toBe('no-sentences');
    expect(r.state).toBe(STATES.IDLE);
  });

  it('rate and voice changes reach the plugin once it holds the queue, and not before', async () => {
    const { plugin, r, d } = make();
    r.setDocument(d, 0);
    r.setSpeed(1.5);
    r.setVoice('neural:piper-alba');
    expect(plugin.names()).toEqual([]);
    r.play();
    await tick();
    r.setSpeed(1.5); // unchanged: no call
    r.setSpeed(1.7);
    r.setVoice('system:default');
    await tick();
    expect(plugin.names()).toEqual(['load', 'play', 'setRate', 'setVoice']);
    expect(plugin.calls.find((c) => c[0] === 'setRate')[1]).toEqual({ rate: 1.7 });
  });

  it('keeps the speed inside the app limits', () => {
    const { r } = make();
    r.setSpeed(9);
    expect(r.speed).toBe(2);
    r.setSpeed(0.1);
    expect(r.speed).toBe(0.75);
  });

  it('changing the pronunciation rules while reading reloads from the current sentence and carries on', async () => {
    const { plugin, r, d } = make();
    r.setDocument(d, 0);
    r.play();
    await tick();
    plugin.fire('sentence', { index: 1, audible: true });
    r.setRules(compileRules([[{ from: 'Dr.', to: 'Doctor' }]]));
    await tick();
    const loads = plugin.calls.filter((c) => c[0] === 'load');
    expect(loads).toHaveLength(2);
    expect(loads[1][1].start).toBe(1);
    expect(loads[1][1].sentences[3].text).toBe('Doctor Who arrived at 5 p.m.');
    expect(plugin.names().at(-1)).toBe('play');
  });

  it('stop clears the queue; fade goes through only while playing', async () => {
    const { plugin, r, d } = make();
    r.setDocument(d, 0);
    r.fadeOutAndPause(2000);
    r.play();
    await tick();
    plugin.fire('sentence', { index: 0, audible: true });
    r.fadeOutAndPause(2000);
    r.stop();
    await tick();
    expect(plugin.names()).toEqual(['load', 'play', 'fade', 'stop']);
    expect(r.state).toBe(STATES.IDLE);
  });

  it('resync picks up a position moved from the lock screen', async () => {
    const { plugin, r, d, log } = make();
    r.setDocument(d, 0);
    r.play();
    await tick();
    plugin.fire('sentence', { index: 0, audible: true });
    plugin.snapshot = { state: 'playing', index: 2 };
    await r.resync();
    expect(r.index).toBe(2);
    expect(log.positions.at(-1)).toBe(2);
  });

  it('passes voice listing and installs straight through', async () => {
    const { plugin, r } = make();
    expect(await r.voices()).toEqual([{ id: 'neural:kokoro-bella' }]);
    const seen = [];
    r.on('voice-progress', (e) => seen.push(e.fraction));
    plugin.fire('voiceProgress', { id: 'neural:kokoro-bella', phase: 'download', done: 1, total: 2 });
    expect(seen).toEqual([0.45]);
  });

  it('with Up next behind it, the next document is loaded without stopping the service', async () => {
    const { plugin, r, d } = make();
    r.setChain(true);
    r.setChain(true);
    r.setDocument(d, 0);
    r.play();
    await tick();
    plugin.fire('state', { state: 'ended' });
    r.setDocument(d, 0);
    r.play();
    await tick();
    expect(plugin.calls.filter((c) => c[0] === 'holdOnEnd')).toEqual([['holdOnEnd', { on: true }]]);
    expect(plugin.names()).not.toContain('stop');
    expect(plugin.calls.filter((c) => c[0] === 'load')).toHaveLength(2);
  });

  it('without Up next, a new document after the end still stops the service first', async () => {
    const { plugin, r, d } = make();
    r.setDocument(d, 0);
    r.play();
    await tick();
    plugin.fire('state', { state: 'ended' });
    r.setDocument(d, 0);
    await tick();
    expect(plugin.names()).toContain('stop');
  });

  it('a voice sample does not disturb the reading position or state, and play loads the queue again', async () => {
    const { plugin, r, d, log } = make();
    r.setDocument(d, 2);
    await r.sample('Hello there.', 'neural:piper-joe');
    const load = plugin.calls.find((c) => c[0] === 'load')[1];
    expect(load).toMatchObject({ voiceId: 'neural:piper-joe' });
    expect(load.sentences).toHaveLength(1);
    expect(r.sampling).toBe(true);
    plugin.fire('sentence', { index: 0, audible: true });
    plugin.fire('state', { state: 'ended' });
    expect(r.index).toBe(2);
    expect(log.finished).toBe(0);
    expect(r.sampling).toBe(false);
    r.play();
    await tick();
    expect(plugin.calls.filter((c) => c[0] === 'load')).toHaveLength(2);
    expect(plugin.calls.filter((c) => c[0] === 'load')[1][1].start).toBe(2);
  });
});

describe('skip events from the lock screen', () => {
  it('passes the direction on to the app, and ignores junk', () => {
    const plugin = new FakePlugin();
    const r = new NativeReader(plugin);
    r.setDocument(doc(), 0);
    const seen = [];
    r.on('skip', (e) => seen.push(e.direction));
    plugin.fire('skip', { direction: -1 });
    plugin.fire('skip', { direction: 1 });
    plugin.fire('skip', {});
    expect(seen).toEqual([-1, 1, 1]);
  });
});

describe('voice status', () => {
  it('passes the loading and heard events of a voice change on, but not for a sample', async () => {
    const plugin = new FakePlugin();
    const r = new NativeReader(plugin);
    const seen = [];
    r.on('voice-status', (e) => seen.push(e));
    plugin.fire('voice', { voiceId: 'neural:kokoro-bella', loading: true });
    plugin.fire('voice', { voiceId: 'neural:kokoro-bella', loading: false });
    expect(seen).toEqual([{ voiceId: 'neural:kokoro-bella', loading: true, slow: false }, { voiceId: 'neural:kokoro-bella', loading: false, slow: false }]);
    plugin.fire('voice', { voiceId: 'neural:kokoro-bella', loading: false, slow: true });
    expect(seen.at(-1).slow).toBe(true);
    seen.pop();
    await r.sample('Hello.');
    plugin.fire('voice', { voiceId: 'x', loading: true });
    expect(seen).toHaveLength(2);
  });
});
