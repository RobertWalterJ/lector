// Lector's sound identity: the pure parts (the key, which sounds play when, settings clean-up, the
// reading cues). Web Audio is not available here, so importing the module must simply not throw.
import { describe, it, expect } from 'vitest';
import {
  noteFreq, inKey, KEY_NOTES, SOUND_NAMES, SIMPLE, READING_CUES, FULL_ONLY, LAB, VOLS, DEFAULTS,
  shouldPlay, duckFor, boundaryCues, hapticFor, sanitizeSound, roomWanted, sound, QUIET,
} from '../mobile/web/lib/sound.js';
import { pageChanged, skipsIn } from '../mobile/web/lib/sound-cues.js';
import { applyPronunciations } from '../src/pronunciation/dictionary.js';
import { academicRules } from '../mobile/web/lib/academic.js';

describe('the key: F major pentatonic', () => {
  it('has the right frequencies', () => {
    expect(noteFreq('F4')).toBeCloseTo(349.23, 1);
    expect(noteFreq('A4')).toBeCloseTo(440, 5);
    expect(noteFreq('C5')).toBeCloseTo(523.25, 1);
    expect(noteFreq('D5')).toBeCloseTo(587.33, 1);
    expect(noteFreq('G4')).toBeCloseTo(392, 1);
  });
  it('refuses notes outside the key', () => {
    for (const n of ['B4', 'E4', 'F#4', 'Bb3', 'H4', '']) expect(() => noteFreq(n)).toThrow();
    expect(KEY_NOTES).toEqual(['F', 'A', 'C', 'D', 'G']);
  });
  it('knows what is in key in any octave', () => {
    for (const n of ['F3', 'A3', 'C6', 'D4', 'G5']) expect(inKey(noteFreq(n))).toBe(true);
    expect(inKey(noteFreq('A4') * 2 ** (1 / 12))).toBe(false); // a B flat
    expect(inKey(0)).toBe(false);
  });
});

describe('which sounds play', () => {
  const cfg = (o = {}) => ({ ...DEFAULTS, ...o });
  it('every lab entry is a real sound, once', () => {
    expect(LAB.map((s) => s.id).sort()).toEqual([...SOUND_NAMES].sort());
    for (const s of LAB) expect(s.desc.length).toBeGreaterThan(5);
    expect(LAB.some((s) => /—/.test(s.desc + s.label))).toBe(false); // no em dashes
  });
  it('off plays nothing, even from the lab', () => {
    for (const n of SOUND_NAMES) {
      expect(shouldPlay(n, cfg({ mode: 'off' }))).toBe(false);
      expect(shouldPlay(n, cfg({ mode: 'off' }), { force: true })).toBe(false);
    }
  });
  it('simple plays only clean ticks and chimes', () => {
    for (const n of SOUND_NAMES) expect(shouldPlay(n, cfg({ mode: 'simple' }))).toBe(SIMPLE.has(n));
    expect(shouldPlay('page', cfg({ mode: 'simple' }))).toBe(false);
    expect(shouldPlay('bookmark', cfg({ mode: 'simple' }))).toBe(false);
    expect(shouldPlay('section', cfg({ mode: 'simple' }))).toBe(true);
  });
  it('full plays everything except the skip tick until it is switched on', () => {
    const full = cfg({ mode: 'full' });
    for (const n of SOUND_NAMES.filter((x) => x !== 'skip')) expect(shouldPlay(n, full)).toBe(true);
    expect(shouldPlay('skip', full)).toBe(false);
    expect(shouldPlay('skip', cfg({ mode: 'full', skipTick: true }))).toBe(true);
    expect(shouldPlay('skip', cfg({ mode: 'simple', skipTick: true }))).toBe(false);
  });
  it('while the voice speaks, only reading cues and marks play', () => {
    const full = cfg({ mode: 'full', skipTick: true });
    for (const n of SOUND_NAMES) expect(shouldPlay(n, full, { speaking: true })).toBe(READING_CUES.has(n) || ['bookmark', 'highlight', 'note'].includes(n));
    expect(shouldPlay('detent', full, { speaking: true })).toBe(false);
    expect(shouldPlay('detent', full, { speaking: true, scrub: true })).toBe(true);
    expect(shouldPlay('tap', full, { speaking: true })).toBe(false);
  });
  it('the lab can play simple-hidden sounds while speaking is ignored', () => {
    expect(shouldPlay('page', cfg({ mode: 'simple' }), { force: true, speaking: true })).toBe(true);
    expect(FULL_ONLY.has('page') && FULL_ONLY.has('skip')).toBe(true);
  });
  it('cues are ducked while speaking', () => {
    expect(duckFor(false)).toBe(1);
    expect(duckFor(true)).toBeLessThan(1);
  });
  it('unknown names never play', () => {
    expect(shouldPlay('boing', cfg({ mode: 'full' }))).toBe(false);
  });
  it('the generic tap leaves the play buttons and controls with their own sound alone', () => {
    for (const s of ['.play-btn', '.mini-play', '.detent', '[data-sound]']) expect(QUIET).toContain(s);
  });
});

describe('reading cues at a sentence boundary', () => {
  it('a heading wins over a page turn, and a skip ticks after', () => {
    expect(boundaryCues({ nextIsHeading: true, pageChanged: true })).toEqual(['section']);
    expect(boundaryCues({ pageChanged: true })).toEqual(['page']);
    expect(boundaryCues({ nextIsHeading: true, skipped: true })).toEqual(['section', 'skip']);
    expect(boundaryCues({})).toEqual([]);
    expect(boundaryCues()).toEqual([]);
  });
  it('knows when the page changes', () => {
    const pages = [1, 1, 2, 0, 3];
    expect(pageChanged(pages, 0, 1)).toBe(false);
    expect(pageChanged(pages, 1, 2)).toBe(true);
    expect(pageChanged(pages, 2, 3)).toBe(false); // unknown page
    expect(pageChanged(null, 0, 1)).toBe(false);
  });
  it('spots what academic mode skips', () => {
    const rules = academicRules({});
    expect(skipsIn('Sleep helps memory (Smith et al., 2020) in adults.', rules, applyPronunciations)).toBe(true);
    expect(skipsIn('Sleep helps memory in adults.', rules, applyPronunciations)).toBe(false);
    expect(skipsIn('Anything', null, applyPronunciations)).toBe(false);
    expect(skipsIn('(Smith, 2020)', rules, () => { throw new Error('x'); })).toBe(false);
  });
});

describe('settings and haptics', () => {
  it('starts in Simple, volume step 3 of 5 (index 2), room tone off', () => {
    expect(sanitizeSound(null)).toEqual({ mode: 'simple', vol: 2, room: false, roomVariant: 'room', skipTick: false, vibration: true });
    expect(DEFAULTS.vol).toBe(2);
    expect(VOLS).toHaveLength(5);
  });
  it('cleans up anything odd', () => {
    expect(sanitizeSound({ mode: 'loud', vol: 9, room: 'yes', roomVariant: 'sea', skipTick: 1, vibration: null })).toEqual(sanitizeSound({}));
    expect(sanitizeSound({ mode: 'full', vol: 4, room: true, roomVariant: 'fire', skipTick: true, vibration: false })).toEqual({ mode: 'full', vol: 4, room: true, roomVariant: 'fire', skipTick: true, vibration: false });
    expect(sanitizeSound({ vol: 1.5 }).vol).toBe(2);
    expect(sanitizeSound('x')).toEqual(sanitizeSound({}));
  });
  it('light haptics only where a press needs them', () => {
    expect(hapticFor('bookmark')).toBeGreaterThan(0);
    for (const n of ['section', 'page', 'skip', 'scape', 'tap']) expect(hapticFor(n)).toBe(0);
  });
  it('the room tone runs only when wanted', () => {
    const base = { unlocked: true, hidden: false, holds: 1, demo: false };
    const on = { ...DEFAULTS, mode: 'full', room: true };
    expect(roomWanted(on, base)).toBe(true);
    expect(roomWanted({ ...on, room: false }, base)).toBe(false); // off by default
    expect(roomWanted({ ...on, mode: 'simple' }, base)).toBe(false);
    expect(roomWanted(on, { ...base, hidden: true })).toBe(false);
    expect(roomWanted(on, { ...base, holds: 0 })).toBe(false);
    expect(roomWanted(on, { ...base, unlocked: false })).toBe(false);
    expect(roomWanted({ ...on, mode: 'off' }, { ...base, demo: true })).toBe(false);
    expect(roomWanted({ ...DEFAULTS, mode: 'simple' }, { ...base, holds: 0, demo: true })).toBe(true); // lab demo
  });
});

describe('importing without Web Audio', () => {
  it('does not throw, and every call is safe', () => {
    expect(() => sound.play('tap')).not.toThrow();
    expect(() => sound.boundary({ nextIsHeading: true })).not.toThrow();
    expect(() => sound.hold('reading', true)).not.toThrow();
    expect(() => sound.setSpeaking(true)).not.toThrow();
    expect(() => sound.buzz('bookmark')).not.toThrow();
    expect(sound.set({ mode: 'full', vol: 3 })).toMatchObject({ mode: 'full', vol: 3 });
    sound.set({ mode: 'simple', vol: 2 });
  });
});

describe('marks while the voice reads', () => {
  it('bookmark, highlight and note still answer, ducked', async () => {
    const { shouldPlay } = await import('../mobile/web/lib/sound.js');
    const full = { mode: 'full', vol: 2 };
    expect(shouldPlay('highlight', full, { speaking: true })).toBe(true);
    expect(shouldPlay('bookmark', full, { speaking: true })).toBe(true);
    expect(shouldPlay('tap', full, { speaking: true })).toBe(false);
  });
});
