// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { trimLabel, recentShortcuts } from '../mobile/web/lib/shortcuts.js';

describe('trimLabel', () => {
  it('leaves short titles alone', () => expect(trimLabel('Short one', 24)).toBe('Short one'));
  it('cuts at a word with an ellipsis, within the limit', () => {
    const out = trimLabel('How the Welland Canal changed Ontario forever', 24);
    expect(out.length).toBeLessThanOrEqual(24);
    expect(out.endsWith('…')).toBe(true);
    expect(out).toBe('How the Welland Canal…');
  });
  it('hard cuts a long unbroken word', () => expect(trimLabel('x'.repeat(60), 10)).toBe(`${'x'.repeat(9)}…`));
  it('collapses whitespace', () => expect(trimLabel('  a \n b  ', 24)).toBe('a b'));
});

describe('recentShortcuts', () => {
  const mk = (id, openedAt, kind = 'url', title = id) => ({ id, openedAt, kind, title });
  it('takes the two most recently opened', () => {
    const out = recentShortcuts([mk('a', 1), mk('b', 3), mk('c', 2)]);
    expect(out.map((x) => x.key)).toEqual(['b', 'c']);
  });
  it('skips untitled items and defaults odd kinds to text', () => {
    const out = recentShortcuts([mk('a', 5, 'url', ''), mk('b', 4, 'weird')]);
    expect(out).toEqual([{ key: 'b', title: 'b', kind: 'text' }]);
  });
  it('handles empty input', () => expect(recentShortcuts([])).toEqual([]));
});
