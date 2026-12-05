import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PlaybackController, STATES } from '../src/playback/controller.js';
import { buildDocument, findAnchorSentence, formatTimeLeft, sentenceAt } from '../src/playback/document-model.js';
import { compileRules } from '../src/pronunciation/dictionary.js';
import { CANCELED } from '../src/engines/speech-engine.js';

/** A scripted stand-in for a system voice: speaks instantly unless told to hold. */
class FakeEngine {
  kind = 'direct';
  maxInputUnits = 1000;
  countUnits = (s) => s.length;
  spoken = [];
  hold = false;
  silent = false;
  #pending = null;
  async voices() { return []; }
  speak(text, opts) {
    this.spoken.push({ text, rate: opts.rate, voiceURI: opts.voiceURI });
    return new Promise((resolve, reject) => {
      this.#pending = { resolve, reject };
      if (this.silent) return;
      queueMicrotask(() => {
        opts.onStart?.();
        opts.onBoundary?.({ charIndex: 0, charLength: 3 });
        if (!this.hold) this.finish();
      });
    });
  }
  finish() { const p = this.#pending; this.#pending = null; p?.resolve(); }
  fail(code) { const p = this.#pending; this.#pending = null; p?.reject(new Error(code)); }
  pause = vi.fn();
  resume = vi.fn();
  cancel() { const p = this.#pending; this.#pending = null; p?.reject(new Error(CANCELED)); }
}

const blocks = [
  { id: 0, type: 'heading', level: 1, text: 'Recommendations' },
  { id: 1, type: 'paragraph', text: 'First sentence. Second sentence.' },
  { id: 2, type: 'paragraph', text: 'Third sentence.' },
];
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

let engine, c, events;
beforeEach(() => {
  engine = new FakeEngine();
  c = new PlaybackController(engine);
  c.setParagraphPause(0);
  c.setDocument(buildDocument(blocks));
  events = [];
  c.on('position', (p) => events.push(p.index));
});

describe('document model', () => {
  it('flattens sentences and records headings', () => {
    const d = buildDocument(blocks);
    expect(d.sentences.map((s) => s.text)).toEqual(['Recommendations', 'First sentence.', 'Second sentence.', 'Third sentence.']);
    expect(d.headings).toEqual([{ blockId: 0, blockIndex: 0, level: 1, text: 'Recommendations', sentenceIndex: 0 }]);
  });
  it('finds the sentence for a read-from-here anchor', () => {
    const d = buildDocument(blocks);
    expect(findAnchorSentence(d, 'Second sentence.')).toBe(2);
    expect(findAnchorSentence(d, 'not in the page at all')).toBe(-1);
  });
  it('maps an offset to a sentence', () => {
    const d = buildDocument(blocks);
    expect(sentenceAt(d, 1, 20)).toBe(2);
  });
  it('estimates time left in whole minutes', () => {
    expect(formatTimeLeft(15 * 60 * 18, 1, 15)).toBe(18);
    expect(formatTimeLeft(15 * 60 * 18, 2, 15)).toBe(9);
  });
});

describe('PlaybackController', () => {
  it('reads every sentence in order and then finishes', async () => {
    const done = new Promise((r) => c.on('finished', r));
    c.play();
    await done;
    expect(engine.spoken.map((s) => s.text)).toEqual(['Recommendations', 'First sentence.', 'Second sentence.', 'Third sentence.']);
    expect(c.state).toBe(STATES.IDLE);
  });

  it('applies pronunciations to the audio but not to positions', async () => {
    c.setRules(compileRules([[{ from: 'Third', to: 'Thurd' }]]));
    const done = new Promise((r) => c.on('finished', r));
    c.play();
    await done;
    expect(engine.spoken.at(-1).text).toBe('Thurd sentence.');
    expect(c.doc.sentences.at(-1).text).toBe('Third sentence.');
  });

  it('splits an over-long sentence and speaks every piece', async () => {
    engine.maxInputUnits = 30;
    const long = 'alpha beta gamma, delta epsilon zeta, eta theta iota, kappa lambda mu.';
    c.setDocument(buildDocument([{ id: 0, type: 'paragraph', text: long }]));
    const done = new Promise((r) => c.on('finished', r));
    c.play();
    await done;
    expect(engine.spoken.map((s) => s.text).join('')).toBe(long);
    expect(engine.spoken.every((s) => s.text.length <= 30)).toBe(true);
  });

  it('skips forward and back, and repeats, while playing', async () => {
    engine.hold = true;
    c.play();
    await tick();
    c.next();
    await tick();
    expect(c.index).toBe(1);
    c.next();
    await tick();
    c.previous();
    await tick();
    expect(c.index).toBe(1);
    c.repeat();
    await tick();
    expect(engine.spoken.at(-1).text).toBe('First sentence.');
  });

  it('pauses and resumes without replaying', async () => {
    engine.hold = true;
    c.play();
    await tick();
    c.pause();
    expect(c.state).toBe(STATES.PAUSED);
    expect(engine.pause).toHaveBeenCalled();
    const spokenBefore = engine.spoken.length;
    c.play();
    expect(engine.resume).toHaveBeenCalled();
    expect(c.state).toBe(STATES.PLAYING);
    expect(engine.spoken.length).toBe(spokenBefore);
  });

  it('restarts from the new place when skipping while paused', async () => {
    engine.hold = true;
    c.play();
    await tick();
    c.pause();
    c.jumpTo(3);
    expect(c.index).toBe(3);
    c.play();
    await tick();
    expect(engine.spoken.at(-1).text).toBe('Third sentence.');
  });

  it('changes speed by restarting the current sentence', async () => {
    engine.hold = true;
    c.play();
    await tick();
    c.setSpeed(1.5);
    await tick();
    expect(engine.spoken.at(-1).rate).toBe(1.5);
    expect(engine.spoken.at(-1).text).toBe('Recommendations');
  });

  it('jumps to the next heading', async () => {
    c.setDocument(buildDocument([...blocks, { id: 3, type: 'heading', level: 2, text: 'Conclusion' }, { id: 4, type: 'paragraph', text: 'End.' }]));
    c.nextHeading();
    expect(c.doc.sentences[c.index].text).toBe('Conclusion');
  });

  it('emits word events mapped to document offsets', async () => {
    const words = [];
    c.on('word', (w) => w && words.push(w));
    engine.hold = true;
    c.play();
    await tick();
    expect(words[0]).toEqual({ blockId: 0, start: 0, end: 15 });
  });

  it('flags that audio needs a click when nothing starts after an auto-start', async () => {
    vi.useFakeTimers();
    engine.silent = true;
    const gesture = vi.fn();
    c.on('needs-gesture', gesture);
    c.play({ fromGesture: false });
    await vi.advanceTimersByTimeAsync(2100);
    expect(gesture).toHaveBeenCalled();
    expect(c.state).toBe(STATES.READY);
    vi.useRealTimers();
  });

  it('reports an engine failure and stops, rather than hanging', async () => {
    const errors = [];
    c.on('error', (e) => errors.push(e.code));
    engine.hold = true;
    c.play();
    await tick();
    engine.fail('synthesis-failed');
    await tick();
    expect(errors).toEqual(['synthesis-failed']);
    expect(c.state).toBe(STATES.IDLE);
  });
});
