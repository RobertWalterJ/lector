// SPDX-License-Identifier: GPL-3.0-or-later
// Plays synthesized audio through Web Audio, one clip at a time. Pausing suspends the audio clock,
// so a pause keeps its place exactly. If the browser will not start audio without a click, play()
// rejects with 'not-allowed' so the reader can show "Press play to start" (UX/UI 6.1).
import { CANCELED } from '../engines/speech-engine.js';

const START_WAIT_MS = 600;

export class PcmPlayer {
  #ctx = null;
  #source = null;
  #reject = null;

  #context(sampleRate) {
    if (!this.#ctx || this.#ctx.state === 'closed') this.#ctx = new AudioContext({ sampleRate, latencyHint: 'playback' });
    return this.#ctx;
  }

  /**
   * @param {Float32Array} pcm
   * @param {number} sampleRate
   * @param {{onStart?: () => void}} [opts]
   * @returns {Promise<void>} resolves when the clip ends
   */
  async play(pcm, sampleRate, { onStart } = {}) {
    const ctx = this.#context(sampleRate);
    if (ctx.state === 'suspended' && !this.#pausedByUser) {
      const started = await Promise.race([ctx.resume().then(() => true), new Promise((r) => setTimeout(() => r(false), START_WAIT_MS))]);
      if (!started && ctx.state !== 'running') throw new Error('not-allowed');
    }
    const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
    buffer.copyToChannel(pcm, 0);
    return new Promise((resolve, reject) => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      this.#source = source;
      this.#reject = reject;
      source.onended = () => {
        if (this.#source === source) {
          this.#source = null;
          this.#reject = null;
        }
        resolve();
      };
      source.start();
      onStart?.();
    });
  }

  #pausedByUser = false;

  pause() {
    this.#pausedByUser = true;
    return this.#ctx?.suspend();
  }

  resume() {
    this.#pausedByUser = false;
    return this.#ctx?.resume();
  }

  /** Stops the current clip; its play() promise rejects as cancelled. */
  cancel() {
    const reject = this.#reject;
    this.#reject = null;
    const source = this.#source;
    this.#source = null;
    if (source) {
      source.onended = null;
      try { source.stop(); } catch { /* already stopped */ }
    }
    this.#pausedByUser = false;
    if (this.#ctx?.state === 'suspended') this.#ctx.resume().catch(() => {});
    reject?.(new Error(CANCELED));
  }

  close() {
    this.cancel();
    this.#ctx?.close().catch(() => {});
    this.#ctx = null;
  }
}
