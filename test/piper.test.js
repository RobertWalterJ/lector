import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PIPER, ENGINES, PREF_DEFAULTS, piperFiles, piperSizeMb } from '../src/constants.js';
import { normalisePiper, toPiperPhonemes, toPiperIds } from '../src/engines/piper-frontend.js';
import { PiperPipeline, TooLongError } from '../src/engines/piper-pipeline.js';
import { createModelStore, piperFileUrl } from '../src/engines/model-store.js';
import { sha256Hex } from '../src/shared/network.js';
import { sanitizePrefs } from '../src/shared/storage.js';

// A small id map in the shape of a voice's .onnx.json.
const MAP = { _: [0], '^': [1], $: [2], a: [10], b: [11], ' ': [3], ',': [4], '.': [5], h: [20], ə: [21], l: [22], ˈ: [23], ʊ: [24], ɐ: [25], ɛ: [26], ð: [27], k: [28], ɒ: [29], m: [30], ɪ: [31], t: [32], iː: [33], n: [34], s: [35], d: [36], v: [37], æ: [38], p: [39], ɹ: [40], ɑ: [41], ː: [42] };
const CONFIG = { audio: { sample_rate: 22050 }, inference: { noise_scale: 0.667, length_scale: 1, noise_w: 0.8 }, num_speakers: 1, phoneme_id_map: MAP };

describe('pinned Piper voices', () => {
  it('pins each file to one commit, one host, a size and a SHA-256', () => {
    expect(PIPER.COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(PIPER.BASE_URL).toBe('https://huggingface.co');
    expect(PIPER.VOICES.length).toBeGreaterThan(0);
    for (const v of PIPER.VOICES) {
      for (const f of piperFiles(v.id)) {
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(f.bytes).toBeGreaterThan(0);
        expect(piperFileUrl(f.path)).toBe(`https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER.COMMIT}/${f.path}`);
      }
    }
  });

  it('names each voice by accent and keeps its licence credit in the interface', async () => {
    const strings = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../src/_locales/en/strings.json', import.meta.url), 'utf8'));
    for (const v of PIPER.VOICES) {
      expect(strings[`piperName_${v.id}`], v.id).toBeTruthy();
      expect(strings[`piperCredit_${v.id}`], v.id).toBeTruthy();
      expect(strings[`accent_${v.accent}`], v.id).toBeTruthy();
    }
  });

  it('reports the download size of one voice, model and configuration together', () => {
    expect(piperSizeMb("alba")).toBe(63);
    expect(piperSizeMb("jenny_dioco")).toBe(63);
  });

  it('is a separate engine choice with a default voice, and unknown stored values fall back', () => {
    expect(ENGINES.PIPER).toBe('piper');
    expect(PREF_DEFAULTS.piperVoice).toBe(PIPER.DEFAULT_VOICE);
    expect(sanitizePrefs({ engine: 'piper', piperVoice: 'nobody' })).toMatchObject({ engine: 'piper', piperVoice: PIPER.DEFAULT_VOICE });
    expect(sanitizePrefs({ piperVoice: 'alba' }).piperVoice).toBe('alba');
  });

  it('has only the Basic voice and the Natural voice as engines', () => {
    expect(Object.values(ENGINES).sort()).toEqual(['piper', 'system']);
  });

  it('moves settings saved by the first Natural voice to this one, and drops what it no longer uses', () => {
    const old = sanitizePrefs({ engine: 'natural', naturalVoice: 'bf_emma', naturalBackend: 'webgpu', piperVoice: 'alba' });
    expect(old.engine).toBe('piper');
    expect(old).not.toHaveProperty('naturalVoice');
    expect(old).not.toHaveProperty('naturalBackend');
    expect(sanitizePrefs({ engine: 'natural' }).piperVoice).toBe(PIPER.DEFAULT_VOICE);
    expect(sanitizePrefs({ engine: 'unknown' }).engine).toBe('system');
  });
});

describe('Piper front-end', () => {
  it('makes quotes, dashes and ellipses plain and expands titles', () => {
    expect(normalisePiper('“Hi” — said Dr. Lee…')).toBe('"Hi", said Doctor Lee...');
    expect(normalisePiper('line one\n\n  line two')).toBe('line one line two');
  });

  it('lays out ids like Piper: start, each sound then a blank, end', () => {
    expect(toPiperIds('ab', MAP)).toEqual([1, 10, 0, 11, 0, 2]);
  });

  it('skips sounds the voice has no number for, and nothing else', () => {
    expect(toPiperIds('a?b', MAP)).toEqual([1, 10, 0, 11, 0, 2]);
  });

  it('speaks each voice with the espeak voice its own configuration names', async () => {
    const american = await toPiperPhonemes('Glasgow', 'en-us');
    const english = await toPiperPhonemes('Glasgow', 'en');
    expect(american).not.toEqual(english);
    expect(american).toContain('oʊ'); // American "o"
    expect(english).toContain('əʊ'); // English "o"
  });

  it('turns real text into sounds with the Irish and Scottish-capable espeak voice, punctuation kept', async () => {
    const ph = await toPiperPhonemes('The by-law was approved, in Glasgow.');
    expect(ph).toMatch(/,/);
    expect(ph.endsWith('.')).toBe(true);
    expect(ph).toContain('ɡlˈɑːzɡəʊ');
  });
});

describe('Piper pipeline', () => {
  const makeOrt = (outLen = 22050) => {
    const runs = [];
    class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } }
    return {
      runs,
      env: { wasm: {} },
      Tensor,
      InferenceSession: {
        create: async () => ({ outputNames: ['output'], run: async (feeds) => { runs.push(feeds); return { output: { data: new Float32Array(outLen).fill(0.1) } }; } }),
      },
    };
  };
  const make = async (ort = makeOrt(), config = CONFIG) => PiperPipeline.create({ ort, model: new ArrayBuffer(8), config });

  it('feeds ids, their length and the scales, with speed shortening the length scale', async () => {
    const ort = makeOrt();
    const pipe = await make(ort);
    const clip = await pipe.synthesize('hello', 2);
    expect(clip.sampleRate).toBe(22050);
    expect(clip.pcm).toHaveLength(22050);
    expect(clip.ids).toBeGreaterThan(2);
    const feeds = ort.runs[0];
    expect(feeds.input.dims[1]).toBe(Number(feeds.input_lengths.data[0]));
    expect([...feeds.scales.data].map((x) => Math.round(x * 1000) / 1000)).toEqual([0.667, 0.5, 0.8]);
  });

  it('gives a short silence, and runs nothing, when there is nothing to say', async () => {
    const ort = makeOrt();
    const pipe = await make(ort);
    const clip = await pipe.synthesize('  ');
    expect(clip.pcm.length).toBeGreaterThan(0);
    expect(clip.pcm.every((x) => x === 0)).toBe(true);
    expect(ort.runs).toHaveLength(0);
  });

  it('refuses over-long text rather than cutting it, so the caller can split it', async () => {
    const ort = makeOrt();
    const pipe = await make(ort);
    const long = Array.from({ length: 300 }, () => 'hello').join(' '); // one run of words, no punctuation: one pass through espeak-ng
    await expect(pipe.synthesize(long)).rejects.toBeInstanceOf(TooLongError);
    expect(ort.runs).toHaveLength(0);
    expect(await pipe.countIds(long)).toBeGreaterThan(PIPER.MAX_IDS);
  });

  it('adds a speaker only for multi-speaker voices', async () => {
    const ort = makeOrt();
    const pipe = await make(ort, { ...CONFIG, num_speakers: 3 });
    await pipe.synthesize('hello');
    expect(ort.runs[0].sid.data[0]).toBe(0n);
  });
});

describe('Piper store', () => {
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  let cacheMap;
  beforeEach(() => {
    cacheMap = new Map();
    const norm = (k) => { const u = new URL(typeof k === 'string' ? k : k.url); u.hash = ''; return u.href; };
    globalThis.caches = {
      async open() {
        return {
          async match(k) { const r = cacheMap.get(norm(k)); return r ? r.clone() : undefined; },
          async put(k, r) { cacheMap.set(norm(k), r.clone()); },
          async delete(k) { return cacheMap.delete(norm(k)); },
        };
      },
      async delete() { cacheMap.clear(); return true; },
    };
    Object.defineProperty(globalThis, 'navigator', { value: { storage: { estimate: async () => ({ quota: 1e9, usage: 0 }), persist: async () => true } }, configurable: true });
  });
  afterEach(() => { globalThis.fetch = realFetch; globalThis.caches = realCaches; });

  it('downloads from the pinned Piper address, verifies, and keys the store by it', async () => {
    const data = new TextEncoder().encode('voice-bytes');
    const file = { path: 'en/en_GB/x/x.onnx', bytes: data.length, sha256: await sha256Hex(data.buffer) };
    const urls = [];
    globalThis.fetch = vi.fn(async (url) => {
      urls.push(url);
      let sent = false;
      return { ok: true, status: 200, url, body: new ReadableStream({ pull(c) { if (sent) return c.close(); sent = true; c.enqueue(data); } }) };
    });
    const store = createModelStore([file], { cacheName: 'piper-test', fileUrl: piperFileUrl });
    await store.download();
    expect(urls).toEqual([piperFileUrl(file.path)]);
    expect((await store.status()).state).toBe('ready');
    expect(new TextDecoder().decode(await store.readFile(file.path))).toBe('voice-bytes');
    expect([...cacheMap.keys()]).toEqual([piperFileUrl(file.path)]);
  });

  it('discards a download that does not match its hash', async () => {
    const data = new TextEncoder().encode('voice-bytes');
    const file = { path: 'a.onnx', bytes: data.length, sha256: 'f'.repeat(64) };
    globalThis.fetch = vi.fn(async (url) => {
      let sent = false;
      return { ok: true, status: 200, url, body: new ReadableStream({ pull(c) { if (sent) return c.close(); sent = true; c.enqueue(data); } }) };
    });
    const store = createModelStore([file], { cacheName: 'piper-test', fileUrl: piperFileUrl });
    await expect(store.download()).rejects.toMatchObject({ code: 'hash-mismatch' });
    expect(cacheMap.size).toBe(0);
  });
});
