import { describe, it, expect, beforeEach } from 'vitest';
import { PlaybackController, STATES } from '../src/playback/controller.js';
import { buildDocument } from '../src/playback/document-model.js';
import { compileRules } from '../src/pronunciation/dictionary.js';
import { CANCELED } from '../src/engines/speech-engine.js';

/** An engine that returns audio, recording what it was asked to say. */
class FakePcmEngine {
  id = 'natural';
  kind = 'pcm';
  maxInputUnits = 1000;
  countUnits = (s) => s.length;
  asked = [];
  fail = null;
  cancelled = 0;
  async synthesize(text, opts) {
    this.asked.push({ text, ...opts });
    if (this.fail) throw new Error(this.fail);
    return { pcm: new Float32Array(10), sampleRate: 24000 };
  }
  cancelAll() { this.cancelled++; }
}

/** A player that "plays" instantly unless held. */
class FakePlayer {
  played = 0;
  hold = false;
  blocked = false;
  #reject = null;
  async play(pcm, rate, { onStart } = {}) {
    if (this.blocked) throw new Error('not-allowed');
    onStart?.();
    this.played++;
    if (this.hold) await new Promise((_, rej) => { this.#reject = rej; });
  }
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  cancel() { this.#reject?.(new Error(CANCELED)); this.#reject = null; }
}

const blocks = [
  { id: 0, type: 'heading', level: 1, text: 'Recommendations' },
  { id: 1, type: 'paragraph', text: 'First sentence. Second sentence.' },
  { id: 2, type: 'paragraph', text: 'Third sentence. Fourth sentence.' },
  { id: 3, type: 'paragraph', text: 'Fifth sentence.' },
];
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

let engine, player, c;
beforeEach(() => {
  engine = new FakePcmEngine();
  player = new FakePlayer();
  c = new PlaybackController(engine, { player });
  c.setParagraphPause(0);
  c.setVoice('af_heart');
  c.setDocument(buildDocument(blocks));
});

describe('PlaybackController with an audio engine', () => {
  it('speaks every sentence in order and finishes', async () => {
    const done = new Promise((r) => c.on('finished', r));
    c.play();
    await done;
    expect(player.played).toBe(6);
    expect(engine.asked.map((a) => a.text)).toEqual(c.doc.sentences.map((s) => s.text));
  });

  it('synthesizes the next sentences ahead while one is playing', async () => {
    player.hold = true;
    c.play();
    await tick(10);
    const asked = engine.asked.map((a) => a.text);
    expect(asked.slice(0, 3)).toEqual(['Recommendations', 'First sentence.', 'Second sentence.']);
  });

  it('passes the voice and speed to the engine', async () => {
    player.hold = true;
    c.setSpeed(1.5);
    c.play();
    await tick(10);
    expect(engine.asked[0]).toMatchObject({ voice: 'af_heart', speed: 1.5 });
  });

  it('applies pronunciations before synthesis but keeps positions on the displayed text', async () => {
    c.setRules(compileRules([[{ from: 'Third', to: 'Thurd' }]]));
    player.hold = true;
    c.jumpTo(3);
    c.play();
    await tick(10);
    expect(engine.asked[0].text).toBe('Thurd sentence.');
    expect(c.doc.sentences[3].text).toBe('Third sentence.');
  });

  it('splits a long sentence to the engine limit and plays every part', async () => {
    engine.maxInputUnits = 30;
    const long = 'alpha beta gamma, delta epsilon zeta, eta theta iota, kappa lambda mu.';
    c.setDocument(buildDocument([{ id: 0, type: 'paragraph', text: long }]));
    const done = new Promise((r) => c.on('finished', r));
    c.play();
    await done;
    expect(engine.asked.map((a) => a.text).join('')).toBe(long);
    expect(player.played).toBe(engine.asked.length);
  });

  it('throws away prepared audio when the speed changes', async () => {
    player.hold = true;
    c.play();
    await tick(10);
    const before = engine.asked.length;
    c.setSpeed(1.2);
    await tick(10);
    expect(engine.asked.length).toBeGreaterThan(before);
    expect(engine.asked.at(-1).speed).toBe(1.2);
    expect(engine.cancelled).toBeGreaterThan(0);
  });

  it('pauses and resumes the audio without re-synthesizing', async () => {
    player.hold = true;
    c.play();
    await tick(10);
    c.pause();
    expect(c.state).toBe(STATES.PAUSED);
    expect(player.paused).toBe(true);
    const asked = engine.asked.length;
    c.play();
    expect(player.paused).toBe(false);
    expect(c.state).toBe(STATES.PLAYING);
    expect(engine.asked.length).toBe(asked);
  });

  it('shows "press play" when the browser blocks audio, not an error', async () => {
    player.blocked = true;
    let gesture = false;
    c.on('needs-gesture', () => { gesture = true; });
    c.play({ fromGesture: false });
    await tick(10);
    expect(gesture).toBe(true);
    expect(c.state).toBe(STATES.READY);
  });

  it('reports a synthesis failure with the engine that failed, then stops', async () => {
    engine.fail = 'synthesis-failed';
    const errors = [];
    c.on('error', (e) => errors.push(e));
    c.play();
    await tick(20);
    expect(errors).toEqual([{ code: 'synthesis-failed', engineId: 'natural', index: 0 }]);
    expect(c.state).toBe(STATES.IDLE);
  });

  it('switches engines at the next sentence boundary, never mid-sentence', async () => {
    player.hold = true;
    c.play();
    await tick(10);
    const replacement = new FakePcmEngine();
    replacement.id = 'other';
    const switched = [];
    c.on('engine-switched', (e) => switched.push(e.id));
    c.switchEngineAtBoundary(replacement, { player, voice: 'bf_emma' });
    await tick(10);
    expect(switched).toEqual([]); // still speaking the first sentence
    expect(c.engine.id).toBe('natural');
    player.hold = false;
    player.cancel(); // let the held clip end
    await tick(30);
  });
});
