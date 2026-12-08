// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { SPEED } from '../src/constants.js';
import { SPEED_CHIPS, atLimit, clampSpeed, installedVoices, matchingChip, speedButtonLabel, speedLabel, speedNumber, speedWords, stepSpeed } from '../mobile/web/lib/now-playing.js';

describe('speed stepping', () => {
  it('moves by a tenth, without float noise', () => {
    expect(stepSpeed(1.0, 1)).toBe(1.1);
    expect(stepSpeed(1.2, 1)).toBe(1.3);
    expect(stepSpeed(1.1, -1)).toBe(1);
    let v = 1;
    for (let i = 0; i < 7; i++) v = stepSpeed(v, 1);
    expect(v).toBe(1.7);
  });
  it('stops at the slowest and fastest speeds', () => {
    expect(stepSpeed(0.8, -1)).toBe(SPEED.MIN);
    expect(stepSpeed(SPEED.MIN, -1)).toBe(SPEED.MIN);
    expect(stepSpeed(1.95, 1)).toBe(SPEED.MAX);
    expect(stepSpeed(SPEED.MAX, 1)).toBe(SPEED.MAX);
    expect(atLimit(SPEED.MIN, -1)).toBe(true);
    expect(atLimit(SPEED.MAX, 1)).toBe(true);
    expect(atLimit(1, 1)).toBe(false);
    expect(atLimit(1, -1)).toBe(false);
  });
  it('clamps anything it is given', () => {
    expect(clampSpeed(5)).toBe(SPEED.MAX);
    expect(clampSpeed(0.1)).toBe(SPEED.MIN);
    expect(clampSpeed('1.25')).toBe(1.25);
    expect(clampSpeed(NaN)).toBe(1);
    expect(clampSpeed(undefined)).toBe(1);
    expect(clampSpeed(1.2000000000000002)).toBe(1.2);
  });
  it('treats a direction of zero or less than zero as down only when negative', () => {
    expect(stepSpeed(1, -5)).toBe(0.9);
    expect(stepSpeed(1, 5)).toBe(1.1);
  });
});

describe('speed wording', () => {
  it('shows one decimal, or two when needed', () => {
    expect(speedNumber(1)).toBe('1.0');
    expect(speedNumber(1.2)).toBe('1.2');
    expect(speedNumber(0.75)).toBe('0.75');
    expect(speedNumber(1.05)).toBe('1.05');
    expect(speedLabel(1.2)).toBe('1.2×');
    expect(speedLabel(2)).toBe('2.0×');
  });
  it('reads aloud as times', () => {
    expect(speedWords(1.2)).toBe('1.2 times');
    expect(speedButtonLabel(1.2)).toBe('Reading speed, 1.2 times. Change.');
  });
  it('picks the matching chip', () => {
    expect(SPEED_CHIPS).toEqual([0.8, 1.0, 1.2, 1.5, 2.0]);
    expect(matchingChip(1.2)).toBe(1.2);
    expect(matchingChip(1.2000001)).toBe(1.2);
    expect(matchingChip(1.1)).toBeNull();
  });
});

describe('voices already on the phone', () => {
  const list = [
    { id: 'neural:alba', name: 'Alba', engine: 'neural', installed: true },
    { id: 'neural:jenny', name: 'Jenny', engine: 'neural', installed: false },
    { id: 'neural:kokoro', name: 'Kokoro', engine: 'neural', installed: true },
    { id: 'system:default', name: 'Phone voice (default)', engine: 'system', installed: true },
    { id: 'system:en-us-x-iom-local', name: 'en-us-x-iom-local', engine: 'system', installed: true },
    { id: 'system:Samantha', name: 'Samantha', engine: 'system', installed: true },
  ];
  it('lists installed natural voices and the phone default, and skips downloads', () => {
    const v = installedVoices(list, 'system:default');
    expect(v.map((x) => x.id)).toEqual(['neural:alba', 'neural:kokoro', 'system:default']);
    expect(v.map((x) => x.type)).toEqual(['Natural', 'Natural', 'Phone']);
    expect(v.find((x) => x.selected)?.id).toBe('system:default');
  });
  it('checks the voice in use, and an empty id means the phone default', () => {
    expect(installedVoices(list, 'neural:kokoro').find((x) => x.selected)?.id).toBe('neural:kokoro');
    expect(installedVoices(list, '').find((x) => x.selected)?.id).toBe('system:default');
  });
  it('keeps a particular phone voice in the list while it is in use', () => {
    const v = installedVoices(list, 'system:Samantha');
    expect(v.at(-1)).toEqual({ id: 'system:Samantha', label: 'Samantha', type: 'Phone', selected: true });
    const coded = installedVoices(list, 'system:en-us-x-iom-local').at(-1);
    expect(coded.label).toBe('Chosen phone voice');
  });
  it('always offers the phone default, even before the list arrives', () => {
    expect(installedVoices([], '')).toEqual([{ id: 'system:default', label: 'Default voice', type: 'Phone', selected: true }]);
    expect(installedVoices(null, 'neural:alba').map((x) => x.id)).toEqual(['system:default']);
  });
  it('does not list a removed natural voice as in use', () => {
    const v = installedVoices(list, 'neural:jenny');
    expect(v.some((x) => x.selected)).toBe(false);
    expect(v.some((x) => x.id === 'neural:jenny')).toBe(false);
  });
});
