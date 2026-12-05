// SPDX-License-Identifier: GPL-3.0-or-later
// Text to speech with a Piper voice. The voice's bytes come from the caller (the verified store),
// never from the network. Anything over the length limit is refused with TooLongError so the caller
// can split it; nothing is ever truncated (spec 5.3).
import { PIPER } from '../constants.js';
import { toPiperPhonemes, toPiperIds } from './piper-frontend.js';

export class TooLongError extends Error {
  constructor(ids) {
    super('too-long');
    this.ids = ids;
  }
}

export class PiperPipeline {
  #ort;
  #session;
  #config;

  constructor(ort, session, config) {
    this.#ort = ort;
    this.#session = session;
    this.#config = config;
  }

  /**
   * @param {{ort: object, model: ArrayBuffer, config: object, numThreads?: number, executionProviders?: string[]}} o
   *   ort: the onnxruntime-web module, with its runtime files already pointed at the packaged copies.
   */
  static async create({ ort, model, config, numThreads = 1, executionProviders = ['wasm'] }) {
    if (ort.env?.wasm) ort.env.wasm.numThreads = numThreads;
    const session = await ort.InferenceSession.create(model, { executionProviders, graphOptimizationLevel: 'all' });
    return new PiperPipeline(ort, session, config);
  }

  get sampleRate() {
    return this.#config.audio.sample_rate;
  }

  /** How many numbers the voice would be given for this text, without synthesizing. */
  async countIds(text) {
    return toPiperIds(await toPiperPhonemes(text, this.#config.espeak?.voice), this.#config.phoneme_id_map).length;
  }

  /**
   * @param {string} text
   * @param {number} [speed]  1 is the voice's own pace
   * @returns {Promise<{pcm: Float32Array, sampleRate: number, ids: number}>}
   * @throws {TooLongError}
   */
  async synthesize(text, speed = 1) {
    const cfg = this.#config;
    const phonemes = await toPiperPhonemes(text, cfg.espeak?.voice);
    const ids = phonemes ? toPiperIds(phonemes, cfg.phoneme_id_map) : [];
    // Only the start and end marks: nothing to say (for example, text of only symbols).
    if (ids.length <= 2) return { pcm: new Float32Array(Math.round(this.sampleRate * 0.15)), sampleRate: this.sampleRate, ids: 0 };
    if (ids.length > PIPER.MAX_IDS) throw new TooLongError(ids.length);
    const { Tensor } = this.#ort;
    const inf = cfg.inference;
    const feeds = {
      input: new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      input_lengths: new Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new Tensor('float32', Float32Array.from([inf.noise_scale, inf.length_scale / speed, inf.noise_w]), [3]),
    };
    if (cfg.num_speakers > 1) feeds.sid = new Tensor('int64', BigInt64Array.from([0n]), [1]);
    const out = await this.#session.run(feeds);
    const pcm = new Float32Array(out[this.#session.outputNames[0]].data);
    return { pcm, sampleRate: this.sampleRate, ids: ids.length };
  }
}
