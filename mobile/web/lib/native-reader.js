// SPDX-License-Identifier: GPL-3.0-or-later
// The native reader (Android only): a drop-in for PlaybackController that hands the whole reading queue
// to the Reader plugin (a foreground service), so reading continues with the screen off and shows
// lock-screen controls. It has the same public surface as PlaybackController (setDocument, play, pause,
// jumpTo, next, previous, events 'position', 'word', 'state', 'finished', 'error'), so main.js changes
// very little. See the wiring note at the end of this file.
//
// Voices: ids that start "neural:" are downloadable neural voices; "system:" is the phone's own voice.
// A bare voice URI from the old engine (what prefs.voiceURI holds today) is treated as a system voice.
// The plugin's events (see ReaderPlugin.java): sentence {index, audible}, word {index, start, end},
// voice {voiceId, loading} (a voice change: loading, then heard), state {state: playing|paused|ended|stopped|error}, skip {direction: -1|1}, error {code, index}, voiceProgress {id, phase, done, total}.
// Word offsets are in the SPOKEN text (after pronunciation rules); they are mapped back to the written
// text here, exactly as the old controller did. For neural voices the word timing is an estimate
// (a sentence's time shared out by word length); for the phone voice it is real.
import { PACING, SPEED } from '../../../src/constants.js';
import { applyPronunciations, mapToOriginal } from '../../../src/pronunciation/dictionary.js';
import { wordAt } from '../../../src/playback/sentences.js';
import { STATES } from '../../../src/playback/controller.js';
import { withTimeout } from './timeout.js';

export { STATES };

/** Native pause after a sentence when none is asked for: the plugin uses its own default (neural 150 ms, phone voice 0). */
export const DEFAULT_PAUSE = -1;

/**
 * How long the reader may go without hearing anything from the service before the app checks on it.
 * Starting (a voice loading, a first sentence being made) can take a while; once reading, words arrive
 * every second or two, so a long silence means the service is gone or stuck.
 */
export const WATCH = Object.freeze({ PREPARING_MS: 60_000, PLAYING_MS: 120_000, ASK_MS: 5_000, CALL_MS: 30_000 });

// ---- pure helpers ---------------------------------------------------------------------------------

/** The plugin's voice id for whatever the app has stored. */
export function toVoiceId(value) {
  const v = String(value ?? '');
  if (!v) return 'system:default';
  if (v.startsWith('neural:') || v.startsWith('system:')) return v;
  return `system:${v}`;
}

/** The inverse, for code that still keeps a voiceURI: system voices lose their prefix, neural ones keep it. */
export function fromVoiceId(id) {
  const v = String(id ?? '');
  if (v === 'system:default') return '';
  return v.startsWith('system:') ? v.slice(7) : v;
}

export const isNeuralVoice = (id) => String(id ?? '').startsWith('neural:');

/**
 * What to send to the plugin: the spoken text of every sentence (pronunciation rules applied), the pause
 * after each (longer between blocks, and after headings), and the pronunciation spans needed to map word
 * events back. Mirrors PlaybackController's pacing.
 * @returns {{sentences: {text: string, pauseMs: number}[], spans: object[][]}}
 */
export function buildQueue(doc, rules, { paragraphPauseMs = PACING.PARAGRAPH_PAUSE_MS, headingPauseMs = PACING.HEADING_PAUSE_MS } = {}) {
  const sentences = [];
  const spans = [];
  const list = doc?.sentences ?? [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const { text, spans: sp } = applyPronunciations(s.text, rules);
    const next = list[i + 1];
    let pauseMs = DEFAULT_PAUSE;
    if (next && next.blockIndex !== s.blockIndex) {
      const isHeading = doc.blocks?.[next.blockIndex]?.type === 'heading';
      pauseMs = isHeading ? Math.max(paragraphPauseMs, headingPauseMs) : paragraphPauseMs;
    }
    sentences.push({ text: text.trim() ? text : '', pauseMs });
    spans.push(sp);
  }
  return { sentences, spans };
}

/**
 * A word event from the plugin (offsets in the spoken sentence) as the highlighter wants it:
 * {blockId, start, end} in the written block, or null when it cannot be placed.
 */
export function wordRangeFor(sentence, spans, { start, end }) {
  if (!sentence || !Number.isFinite(start)) return null;
  const m = mapToOriginal(spans ?? [], start);
  const range = m.span ? { start: m.span.oStart, end: m.span.oEnd } : wordAt(sentence.text, m.index);
  void end; // the written range comes from the word at the mapped start
  return range ? { blockId: sentence.blockId, start: sentence.start + range.start, end: sentence.start + range.end } : null;
}

/**
 * Spreads a sentence's speaking time over its words by length (plus one for the gap). Rows are
 * {start, end, startMs, endMs}: character offsets in the text, and time from the sentence start.
 * The plugin (Synth.estimateWords) does the same sum; this copy is for tests and for any web-side preview.
 */
export function estimateWordTimings(text, durationMs) {
  const words = [...String(text ?? '').matchAll(/\S+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const total = words.reduce((n, w) => n + (w.end - w.start) + 1, 0) || 1;
  let acc = 0;
  return words.map((w) => {
    const startMs = Math.floor((acc * durationMs) / total);
    acc += w.end - w.start + 1;
    return { ...w, startMs, endMs: Math.floor((acc * durationMs) / total) };
  });
}

/** 0..1 for a voice download, from a voiceProgress event. Download is most of the work; unpacking has no known size. */
export function progressFraction({ phase, done = 0, total = 0 } = {}) {
  const part = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  if (phase === 'download') return part * 0.9;
  if (phase === 'verify') return 0.9 + part * 0.04;
  if (phase === 'unpack') return 0.96;
  if (phase === 'done') return 1;
  return 0;
}

/** True when the Reader plugin exists on this device (Android app), false in a browser preview. */
export function readerAvailable(capacitor, pluginName = 'Reader') {
  try {
    return Boolean(capacitor?.isNativePlatform?.() && capacitor?.isPluginAvailable?.(pluginName));
  } catch {
    return false;
  }
}

/**
 * Chooses the reading controller: the native reader on the phone, the old per-sentence controller
 * elsewhere (and as the fallback if the plugin is missing).
 * @param {{plugin: object, capacitor: object, fallback: () => object}} o  fallback builds the old controller
 */
export function pickController({ plugin, capacitor, fallback }) {
  return readerAvailable(capacitor) && plugin ? new NativeReader(plugin) : fallback();
}

// ---- the controller -------------------------------------------------------------------------------

export class NativeReader {
  kind = 'native';
  #plugin;
  #doc = null;
  #rules = null;
  #queue = null; // {sentences, spans} for the current document and rules
  #speed = 1;
  #voiceId = 'system:default';
  #pauseMs = PACING.PARAGRAPH_PAUSE_MS;
  #meta = { title: 'Lector', subtitle: '', artworkPath: '' };
  #state = STATES.IDLE;
  #index = 0;
  #loaded = false; // the plugin holds the current queue
  #finished = false;
  #awaitingAudio = false;
  #wordsSeen = false;
  #held = false; // the document that just ended had Up next behind it, so the service is still in the foreground
  #chain = false; // an Up next item is queued: when this one ends, the service stays in the foreground for the hand-over
  #sampling = false; // a short voice sample is playing; the reading queue is not
  #listeners = new Map();
  #handles = [];
  #op = Promise.resolve(); // plugin calls run in order
  #watch = 0; // the watchdog timer: silence from the service while reading means it should be asked what it is doing
  #watchLimits;

  /** @param {object} plugin  the registered Reader plugin (injected so tests can fake it) */
  constructor(plugin, { watch = WATCH } = {}) {
    this.#plugin = plugin;
    this.#watchLimits = { ...WATCH, ...watch };
    const on = (name, fn) => {
      try {
        const h = plugin.addListener?.(name, fn);
        if (h) this.#handles.push(h);
      } catch { /* a plugin without events still plays */ }
    };
    on('sentence', (e) => this.#onSentence(e));
    on('word', (e) => this.#onWord(e));
    on('state', (e) => this.#onState(e));
    on('error', (e) => this.#onError(e));
    on('skip', (e) => this.#onSkip(e));
    on('voice', (e) => this.#onVoice(e));
    on('voiceProgress', (e) => this.#emit('voice-progress', { ...e, fraction: progressFraction(e) }));
  }

  // ---- events (same shape as PlaybackController) ----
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
    if (s === STATES.PLAYING || s === STATES.PREPARING) this.#heard();
    else this.#quiet();
  }

  /** Something arrived from the service: it is alive. Starts or restarts the silence timer while reading. */
  #heard() {
    clearTimeout(this.#watch);
    this.#watch = 0;
    if (this.#sampling || (this.#state !== STATES.PLAYING && this.#state !== STATES.PREPARING)) return;
    const ms = this.#state === STATES.PREPARING ? this.#watchLimits.PREPARING_MS : this.#watchLimits.PLAYING_MS;
    this.#watch = setTimeout(() => this.#checkOnService(), ms);
  }
  #quiet() {
    clearTimeout(this.#watch);
    this.#watch = 0;
  }

  /**
   * The service has said nothing for a long time while we think it is reading. Ask it. If it agrees it is playing,
   * carry on waiting. If it is paused, finished or gone, the screen is brought into line with it; if it does not
   * answer, reading is ended with an error the screen can show. Never leaves "playing" showing over silence.
   */
  async #checkOnService() {
    this.#watch = 0;
    if (this.#state !== STATES.PLAYING && this.#state !== STATES.PREPARING) return;
    let s = null;
    try {
      s = await withTimeout(Promise.resolve(this.#plugin.state?.()), this.#watchLimits.ASK_MS, 'The reader');
    } catch {
      s = null;
    }
    if (this.#state !== STATES.PLAYING && this.#state !== STATES.PREPARING) return;
    if (s?.state === 'playing' && this.#loaded) {
      if (this.#state === STATES.PREPARING) { this.#awaitingAudio = false; this.#setState(STATES.PLAYING); }
      this.#heard();
      return;
    }
    if (s?.state === 'paused' && this.#loaded) { this.#awaitingAudio = false; this.#setState(STATES.PAUSED); return; }
    if (s?.state === 'ended') { this.#onState({ state: 'ended' }); return; }
    // Idle, stopped, an error, or no answer at all: the service is not reading.
    this.#onError({ code: 'stalled', index: this.#index });
  }

  /** Detaches the plugin listeners (tests, and if the app ever tears the reader down). */
  async dispose() {
    for (const h of this.#handles.splice(0)) (await h)?.remove?.();
  }

  // ---- configuration ----
  get state() { return this.#state; }
  get index() { return this.#index; }
  get speed() { return this.#speed; }
  get doc() { return this.#doc; }
  get engine() { return { id: 'native', label: 'Phone reader', kind: 'native' }; }
  get wordTimingsAvailable() { return this.#wordsSeen; }
  get voiceId() { return this.#voiceId; }

  /** Lock-screen text and artwork. Takes effect the next time the queue is loaded (next play after a document or voice change). */
  setMeta({ title, subtitle, artworkPath } = {}) {
    this.#meta = { title: title || 'Lector', subtitle: subtitle || '', artworkPath: artworkPath || '' };
    this.#loaded = false;
  }

  setRules(compiled) {
    this.#rules = compiled;
    this.#queue = null;
    this.#invalidate();
  }

  setVoice(value) {
    const id = toVoiceId(value);
    if (id === this.#voiceId) return;
    this.#voiceId = id;
    if (this.#loaded) this.#run(() => this.#plugin.setVoice({ voiceId: id }));
  }

  setSpeed(v) {
    const speed = Math.min(SPEED.MAX, Math.max(SPEED.MIN, Number(v) || 1));
    if (speed === this.#speed) return;
    this.#speed = speed;
    // A slider dragged fast queues many calls; each one sends the latest speed, and the ones after it find nothing to do.
    if (this.#loaded) this.#run(() => this.#sendRate());
  }

  #sentRate = null;
  #sendRate() {
    if (this.#sentRate === this.#speed) return undefined;
    this.#sentRate = this.#speed;
    return this.#plugin.setRate({ rate: this.#speed });
  }

  setParagraphPause(ms) {
    this.#pauseMs = Math.max(0, ms);
    this.#queue = null;
    this.#invalidate();
  }

  /**
   * Tells the service an Up next item follows this one, so when this document ends it keeps the foreground
   * notification and the wake lock for a short while. The next item can then start with the screen off.
   */
  setChain(on) {
    const v = Boolean(on);
    if (v === this.#chain) return;
    this.#chain = v;
    this.#run(() => this.#plugin.holdOnEnd?.({ on: v }));
  }

  setDocument(doc, startIndex = 0) {
    // Straight after the end of a document with Up next behind it, the service is kept alive for the next one.
    this.stop({ keepService: this.#held && this.#finished });
    this.#held = false;
    this.#doc = doc;
    this.#queue = null;
    this.#wordsSeen = false;
    this.#finished = false;
    this.#index = Math.min(Math.max(0, startIndex), Math.max(0, (doc?.sentences.length ?? 1) - 1));
    this.#emit('position', this.#positionDetail());
  }

  // ---- transport ----
  play(/* { fromGesture } is irrelevant: the service needs no tap to start */) {
    if (!this.#doc?.sentences.length) return;
    this.#sampling = false;
    if (this.#state === STATES.PLAYING || this.#state === STATES.PREPARING) return;
    if (this.#finished) {
      this.#finished = false;
      this.#index = 0;
      this.#loaded = false; // simplest: reload from the top
      this.#emit('position', this.#positionDetail());
    }
    const resuming = this.#state === STATES.PAUSED && this.#loaded;
    this.#awaitingAudio = !resuming;
    this.#setState(resuming ? STATES.PLAYING : STATES.PREPARING);
    this.#run(async () => {
      await this.#ensureLoaded();
      await this.#plugin.play();
    });
  }

  pause() {
    if (this.#state !== STATES.PLAYING && this.#state !== STATES.PREPARING) return;
    this.#setState(STATES.PAUSED);
    this.#run(() => this.#plugin.pause());
  }

  togglePlayPause() {
    if (this.#state === STATES.PLAYING || this.#state === STATES.PREPARING) this.pause();
    else this.play();
  }

  stop({ keepService = false } = {}) {
    const was = this.#loaded;
    this.#loaded = false;
    this.#awaitingAudio = false;
    this.#setState(STATES.IDLE);
    this.#emit('word', null);
    if (was && !keepService) this.#run(() => this.#plugin.stop());
  }

  /** Sleep timer: fades the voice out, then pauses (the phone voice stops at the end of the sentence). */
  fadeOutAndPause(ms = 3000) {
    // Still starting up: there is nothing to fade yet, and the timer must not be lost. Pause now.
    if (this.#state === STATES.PREPARING) return this.pause();
    if (this.#state !== STATES.PLAYING) return;
    this.#run(() => this.#plugin.fadeOutAndPause({ ms }));
  }

  next() { this.jumpTo(this.#index + 1); }
  previous() { this.jumpTo(this.#index - 1); }
  repeat() { this.jumpTo(this.#index); }

  nextHeading() {
    const h = this.#doc?.headings.find((x) => x.sentenceIndex > this.#index);
    if (h) this.jumpTo(h.sentenceIndex);
  }
  previousHeading() {
    const current = (this.#doc?.headings.filter((x) => x.sentenceIndex < this.#index) ?? []).at(-1);
    if (current) this.jumpTo(current.sentenceIndex);
  }

  jumpTo(i) {
    if (!this.#doc?.sentences.length) return;
    const index = Math.min(Math.max(0, i), this.#doc.sentences.length - 1);
    this.#finished = false;
    this.#index = index;
    this.#emit('word', null);
    this.#emit('position', this.#positionDetail());
    if (this.#loaded) this.#run(() => this.#plugin.seek({ index }));
  }

  // ---- voices (thin pass-through for the Voices screen) ----
  /**
   * Speaks a short sample in a voice (the Voices screen). It replaces whatever the service holds, so the
   * reading queue loads again on the next play; the position is kept. The sample's own events are not
   * passed on as reading events. Resolves when the sample has started.
   */
  async sample(text, voiceId = this.#voiceId) {
    this.stop();
    this.#sampling = true;
    try {
      await this.#run(async () => {
        await this.#plugin.load({ sentences: [{ text: String(text ?? ''), pauseMs: 0 }], start: 0, voiceId: toVoiceId(voiceId), rate: this.#speed, title: 'Voice sample', subtitle: 'Lector', artworkPath: '' });
        await this.#plugin.play();
      });
    } catch (e) {
      this.#sampling = false;
      throw e;
    }
  }
  stopSample() {
    if (!this.#sampling) return;
    this.#sampling = false;
    this.#run(() => this.#plugin.stop());
  }
  get sampling() { return this.#sampling; }

  voices() { return this.#plugin.voices().then((r) => r?.voices ?? []); }
  installVoice(id) { return this.#plugin.installVoice({ id }); }
  cancelVoiceInstall(id) { return this.#plugin.cancelVoiceInstall({ id }); }
  removeVoice(id) { return this.#plugin.removeVoice({ id }); }

  /** Picks up where the service is (the app came back from the background, or the lock screen moved things). */
  async resync() {
    let s = null;
    try {
      s = await withTimeout(Promise.resolve(this.#plugin.state?.()), this.#watchLimits.ASK_MS, 'The reader');
    } catch {
      return; // no answer: the silence timer decides if it matters
    }
    if (!s || !this.#doc || this.#sampling) return;
    const live = this.#state === STATES.PLAYING || this.#state === STATES.PREPARING;
    if (s.state === 'playing' && this.#loaded) this.#setState(STATES.PLAYING);
    else if (s.state === 'paused' && this.#loaded && live) this.#setState(STATES.PAUSED);
    else if ((s.state === 'idle' || s.state === 'stopped') && this.#loaded && !(s.count > 0)) {
      // The service was killed and has nothing loaded: what we remember as loaded is gone. The place is kept; the next play loads again.
      this.#loaded = false;
      this.#awaitingAudio = false;
      this.#setState(STATES.IDLE);
      this.#emit('word', null);
      return;
    } else if (s.state === 'error' && live) {
      this.#onError({ code: 'speech-error', index: this.#index });
      return;
    }
    if (this.#loaded && Number.isInteger(s.index) && s.index !== this.#index && s.index >= 0 && s.index < (this.#doc?.sentences.length ?? 0)) this.#moveTo(s.index);
    if (live) this.#heard();
  }

  // ---- internals ----
  #positionDetail() {
    const s = this.#doc?.sentences[this.#index];
    return { index: this.#index, sentence: s ?? null, total: this.#doc?.sentences.length ?? 0 };
  }

  /** Serialises plugin calls; a failure is reported once and does not break the chain. */
  #run(fn) {
    // A call to the plugin that never comes back must not freeze every call after it (pause, stop, seek).
    this.#op = this.#op.then(() => withTimeout(Promise.resolve().then(fn), this.#watchLimits.CALL_MS, 'The reader')).catch((e) => this.#onError({ code: e?.name === 'TimeoutError' ? 'stalled' : (e?.message || 'speech-error') }));
    return this.#op;
  }

  /** Queue contents changed (rules or pause): the service must be loaded again; keep playing if it was. */
  #invalidate() {
    if (!this.#loaded) return;
    const resume = this.#state === STATES.PLAYING || this.#state === STATES.PREPARING;
    this.#loaded = false;
    if (resume) {
      // Load again from the current sentence and carry on, without the state flickering.
      this.#awaitingAudio = true;
      this.#run(async () => {
        await this.#ensureLoaded();
        await this.#plugin.play();
      });
    }
  }

  async #ensureLoaded() {
    if (this.#loaded) return;
    if (!this.#queue) {
      this.#queue = buildQueue(this.#doc, this.#rules, { paragraphPauseMs: this.#pauseMs });
    }
    await this.#plugin.load({
      sentences: this.#queue.sentences,
      start: this.#index,
      voiceId: this.#voiceId,
      rate: (this.#sentRate = this.#speed),
      title: this.#meta.title,
      subtitle: this.#meta.subtitle,
      artworkPath: this.#meta.artworkPath,
    });
    this.#loaded = true;
  }

  #moveTo(index) {
    this.#index = index;
    this.#emit('word', null);
    this.#emit('position', this.#positionDetail());
  }

  #audioReached() {
    if (this.#awaitingAudio && this.#state === STATES.PREPARING) {
      this.#awaitingAudio = false;
      this.#setState(STATES.PLAYING);
    }
  }

  #onSentence({ index, audible } = {}) {
    if (this.#sampling) return;
    this.#heard();
    // Nothing is loaded: this is a late event from a queue we have already let go of (a stop, a new document, a reload).
    if (!this.#loaded) return;
    if (!this.#doc || !Number.isInteger(index) || index < 0 || index >= this.#doc.sentences.length) return;
    if (index !== this.#index) {
      const prev = this.#index;
      if (this.#state === STATES.PLAYING) {
        this.#emit('sentence-end', { index: prev, sentence: this.#doc.sentences[prev], next: this.#doc.sentences[index], nextIndex: index });
      }
      this.#moveTo(index);
    }
    if (audible !== false) this.#audioReached();
  }

  /** The service is loading a new voice (loading: true), or its first sound has just played (loading: false). */
  #onVoice({ voiceId, loading, slow } = {}) {
    if (this.#sampling) return;
    this.#heard();
    this.#emit('voice-status', { voiceId: String(voiceId ?? ''), loading: Boolean(loading), slow: Boolean(slow) });
  }

  #onWord({ index, start, end } = {}) {
    if (this.#sampling) return;
    this.#heard();
    if (!this.#loaded) return; // late word from a queue we have let go of
    const s = this.#doc?.sentences[index];
    if (!s) return;
    this.#wordsSeen = true;
    this.#audioReached();
    this.#emit('word', wordRangeFor(s, this.#queue?.spans[index], { start, end }));
  }

  #onState({ state } = {}) {
    this.#heard();
    if (this.#sampling) {
      if (state === 'ended') this.#sampling = false; // 'stopped' may be the stop that came just before the sample
      return;
    }
    if (!this.#doc) return;
    // Late word from a queue we have let go of (stopped, replaced, reloading): it must not move the screen.
    // 'stopped' stays honoured, because it is also how a dead service is reported. The one exception is a start
    // that is still loading: the stop it answers was our own, issued just before.
    if (!this.#loaded && state !== 'stopped') return;
    if (state === 'stopped' && !this.#loaded && this.#state === STATES.PREPARING) return;
    if (state === 'playing') {
      if (this.#state !== STATES.PREPARING) this.#setState(STATES.PLAYING); // started from the lock screen
    } else if (state === 'paused') {
      if (this.#state === STATES.PLAYING || this.#state === STATES.PREPARING) this.#setState(STATES.PAUSED); // headphones, a call, the lock screen
    } else if (state === 'ended') {
      this.#finished = true;
      this.#held = this.#chain;
      this.#awaitingAudio = false;
      this.#setState(STATES.IDLE);
      this.#emit('word', null);
      this.#emit('finished');
    } else if (state === 'stopped') {
      this.#loaded = false;
      this.#awaitingAudio = false;
      this.#setState(STATES.IDLE);
      this.#emit('word', null);
    }
  }

  /** Lock screen, headphones or car asked to skip: the app decides how far (it knows the setting), see main.js. */
  #onSkip({ direction } = {}) {
    if (this.#sampling || !this.#doc) return;
    this.#emit('skip', { direction: Number(direction) < 0 ? -1 : 1 });
  }

  #onError({ code, index } = {}) {
    if (this.#sampling) {
      this.#sampling = false;
      this.#emit('sample-error', { code: code || 'speech-error' });
      return;
    }
    this.#awaitingAudio = false;
    // The service stopped reading when it reported the error; what it held is not to be trusted. The next play loads the queue again from here.
    this.#loaded = false;
    this.#setState(STATES.IDLE);
    this.#emit('word', null);
    // 'not-installed' means the chosen neural voice was removed: the caller should fall back to a phone voice.
    this.#emit('error', { code: code || 'speech-error', engineId: 'native', index: index ?? this.#index });
  }
}

// ---- WIRING NOTE (mobile/web/main.js, owned by the UI wave) -------------------------------------------
// 1. Plugin and controller. Next to the other registerPlugin calls:
//        const Reader = registerPlugin('Reader');
//        import { pickController, fromVoiceId } from './lib/native-reader.js';
//    Replace
//        const engine = new NativeTtsEngine(TextToSpeech);
//        const controller = new PlaybackController(engine);
//    with
//        const engine = new NativeTtsEngine(TextToSpeech);   // still used to list phone voices and as the fallback
//        const controller = pickController({ plugin: Reader, capacitor: Capacitor, fallback: () => new PlaybackController(engine) });
//    Everything that calls controller.setDocument / play / pause / jumpTo / next / previous / setSpeed /
//    setVoice / setRules / setParagraphPause / stop and listens to 'position', 'word', 'state', 'finished',
//    'error', 'sentence-end' keeps working unchanged. 'needs-gesture' never fires natively.
// 2. Voice. controller.setVoice() takes "neural:..." or "system:..." ids, or a bare phone voiceURI (as
//    prefs.voiceURI holds today). Voices screen: controller.voices(), installVoice(id), removeVoice(id),
//    and controller.on('voice-progress', ({id, fraction}) => ...). Only the native reader has these, so
//    guard with `controller.kind === 'native'`. Keep neural voices out of the list in a browser preview.
// 3. Highlights. The plugin's {index} is the index into doc.sentences (the order setDocument was given),
//    so surface.setSentence(doc.sentences[index]) is exactly what the 'position' event already does. Word
//    events become {blockId, start, end} through the same pronunciation mapping the old controller used.
//    Nothing in main.js maps indexes itself.
// 4. Lock screen. Call controller.setMeta({title, subtitle, artworkPath}) just before controller.setDocument()
//    (the title is the item's title; subtitle e.g. author or site; artworkPath is a file path of a JPEG or PNG,
//    for example a saved cover). For the book cover stored as a Blob, write it to the app cache with
//    @capacitor/filesystem or leave it out.
// 5. Sleep timer. For "fade out" call controller.fadeOutAndPause(ms) when the timer ends (check
//    typeof controller.fadeOutAndPause === 'function' because the old controller lacks it); keep the
//    existing controller.pause() path for "end of section".
// 6. Errors. controller.on('error') now also gets codes 'not-installed' (the neural voice was removed:
//    fall back with controller.setVoice('system:default') and say so), 'synthesis-failed', 'focus' (another
//    app holds the audio) besides 'voice-unavailable' and 'speech-error'.
// 7. App returning to the foreground. On App 'resume' call controller.resync() to pick up changes made
//    from the lock screen (the plugin events may have been dropped while the WebView was paused).
// 8. Do NOT also run keep-awake for audio: the service holds its own wake lock. Keep it only for the screen if wanted.
// 9. The old keepAlive/mini-player logic is unaffected: it reads controller.state.
