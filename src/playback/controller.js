// SPDX-License-Identifier: GPL-3.0-or-later
// Playback controller (spec 4). Owns the sentence queue and current position, drives the active
// SpeechEngine one sentence at a time, and emits position / word events to the highlighter.
//
// Two kinds of engine (see engines/speech-engine.js):
//   'direct'  the browser speaks (system voices); progress comes from boundary events.
//   'pcm'     the engine returns audio (Natural voice); the controller synthesizes a few
//             sentences ahead and plays them through a PcmPlayer. There are no word timings,
//             so only the sentence is highlighted (spec 2.9: never guess word positions).
import { PACING, SPEED } from '../constants.js';
import { splitToLimit } from './chunker.js';
import { wordAt } from './sentences.js';
import { applyPronunciations, mapToOriginal } from '../pronunciation/dictionary.js';
import { CANCELED } from '../engines/speech-engine.js';

export const STATES = Object.freeze({
  IDLE: 'idle',
  PREPARING: 'preparing',
  PLAYING: 'playing',
  PAUSED: 'paused',
  READY: 'ready', // audio was blocked until the reader clicks play
});

const LOOKAHEAD = 2; // sentences synthesized ahead of the one being spoken

export class PlaybackController {
  #engine;
  #player;
  #doc = null;
  #rules = null;
  #speed = 1;
  #voiceURI = '';
  #pauseMs = PACING.PARAGRAPH_PAUSE_MS;
  #state = STATES.IDLE;
  #index = 0;
  #gen = 0;
  #needsRestart = false;
  #finished = false;
  #waiters = [];
  #listeners = new Map();
  #startTimer = null;
  #expectGesture = false;
  #wordsSeen = false;
  #ahead = new Map(); // sentence index -> Promise of clips (pcm engines)
  #pendingSwitch = null;

  /** @param {object} engine  @param {{player?: import('./pcm-player.js').PcmPlayer}} [o] */
  constructor(engine, { player = null } = {}) {
    this.#engine = engine;
    this.#player = player;
  }

  // ---- events ------------------------------------------------------------------------------
  on(event, fn) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event).add(fn);
    return () => this.#listeners.get(event)?.delete(fn);
  }
  #emit(event, detail) {
    for (const fn of this.#listeners.get(event) ?? []) fn(detail);
  }
  #setState(s) {
    if (this.#state === s) return;
    this.#state = s;
    this.#emit('state', s);
  }

  // ---- configuration -----------------------------------------------------------------------
  get state() { return this.#state; }
  get index() { return this.#index; }
  get speed() { return this.#speed; }
  get doc() { return this.#doc; }
  get engine() { return this.#engine; }
  /** True once the engine has delivered at least one word boundary for this document. */
  get wordTimingsAvailable() { return this.#wordsSeen; }

  /** Stops everything and swaps the engine. Prefer switchEngineAtBoundary while reading. */
  setEngine(engine, { player = null, voice } = {}) {
    this.stop();
    this.#install(engine, player, voice);
  }

  /** Switches at the next sentence boundary, never mid-sentence (UX/UI 3.5). */
  switchEngineAtBoundary(engine, { player = null, voice } = {}) {
    if (this.#state === STATES.IDLE || this.#state === STATES.READY) this.setEngine(engine, { player, voice });
    else this.#pendingSwitch = { engine, player, voice };
  }

  #install(engine, player, voice) {
    this.#cancelAudio();
    this.#engine = engine;
    this.#player = player;
    if (voice !== undefined) this.#voiceURI = voice;
    this.#ahead.clear();
    this.#emit('engine', { id: engine.id, kind: engine.kind });
  }

  setRules(compiled) {
    this.#rules = compiled;
    this.#ahead.clear();
  }
  setVoice(uri) {
    if (uri === this.#voiceURI) return;
    this.#voiceURI = uri;
    this.#ahead.clear();
    this.#restartIfActive();
  }
  setSpeed(v) {
    const speed = Math.min(SPEED.MAX, Math.max(SPEED.MIN, Number(v) || 1));
    if (speed === this.#speed) return;
    this.#speed = speed;
    this.#ahead.clear(); // speed is baked into synthesized audio
    this.#restartIfActive();
  }
  setParagraphPause(ms) { this.#pauseMs = Math.max(0, ms); }

  setDocument(doc, startIndex = 0) {
    this.stop();
    this.#doc = doc;
    this.#ahead.clear();
    this.#wordsSeen = false;
    this.#finished = false;
    this.#index = Math.min(Math.max(0, startIndex), Math.max(0, doc.sentences.length - 1));
    this.#emit('position', this.#positionDetail());
  }

  // ---- transport ---------------------------------------------------------------------------
  /** @param {{fromGesture?: boolean}} [opts]  false for auto-start, where Chrome may block audio */
  play({ fromGesture = true } = {}) {
    if (!this.#doc?.sentences.length) return;
    this.#expectGesture = !fromGesture;
    if (this.#state === STATES.PAUSED && !this.#needsRestart) return this.#resume();
    if (this.#finished) {
      this.#finished = false;
      this.#index = 0;
    }
    this.#needsRestart = false;
    this.#speakFrom(this.#index);
  }

  pause() {
    if (this.#state !== STATES.PLAYING && this.#state !== STATES.PREPARING) return;
    if (this.#engine.kind === 'pcm') this.#player?.pause();
    else this.#engine.pause?.();
    this.#setState(STATES.PAUSED);
  }

  togglePlayPause() {
    if (this.#state === STATES.PLAYING || this.#state === STATES.PREPARING) this.pause();
    else this.play();
  }

  stop() {
    this.#gen++;
    clearTimeout(this.#startTimer);
    this.#cancelAudio();
    this.#ahead.clear();
    this.#pendingSwitch = null;
    this.#releaseWaiters();
    this.#needsRestart = false;
    this.#setState(STATES.IDLE);
    this.#emit('word', null);
  }

  next() { this.jumpTo(this.#index + 1); }
  previous() { this.jumpTo(this.#index - 1); }
  repeat() { this.jumpTo(this.#index); }

  nextHeading() {
    const h = this.#doc?.headings.find((x) => x.sentenceIndex > this.#index);
    if (h) this.jumpTo(h.sentenceIndex);
  }
  previousHeading() {
    const list = this.#doc?.headings.filter((x) => x.sentenceIndex < this.#index) ?? [];
    const current = list.at(-1);
    if (current) this.jumpTo(current.sentenceIndex);
  }

  jumpTo(i) {
    if (!this.#doc?.sentences.length) return;
    const index = Math.min(Math.max(0, i), this.#doc.sentences.length - 1);
    this.#finished = false;
    switch (this.#state) {
      case STATES.PLAYING:
      case STATES.PREPARING:
        this.#speakFrom(index);
        break;
      case STATES.PAUSED:
        this.#gen++;
        this.#cancelAudio();
        this.#releaseWaiters();
        this.#index = index;
        this.#needsRestart = true;
        this.#emit('word', null);
        this.#emit('position', this.#positionDetail());
        break;
      default:
        this.#index = index;
        this.#emit('word', null);
        this.#emit('position', this.#positionDetail());
    }
  }

  // ---- internals ---------------------------------------------------------------------------
  #positionDetail() {
    const s = this.#doc?.sentences[this.#index];
    return { index: this.#index, sentence: s ?? null, total: this.#doc?.sentences.length ?? 0 };
  }

  /** Stops whatever is sounding or being prepared, for either kind of engine. */
  #cancelAudio() {
    if (this.#engine.kind === 'pcm') {
      this.#player?.cancel();
      this.#engine.cancelAll?.();
    } else {
      this.#engine.cancel?.();
    }
  }

  #restartIfActive() {
    if (this.#state === STATES.PLAYING || this.#state === STATES.PREPARING) this.#speakFrom(this.#index);
    else if (this.#state === STATES.PAUSED) {
      this.#gen++;
      this.#cancelAudio();
      this.#releaseWaiters();
      this.#needsRestart = true;
    }
  }

  #resume() {
    if (this.#engine.kind === 'pcm') this.#player?.resume();
    else this.#engine.resume?.();
    this.#setState(STATES.PLAYING);
    this.#releaseWaiters();
  }

  #releaseWaiters() {
    for (const r of this.#waiters.splice(0)) r();
  }
  #waitIfPaused(gen) {
    if (this.#state !== STATES.PAUSED || gen !== this.#gen) return Promise.resolve();
    return new Promise((resolve) => this.#waiters.push(resolve));
  }
  #delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async #speakFrom(index) {
    const gen = ++this.#gen;
    clearTimeout(this.#startTimer);
    this.#cancelAudio();
    this.#releaseWaiters();
    this.#index = index;
    this.#emit('word', null);
    this.#emit('position', this.#positionDetail());
    this.#setState(STATES.PREPARING);

    const sentences = this.#doc.sentences;
    try {
      while (gen === this.#gen) {
        await this.#speakSentence(gen);
        if (gen !== this.#gen) return;
        const cur = sentences[this.#index];
        const next = sentences[this.#index + 1];
        // The voice has just finished this sentence: a quiet moment, before any pause and the next sentence.
        if (next) this.#emit('sentence-end', { index: this.#index, sentence: cur, next, nextIndex: this.#index + 1 });
        if (!next) {
          this.#finished = true;
          this.#setState(STATES.IDLE);
          this.#emit('word', null);
          this.#emit('finished');
          return;
        }
        if (next.blockIndex !== cur.blockIndex) {
          const isHeading = this.#doc.blocks[next.blockIndex].type === 'heading';
          const ms = isHeading ? Math.max(this.#pauseMs, PACING.HEADING_PAUSE_MS) : this.#pauseMs;
          if (ms) await this.#delay(ms);
        }
        await this.#waitIfPaused(gen);
        if (gen !== this.#gen) return;
        if (this.#pendingSwitch) {
          const { engine, player, voice } = this.#pendingSwitch;
          this.#pendingSwitch = null;
          this.#install(engine, player, voice);
          this.#emit('engine-switched', { id: engine.id });
        }
        this.#index++;
        this.#emit('word', null);
        this.#emit('position', this.#positionDetail());
      }
    } catch (e) {
      if (gen !== this.#gen || e?.message === CANCELED) return;
      this.#handleEngineError(e);
    }
  }

  #handleEngineError(e) {
    clearTimeout(this.#startTimer);
    const code = e?.message || 'speech-error';
    if (code === 'not-allowed') {
      this.#setState(STATES.READY);
      this.#emit('needs-gesture');
      return;
    }
    this.#setState(STATES.IDLE);
    this.#emit('error', { code, engineId: this.#engine.id, index: this.#index });
  }

  /** Spoken text for sentence i, with pronunciations applied and split to the engine's limit. */
  #prepare(i) {
    const s = this.#doc.sentences[i];
    const { text: spoken, spans } = applyPronunciations(s.text, this.#rules);
    return { s, spans, chunks: spoken.trim() ? splitToLimit(spoken, this.#engine.maxInputUnits, this.#engine.countUnits) : [] };
  }

  /** Audio clips for sentence i (pcm engines). Reuses work already started. */
  #clips(i) {
    if (!this.#ahead.has(i)) {
      const engine = this.#engine;
      const { chunks } = this.#prepare(i);
      const promise = Promise.all(chunks.map((c) => engine.synthesize(c, { voice: this.#voiceURI, speed: this.#speed })));
      promise.catch(() => {}); // a failure is reported where the clips are used
      this.#ahead.set(i, promise);
    }
    return this.#ahead.get(i);
  }

  #prefetch(from) {
    for (let k = 1; k <= LOOKAHEAD; k++) {
      const i = from + k;
      if (i < this.#doc.sentences.length && !this.#ahead.has(i)) this.#clips(i);
    }
    for (const key of this.#ahead.keys()) if (key < from) this.#ahead.delete(key);
  }

  async #speakSentence(gen) {
    if (this.#engine.kind === 'pcm') return this.#speakPcm(gen);
    const { s, spans, chunks } = this.#prepare(this.#index);
    let offset = 0;
    for (const chunk of chunks) {
      if (gen !== this.#gen) return;
      const base = offset;
      if (this.#expectGesture) {
        clearTimeout(this.#startTimer);
        this.#startTimer = setTimeout(() => {
          if (gen !== this.#gen || this.#state !== STATES.PREPARING) return;
          this.#gen++;
          this.#engine.cancel?.();
          this.#setState(STATES.READY);
          this.#emit('needs-gesture');
        }, PACING.START_TIMEOUT_MS);
      }
      await this.#engine.speak(chunk, {
        voiceURI: this.#voiceURI,
        rate: this.#speed,
        onStart: () => {
          if (gen !== this.#gen) return;
          clearTimeout(this.#startTimer);
          this.#expectGesture = false;
          if (this.#state === STATES.PREPARING) this.#setState(STATES.PLAYING);
        },
        onBoundary: ({ charIndex }) => {
          if (gen !== this.#gen) return;
          this.#wordsSeen = true;
          const m = mapToOriginal(spans, base + charIndex);
          const range = m.span ? { start: m.span.oStart, end: m.span.oEnd } : wordAt(s.text, m.index);
          this.#emit('word', range ? { blockId: s.blockId, start: s.start + range.start, end: s.start + range.end } : null);
        },
      });
      offset += chunk.length;
    }
  }

  async #speakPcm(gen) {
    const index = this.#index;
    const wanted = this.#clips(index); // the sentence being spoken goes to the front of the queue
    this.#prefetch(index);
    const clips = await wanted;
    for (const clip of clips) {
      if (gen !== this.#gen) return;
      await this.#player.play(clip.pcm, clip.sampleRate, {
        onStart: () => {
          if (gen === this.#gen && this.#state === STATES.PREPARING) this.#setState(STATES.PLAYING);
          this.#expectGesture = false;
        },
      });
    }
  }
}
