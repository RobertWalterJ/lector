// SPDX-License-Identifier: GPL-3.0-or-later
// Lector's sound identity: a reading room. Paper, card, wood, cloth, a pencil and one soft felt-tipped bell.
// Every sound is synthesized with Web Audio (no audio files), all in F major pentatonic (F A C D G), through one
// shared chain: bus -> dry + short synthetic reverb (about 18%) -> compressor -> master volume. One AudioContext,
// made on the first user gesture. Same family as Bloom's sound system, softer and lower.
//
// Lector's whole job is a voice reading aloud, so nothing here may mask speech:
//  - UI sounds are very short and quiet.
//  - While the voice is speaking (setSpeaking(true)) only the reading cues play (section, page, skip), ducked,
//    and main.js times them in the gap between two sentences. Taps, bookmarks and the rest wait for silence.
//  - The room tone sits well under a voice and runs only while reading plays and the page is visible.
//  - This module never asks Android for audio focus. Web Audio in the WebView does not take focus in
//    current Chrome; the native text-to-speech plays on its own stream.
// Mode, volume and switches are per phone (localStorage lector-sound). Mode and settings are plain data:
// the pure helpers at the top are what the tests cover; the engine below needs a browser.

export const SOUND_KEY = 'lector-sound';
export const VOLS = Object.freeze([0.2, 0.4, 0.6, 0.8, 1]);
export const MODES = Object.freeze(['full', 'simple', 'off']);
export const ROOMS = Object.freeze(['room', 'rain', 'fire']);
export const DEFAULTS = Object.freeze({ mode: 'simple', vol: 2, room: false, roomVariant: 'room', skipTick: false, vibration: true });

/* ---------- the key: F major pentatonic ---------- */
const SEMI = { C: 0, D: 2, F: 5, G: 7, A: 9 };
export const KEY_NOTES = Object.freeze(['F', 'A', 'C', 'D', 'G']);
/** Frequency of a note name in the key ("F4", "A3"). Names outside F A C D G throw, which keeps every sound in key. */
export function noteFreq(name) {
  const m = /^([A-G])(\d)$/.exec(String(name));
  if (!m || !(m[1] in SEMI)) throw new Error(`not in F major pentatonic: ${name}`);
  return 440 * Math.pow(2, (12 * (+m[2] + 1) + SEMI[m[1]] - 69) / 12);
}
/** True when a frequency sits on a note of the key (any octave), within a few cents. */
export function inKey(freq) {
  if (!(freq > 0)) return false;
  const semis = 12 * Math.log2(freq / 440) + 9; // semitones above C, any octave
  const pc = ((semis % 12) + 12) % 12;
  return Object.values(SEMI).some((s) => Math.min(Math.abs(pc - s), 12 - Math.abs(pc - s)) < 0.05);
}

/* ---------- which sounds exist, and which play when ---------- */
export const SOUND_NAMES = Object.freeze(['tap', 'play', 'pause', 'detent', 'section', 'page', 'skip', 'finish', 'bookmark', 'highlight', 'note', 'saved', 'delete', 'undo', 'open', 'sleep', 'update', 'error', 'scape']);
/** Reading cues: the only sounds allowed while the voice is speaking. */
export const READING_CUES = Object.freeze(new Set(['section', 'page', 'skip']));
/** Simple mode: clean ticks and chimes only. No textures, no room tone. */
export const SIMPLE = Object.freeze(new Set(['tap', 'play', 'pause', 'detent', 'section', 'finish', 'sleep', 'update', 'error']));
export const FULL_ONLY = Object.freeze(new Set(['page', 'skip', 'scape']));
const DUCK = 0.55;

/** Whether a sound should play. ctx: {speaking, force, scrub}. force is the Sound lab (it ignores Simple, not Off). */
/** Marking something while the voice reads is the moment feedback matters most: these play, ducked. */
const MARKS = new Set(['bookmark', 'highlight', 'note']);

export function shouldPlay(name, cfg, ctx = {}) {
  if (!SOUND_NAMES.includes(name) || !cfg || cfg.mode === 'off') return false;
  if (ctx.force) return true;
  if (FULL_ONLY.has(name) && cfg.mode !== 'full') return false;
  if (cfg.mode === 'simple' && !SIMPLE.has(name)) return false;
  if (name === 'skip' && !cfg.skipTick) return false;
  if (ctx.speaking && !READING_CUES.has(name) && !MARKS.has(name) && !(name === 'detent' && ctx.scrub)) return false;
  return true;
}
/** Level multiplier: reading cues and scrub ticks while the voice speaks sit lower. */
export const duckFor = (speaking) => (speaking ? DUCK : 1);

/**
 * The reading cues for the gap before the next sentence, in order. Entering a heading wins over a page turn
 * (one cue per gap); a skipped citation ticks after it. Filtering by mode happens in shouldPlay.
 * @param {{nextIsHeading?: boolean, pageChanged?: boolean, skipped?: boolean}} b
 */
export function boundaryCues({ nextIsHeading = false, pageChanged = false, skipped = false } = {}) {
  const out = [];
  if (nextIsHeading) out.push('section');
  else if (pageChanged) out.push('page');
  if (skipped) out.push('skip');
  return out;
}

/** Light vibration in ms for the sounds that answer a press. Reading cues never buzz, and play and pause keep the buzz their buttons already have. 0 means none. */
export function hapticFor(name) {
  return { bookmark: 10, highlight: 8, note: 10, saved: 10, delete: 12, undo: 8, open: 6 }[name] ?? 0;
}

/** Settings from whatever was stored: anything unknown falls back to the default. */
export function sanitizeSound(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const vol = Number.isInteger(p.vol) && p.vol >= 0 && p.vol < VOLS.length ? p.vol : DEFAULTS.vol;
  const bool = (v, f) => (typeof v === 'boolean' ? v : f);
  return {
    mode: MODES.includes(p.mode) ? p.mode : DEFAULTS.mode,
    vol,
    room: bool(p.room, DEFAULTS.room),
    roomVariant: ROOMS.includes(p.roomVariant) ? p.roomVariant : DEFAULTS.roomVariant,
    skipTick: bool(p.skipTick, DEFAULTS.skipTick),
    vibration: bool(p.vibration, DEFAULTS.vibration),
  };
}

/** The room tone should be running now. */
export function roomWanted(cfg, { unlocked, hidden, holds, demo }) {
  if (!unlocked || hidden || cfg.mode === 'off') return false;
  if (demo) return true;
  return cfg.mode === 'full' && cfg.room && holds > 0;
}

/* ---------- the Sound lab: [id, label, one-line description, full only] ---------- */
export const LAB = Object.freeze([
  ['tap', 'Tap', 'A muted card click on buttons and rows', false],
  ['play', 'Play', 'A soft wooden click, rising', false],
  ['pause', 'Pause', 'A soft wooden click, falling', false],
  ['detent', 'Detent', 'A ratchet tick on scales and across headings in the scrubber', false],
  ['section', 'New section', 'One low felt bell as the reading enters a heading', false],
  ['page', 'New page', 'A very soft paper turn as the reading crosses a page', true],
  ['skip', 'Skipped citation', 'A barely audible tick where academic mode skips something', true],
  ['finish', 'Finish', 'Three notes falling, then resolving, when the text ends', false],
  ['bookmark', 'Bookmark', 'A ribbon flick and a small tick', true],
  ['highlight', 'Highlight', 'A short pencil stroke', true],
  ['note', 'Note saved', 'Pencil, then a soft tap', true],
  ['saved', 'Saved for later', 'A card sliding into a shelf', true],
  ['delete', 'Remove', 'A soft paper tear', true],
  ['undo', 'Undo', 'The tear, reversed, with a tiny bell', true],
  ['open', 'Open', 'A book cover opening', true],
  ['sleep', 'Sleep timer', 'Two gentle notes when the timer ends', false],
  ['update', 'Update ready', 'Two soft notes', false],
  ['error', 'Error', 'A soft, low two-tone', false],
  ['scape', 'Room tone', 'Five seconds of the chosen room tone', true],
].map(([id, label, desc, full]) => Object.freeze({ id, label, desc, full })));

/* Loudness trims, estimated by ear-model; tune on the phone. Everything is meant to sit under a voice. */
const TRIM = { tap: 1.8, play: 1.6, pause: 1.6, detent: 1.6, section: 1, page: 1.3, skip: 1.2, finish: 0.7, bookmark: 1.6, highlight: 1.4, note: 1.4, saved: 1.3, delete: 1.6, undo: 1.2, open: 1.3, sleep: 0.7, update: 0.7, error: 0.9 };

/* ================= engine (browser only) ================= */
const HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';
const rnd = (a, b) => a + Math.random() * (b - a);
const store = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const readCfg = () => { try { return sanitizeSound(JSON.parse(store()?.getItem(SOUND_KEY) ?? 'null')); } catch { return sanitizeSound(null); } };
const cfg = readCfg();
const save = () => { try { store()?.setItem(SOUND_KEY, JSON.stringify(cfg)); } catch { /* ignore */ } };

let trim = 1;
let ctx = null;
let bus = null;
let master = null;
let unlocked = false;
let speaking = false;
let lastTap = 0;
const nbuf = new WeakMap();
const noise = () => {
  let b = nbuf.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    nbuf.set(ctx, b);
  }
  return b;
};
const env = (g, t, peak, atk, dec) => {
  const p = g.gain;
  p.setValueAtTime(0.0001, t);
  p.linearRampToValueAtTime(peak * trim, t + atk);
  p.exponentialRampToValueAtTime(0.0001, t + atk + dec);
};

/** Shared chain: bus -> (dry + a short, dark reverb at 18%) -> compressor -> master. */
function chain(c, vol) {
  const b = c.createGain();
  const conv = c.createConvolver();
  const wet = c.createGain();
  const comp = c.createDynamicsCompressor();
  const m = c.createGain();
  const sr = c.sampleRate;
  const len = Math.floor(sr * 1.2);
  const ir = c.createBuffer(2, len, sr);
  const a = 1 - Math.exp((-2 * Math.PI * 3800) / sr); // darker than Bloom's room
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let y = 0;
    let e = 0;
    for (let i = 0; i < len; i++) { y += a * ((Math.random() * 2 - 1) * Math.exp((-i / sr) * 5.5) - y); d[i] = y; e += y * y; }
    const k = 1 / Math.sqrt(e);
    for (let i = 0; i < len; i++) d[i] *= k;
  }
  conv.normalize = false;
  conv.buffer = ir;
  wet.gain.value = 0.18;
  comp.threshold.value = -20;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.15;
  m.gain.value = vol;
  b.connect(comp); b.connect(conv); conv.connect(wet); wet.connect(comp); comp.connect(m); m.connect(c.destination);
  return { bus: b, master: m };
}
const level = () => VOLS[cfg.vol] * 0.75;
function ensure() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    if (!ctx) {
      ctx = new AC({ latencyHint: 'interactive' });
      const c = chain(ctx, level());
      bus = c.bus;
      master = c.master;
    }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return ctx.state !== 'closed';
  } catch { return false; }
}

/* ---------- building blocks ---------- */
function tone(type, f, t, dec, peak, o = {}) {
  const x = ctx.createOscillator();
  const g = ctx.createGain();
  const atk = o.atk || 0.002;
  x.type = type;
  x.frequency.setValueAtTime(f, t);
  if (o.to) x.frequency.exponentialRampToValueAtTime(o.to, t + atk + dec);
  env(g, t, peak, atk, dec);
  x.connect(g); g.connect(o.dest || bus);
  x.start(t); x.stop(t + atk + dec + 0.03);
}
/** Filtered noise. fs is one frequency or a path of them spread over dur. */
function hiss(t, dur, peak, type, fs, Q, o = {}) {
  const s = ctx.createBufferSource();
  const f = ctx.createBiquadFilter();
  const g = ctx.createGain();
  const atk = o.atk || 0.004;
  const path = [].concat(fs);
  s.buffer = noise(); s.loop = true; f.type = type; f.Q.value = Q;
  f.frequency.setValueAtTime(path[0], t);
  path.slice(1).forEach((x, i) => f.frequency.exponentialRampToValueAtTime(x, t + (dur * (i + 1)) / (path.length - 1)));
  env(g, t, peak, atk, Math.max(0.005, dur - atk));
  s.connect(f); f.connect(g); g.connect(o.dest || bus);
  s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.03);
}
/** The felt bell: a sine and two soft partials under a low-pass, slow attack so it has no edge. */
function felt(f, t, dec, peak) {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 2200;
  lp.connect(bus);
  [[1, 1, 1], [2, 0.38, 0.6], [3, 0.12, 0.35]].forEach(([r, p, d]) => {
    const g = ctx.createGain();
    const x = ctx.createOscillator();
    x.frequency.value = f * r;
    env(g, t, peak * p, 0.012, dec * d);
    x.connect(g); g.connect(lp);
    x.start(t); x.stop(t + 0.012 + dec * d + 0.05);
  });
}
/** A wooden click: a short sine knock plus a breath of noise. */
function knock(f, t, peak, to) {
  tone('sine', f, t, 0.03, peak, { to: to || f * 0.7, atk: 0.001 });
  hiss(t, 0.012, peak * 0.4, 'bandpass', 1800, 1.2, { atk: 0.0008 });
}
const tick = (f, t, peak) => { tone('sine', f, t, 0.012, peak, { atk: 0.001 }); tone('sine', f * 2.76, t, 0.01, peak * 0.25, { atk: 0.001 }); };
const thump = (t, f, peak) => { tone('sine', f, t, 0.12, peak, { to: f * 0.6, atk: 0.004 }); hiss(t, 0.04, peak * 0.3, 'lowpass', 420, 0.7, { atk: 0.003 }); };
/** Paper tear: tiny noise grains, bright to dull going down, dull to bright going up. Warmer than Bloom's. */
function rip(t, up, n, span, gain) {
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    hiss(t + x * span + rnd(0, 0.006), rnd(0.006, 0.016), rnd(0.5, 1) * gain * (up ? 0.4 + x * 0.8 : 1.1 - x * 0.7), 'bandpass', 1300 + (up ? x : 1 - x) * 2400, 1.1, { atk: 0.001 });
  }
  hiss(t, span, gain * 0.3, 'bandpass', up ? [1300, 3700] : [3700, 1300], 0.8, { atk: span * 0.25 });
}
const pencil = (t, strokes, gain) => {
  for (let i = 0; i < strokes; i++) hiss(t + i * 0.018 + rnd(0, 0.004), rnd(0.012, 0.024), gain * rnd(0.6, 1), 'bandpass', rnd(2600, 4600), 3.5, { atk: 0.002 });
};
const DET = ['F4', 'G4', 'A4', 'C5', 'D5', 'F5', 'G5'].map(noteFreq);

/* ---------- the sounds: (t, arg) ---------- */
const V = {
  tap(t) { hiss(t, 0.012, 0.05, 'bandpass', rnd(1300, 1800), 1.0, { atk: 0.0008 }); tone('sine', 150, t, 0.02, 0.05, { to: 90, atk: 0.001 }); },
  play(t) { knock(noteFreq('F4'), t, 0.11, noteFreq('A4')); },
  pause(t) { knock(noteFreq('A4'), t, 0.1, noteFreq('F4')); },
  detent(t, i) { tick(DET[(i || 0) % DET.length], t, 0.08); },
  section(t) { felt(noteFreq('F3'), t, 1.6, 0.14); },
  page(t) { hiss(t, 0.24, 0.03, 'bandpass', [800, 2400, 1300], 0.7, { atk: 0.07 }); hiss(t + 0.17, 0.03, 0.02, 'highpass', 3000, 0.7, { atk: 0.002 }); },
  skip(t) { tone('sine', noteFreq('G5'), t, 0.008, 0.035, { atk: 0.0008 }); },
  finish(t) { [['D5', 0, 0.8], ['A4', 0.22, 0.8], ['F4', 0.46, 2.2]].forEach(([k, dt, dec]) => felt(noteFreq(k), t + dt, dec, 0.15)); },
  bookmark(t) { hiss(t, 0.08, 0.05, 'highpass', [1500, 4200], 0.7, { atk: 0.02 }); tick(noteFreq('A4'), t + 0.085, 0.07); },
  highlight(t) { pencil(t, 9, 0.05); },
  note(t) { pencil(t, 5, 0.045); thump(t + 0.14, 135, 0.1); },
  saved(t) { hiss(t, 0.17, 0.045, 'bandpass', [1100, 2200], 0.8, { atk: 0.05 }); thump(t + 0.17, 110, 0.14); },
  delete(t) { rip(t, false, 22, 0.28, 0.06); },
  undo(t) { rip(t, true, 14, 0.2, 0.05); felt(noteFreq('A5'), t + 0.2, 0.4, 0.04); },
  open(t) { thump(t, 90, 0.16); hiss(t + 0.05, 0.2, 0.035, 'bandpass', [900, 2200, 1400], 0.8, { atk: 0.05 }); },
  sleep(t) { felt(noteFreq('A4'), t, 1.4, 0.12); felt(noteFreq('F4'), t + 0.32, 2.2, 0.12); },
  update(t) { felt(noteFreq('G4'), t, 0.9, 0.1); felt(noteFreq('D5'), t + 0.16, 1.4, 0.1); },
  error(t) { tone('sine', noteFreq('D4'), t, 0.2, 0.1, { atk: 0.01 }); tone('sine', noteFreq('A3'), t + 0.17, 0.32, 0.1, { atk: 0.01 }); },
  scape() { scape.demo = true; scapeSync(); setTimeout(() => { scape.demo = false; scapeSync(); }, 5000); },
};

/* ---------- room tone: held only while reading plays, in Full mode, page visible ---------- */
const scape = { holds: new Set(), g: null, nodes: [], timer: 0, demo: false, variant: '' };
let brown = null;
function brownBuf() {
  if (brown && brown.ctx === ctx) return brown.b;
  const sr = ctx.sampleRate;
  const L = sr * 6;
  const N = Math.floor(sr * 0.3);
  const raw = new Float32Array(L + N);
  const b = ctx.createBuffer(1, L, sr);
  const d = b.getChannelData(0);
  let y = 0;
  for (let i = 0; i < raw.length; i++) { y = (y + 0.02 * (Math.random() * 2 - 1)) / 1.02; raw[i] = y * 3.5; }
  for (let i = 0; i < L; i++) d[i] = i < N ? raw[i] * (i / N) + raw[L + i] * (1 - i / N) : raw[i]; // crossfaded loop seam
  brown = { ctx, b };
  return b;
}
/** Each variant: how its bed is filtered, how quiet it sits, and what happens now and then. */
const ROOM = {
  room: {
    level: 0.04, wait: () => rnd(10000, 20000),
    bed: (s, g) => { const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380; s.connect(lp); lp.connect(g); return [lp]; },
    buf: brownBuf,
    texture(t) {
      if (Math.random() < 0.6) hiss(t, rnd(0.5, 0.9), 0.012, 'bandpass', [900, 2600, 1400], 0.7, { atk: 0.15 }); // a distant page
      else tick(noteFreq(Math.random() < 0.5 ? 'C5' : 'G5'), t, 0.014); // a clock somewhere
    },
  },
  rain: {
    level: 0.028, wait: () => rnd(1800, 5000),
    bed: (s, g) => { const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 0.35; const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200; s.connect(bp); bp.connect(lp); lp.connect(g); return [bp, lp]; },
    buf: () => noise(),
    texture(t) { const f = noteFreq(['C6', 'D6', 'G6', 'A5'][Math.floor(Math.random() * 4)]); tone('sine', f, t, 0.05, 0.012, { to: f * 0.8, atk: 0.001 }); },
  },
  fire: {
    level: 0.05, wait: () => rnd(1500, 4500),
    bed: (s, g) => { const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 170; s.connect(lp); lp.connect(g); return [lp]; },
    buf: brownBuf,
    texture(t) { const n = 1 + Math.floor(Math.random() * 4); for (let i = 0; i < n; i++) hiss(t + i * rnd(0.02, 0.07), rnd(0.005, 0.02), rnd(0.012, 0.03), 'bandpass', rnd(1800, 5000), 1.4, { atk: 0.0008 }); },
  },
};
function scapeTexture(def) {
  scape.timer = setTimeout(() => {
    if (!scape.g || !ctx) return;
    const prev = trim; trim = 1;
    try { def.texture(ctx.currentTime + 0.02); } catch { /* ignore */ } finally { trim = prev; }
    scapeTexture(def);
  }, def.wait());
}
function scapeStart() {
  if (scape.g || !ensure()) return;
  const def = ROOM[cfg.roomVariant] || ROOM.room;
  const src = ctx.createBufferSource();
  const g = ctx.createGain();
  const t = ctx.currentTime;
  src.buffer = def.buf(); src.loop = true;
  const filters = def.bed(src, g);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(def.level, t + 3); // fades in over 3 s
  g.connect(bus);
  src.start(t);
  scape.g = g; scape.nodes = [src, ...filters]; scape.variant = cfg.roomVariant;
  scapeTexture(def);
}
function scapeStop(fast) {
  clearTimeout(scape.timer);
  const g = scape.g;
  const nodes = scape.nodes;
  scape.g = null; scape.nodes = [];
  if (!g) return;
  try {
    const t = ctx.currentTime;
    const d = fast ? 0.08 : 0.6; // out over 0.6 s
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), t);
    g.gain.linearRampToValueAtTime(0, t + d);
    nodes[0].stop(t + d + 0.05);
  } catch { /* ignore */ }
}
function scapeSync(fast) {
  if (!HAS_DOM) return;
  const want = roomWanted(cfg, { unlocked, hidden: document.hidden, holds: scape.holds.size, demo: scape.demo });
  if (want && scape.g && scape.variant !== cfg.roomVariant) scapeStop(true);
  want ? scapeStart() : scapeStop(fast);
}

/* ---------- haptics ---------- */
function buzz(name) {
  if (!cfg.vibration) return;
  const ms = hapticFor(name);
  if (!ms) return;
  try { navigator.vibrate?.(ms); } catch { /* no haptics */ }
}

/* ---------- public ---------- */
const run = (name, t, arg, duck) => { trim = (TRIM[name] || 1) * duck; try { V[name](t, arg); } finally { trim = 1; } };

/**
 * Plays a sound by name. o: {delay (seconds), force (Sound lab), scrub (scrubber tick), arg-free}. Never throws.
 * Vibration answers a press, so it follows the Vibration switch and not the sound mode.
 */
function play(name, arg, o = {}) {
  try {
    if (!HAS_DOM || !V[name]) return;
    if (!o.force && !o.silent) buzz(name);
    if (!unlocked || document.hidden) return; // a suspended context would play late, in a burst
    if (!shouldPlay(name, cfg, { speaking, force: o.force, scrub: o.scrub })) return;
    if (name === 'tap') { const n = performance.now(); if (n - lastTap < 60) return; lastTap = n; }
    if (name === 'scape') return V.scape();
    if (ensure()) run(name, ctx.currentTime + 0.012 + (o.delay || 0), arg, o.force ? 1 : duckFor(speaking));
  } catch { /* sound must never break the app */ }
}

/** Offline render of one sound, for checking levels in a browser console. */
function render(name, arg, secs = 2) {
  const AC = window.OfflineAudioContext;
  const oc = new AC(1, 44100 * secs, 44100);
  const c = chain(oc, 1);
  const keep = [ctx, bus];
  ctx = oc; bus = c.bus;
  try { run(name, 0.01, arg, 1); } finally { ctx = keep[0]; bus = keep[1]; }
  return oc.startRendering().then((b) => b.getChannelData(0));
}

export const sound = {
  play, render, buzz, list: LAB,
  config: () => ({ ...cfg }),
  mode: () => cfg.mode,
  volume: () => cfg.vol,
  vibrationOn: () => cfg.vibration,
  /** Patch any setting; unknown values are cleaned. */
  set(patch) {
    Object.assign(cfg, sanitizeSound({ ...cfg, ...patch }));
    save();
    if (master && ctx) master.gain.setTargetAtTime(level(), ctx.currentTime, 0.02);
    scapeSync(true);
    return { ...cfg };
  },
  /** True while the voice is speaking: only reading cues play, ducked. */
  setSpeaking(on) { speaking = Boolean(on); },
  isSpeaking: () => speaking,
  /** The room tone is held while a key is held (reading is playing). */
  hold(key, on) { on ? scape.holds.add(key) : scape.holds.delete(key); scapeSync(); },
  /** Reading cues for the gap before the next sentence. Reduced level; staggered so they do not stack. */
  boundary(b) { boundaryCues(b).forEach((n, i) => play(n, undefined, { delay: i * 0.3 })); },
};

/* ---------- wiring: the first gesture unlocks audio; one click listener maps controls to sounds ---------- */
/** Controls whose sound comes from somewhere else stay out of the generic tap. data-sound="none" opts out, data-sound="<name>" plays that sound instead. */
export const QUIET = '[data-quiet],[data-sound],.detent,.toast-action,.scrubber,.play-btn,.mini-play';
function wire() {
  ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'].forEach((k) => document.addEventListener(k, (e) => {
    if (!e.isTrusted) return;
    const was = unlocked;
    unlocked = true;
    ensure();
    if (!was) scapeSync();
  }, true));
  document.addEventListener('visibilitychange', () => {
    scapeSync(true);
    if (!document.hidden && ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
  });
  document.addEventListener('click', (e) => {
    const t = e.target?.closest?.('button,a[href],summary,[role=switch],[role=button]');
    if (!t || t.disabled) return;
    const q = e.target.closest(QUIET);
    if (q) {
      const n = q.dataset?.sound;
      if (n && n !== 'none' && V[n]) play(n);
      return;
    }
    play('tap');
  }, true);
}
if (HAS_DOM) { try { wire(); } catch { /* ignore */ } }
