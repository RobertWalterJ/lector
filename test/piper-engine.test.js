import { describe, it, expect, beforeEach } from 'vitest';
import { PiperEngine } from '../src/engines/piper-engine.js';
import { PIPER } from '../src/constants.js';

const RATE = 22050;

/** A stand-in for the speech worker. Scripts decide what each request returns. */
class FakeWorker {
  sent = [];
  terminated = false;
  onmessage = null;
  onerror = null;
  respond = (msg, reply) => reply({ type: 'audio', id: msg.id, pcm: new Float32Array(RATE), sampleRate: RATE, ms: 12000 });
  loadReply = { type: 'ready', threads: 1, loadMs: 900 };
  postMessage(msg) {
    this.sent.push(msg);
    queueMicrotask(() => {
      if (msg.type === 'init') this.onmessage?.({ data: this.loadReply });
      else if (msg.type === 'synth') this.respond(msg, (data) => this.onmessage?.({ data }));
    });
  }
  terminate() { this.terminated = true; }
}

let worker, engine;
beforeEach(() => {
  worker = new FakeWorker();
  engine = new PiperEngine('alba', () => worker);
});

describe('PiperEngine (the Natural voice)', () => {
  it('is the one Natural voice engine: pcm kind, the chosen voice sent at start', async () => {
    await engine.load();
    expect(worker.sent[0]).toEqual({ type: 'init', voice: 'alba' });
    expect(engine.id).toBe('piper');
    expect(engine.kind).toBe('pcm');
    expect(engine.maxInputUnits).toBe(PIPER.MAX_CHARS_HINT);
  });

  it('loads once and reports how the voice was started', async () => {
    await engine.load();
    await engine.load();
    expect(worker.sent.filter((m) => m.type === 'init')).toHaveLength(1);
    expect(engine.loaded).toBe(true);
    expect(engine.info).toMatchObject({ threads: 1, loadMs: 900 });
  });

  it('reports load progress', async () => {
    const seen = [];
    worker.postMessage = function (msg) {
      queueMicrotask(() => {
        this.onmessage({ data: { type: 'progress', fraction: 0.5 } });
        this.onmessage({ data: this.loadReply });
      });
    };
    await engine.load((f) => seen.push(f));
    expect(seen).toEqual([0.5]);
  });

  it('turns a load failure into an error and leaves nothing running', async () => {
    worker.loadReply = { type: 'init-error', code: 'voice-missing' };
    await expect(engine.load()).rejects.toThrow('voice-missing');
    expect(worker.terminated).toBe(true);
    expect(engine.loaded).toBe(false);
  });

  it('synthesizes with the chosen speed, loading on first use', async () => {
    const clip = await engine.synthesize('Hello there.', { voice: 'alba', speed: 1.2 });
    expect(clip.sampleRate).toBe(RATE);
    expect(clip.pcm).toBeInstanceOf(Float32Array);
    expect(worker.sent.find((m) => m.type === 'synth')).toMatchObject({ text: 'Hello there.', voice: 'alba', speed: 1.2 });
  });

  it('speaks a piece the voice refuses as too long in parts, joined, losing nothing', async () => {
    const text = 'alpha beta gamma, delta epsilon zeta, eta theta iota, kappa lambda mu.';
    worker.respond = (msg, reply) => {
      if (msg.text.length > 40) return reply({ type: 'error', id: msg.id, code: 'too-long' });
      reply({ type: 'audio', id: msg.id, pcm: new Float32Array(1000), sampleRate: RATE, ms: 100 });
    };
    const clip = await engine.synthesize(text);
    const parts = worker.sent.filter((m) => m.type === 'synth' && m.text.length <= 40).map((m) => m.text);
    expect(parts.join('')).toBe(text);
    // every part's audio plus the short gaps between parts
    expect(clip.pcm.length).toBe(parts.length * 1000 + (parts.length - 1) * Math.round(RATE * 0.12));
  });

  it('gives up with a clear error rather than dropping text if splitting cannot help', async () => {
    worker.respond = (msg, reply) => reply({ type: 'error', id: msg.id, code: 'too-long' });
    await expect(engine.synthesize('x'.repeat(30))).rejects.toThrow('too-long');
  });

  it('reports other failures to the caller', async () => {
    worker.respond = (msg, reply) => reply({ type: 'error', id: msg.id, code: 'synthesis-failed' });
    await expect(engine.synthesize('Hello.')).rejects.toThrow('synthesis-failed');
  });

  it('cancelling rejects what is waiting and tells the worker to drop it', async () => {
    await engine.load();
    worker.respond = () => {}; // never answers
    const pending = engine.synthesize('Hello.');
    await Promise.resolve();
    await Promise.resolve();
    engine.cancelAll();
    await expect(pending).rejects.toThrow('canceled');
    expect(worker.sent.some((m) => m.type === 'cancel')).toBe(true);
  });

  it('measures whether it keeps up: ignores the first reading, then uses the median of three', async () => {
    expect(engine.averageRtf).toBeNull();
    await engine.synthesize('Setup.'); // 12 s for 1 s of audio, standing in for one-off setup
    await engine.synthesize('One.');
    await engine.synthesize('Two.');
    expect(engine.averageRtf).toBeNull(); // only two real readings so far
    await engine.synthesize('Three.');
    expect(engine.lastRtf).toBeCloseTo(12, 1);
    expect(engine.averageRtf).toBeCloseTo(12, 1);
  });

  it('is not fooled by a slow first piece followed by fast ones', async () => {
    const times = [9000, 600, 700, 550, 650]; // milliseconds to make 1 s of audio
    let i = 0;
    worker.respond = (msg, reply) => reply({ type: 'audio', id: msg.id, pcm: new Float32Array(RATE), sampleRate: RATE, ms: times[i++] });
    for (let k = 0; k < 5; k++) await engine.synthesize('Piece.');
    expect(engine.averageRtf).toBeLessThan(1);
  });

  it('unloading stops the worker and forgets the voice', async () => {
    await engine.load();
    engine.unload();
    expect(worker.terminated).toBe(true);
    expect(engine.loaded).toBe(false);
  });

  it('lists every voice with its accent language', async () => {
    const voices = await engine.voices();
    expect(voices.map((v) => v.uri)).toEqual(PIPER.VOICES.map((v) => v.id));
    expect(voices.find((v) => v.uri === 'alba')).toMatchObject({ name: 'Alba', lang: 'en-GB' });
  });
});
