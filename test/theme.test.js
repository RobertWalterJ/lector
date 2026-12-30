// SPDX-License-Identifier: GPL-3.0-or-later
// The Android app's colours and touch targets (mobile/web/lib/theme-tokens.js, mobile/web/app.css). WCAG 2.2: text 4.5:1,
// control edges, icons and state indicators 3:1, targets 48 px.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEME, LAMP } from '../mobile/web/lib/theme-tokens.js';
import { READER } from '../src/constants.js';

const CSS = readFileSync(join(import.meta.dirname, '..', 'mobile', 'web', 'app.css'), 'utf8');
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('app colour tokens', () => {
  it('light and dark define the same tokens', () => {
    expect(Object.keys(THEME.dark).sort()).toEqual(Object.keys(THEME.light).sort());
  });
  for (const mode of ['light', 'dark']) {
    const T = THEME[mode];
    const grounds = ['surface', 'surface-alt', 'panel'];
    it(`${mode}: text is at least 4.5:1 on every ground it sits on`, () => {
      for (const g of grounds) {
        for (const k of ['ink-900', 'ink-600', 'accent', 'danger', 'success']) expect(contrast(T[k], T[g]), `${k} on ${g}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(T['on-accent'], T.accent), 'on-accent').toBeGreaterThanOrEqual(4.5);
      expect(contrast(T['on-ink'], T['ink-900']), 'on-ink').toBeGreaterThanOrEqual(4.5);
      expect(contrast(T['on-danger'], T.danger), 'on-danger').toBeGreaterThanOrEqual(4.5);
      expect(contrast(T['toast-ink'], T['toast-bg']), 'toast text').toBeGreaterThanOrEqual(4.5);
      expect(contrast(T['toast-action'], T['toast-bg']), 'toast action').toBeGreaterThanOrEqual(4.5);
      expect(contrast(T['disabled-ink'], T['disabled-bg']), 'disabled').toBeGreaterThanOrEqual(4.5);
    });
    it(`${mode}: control edges, checkbox ring and grip icons (ink-300) are at least 3:1`, () => {
      for (const g of grounds) expect(contrast(T['ink-300'], T[g]), `ink-300 on ${g}`).toBeGreaterThanOrEqual(3);
      expect(contrast(T.accent, T.surface), 'focus ring').toBeGreaterThanOrEqual(3);
    });
  }
});

describe('the reader\'s own ink-300', () => {
  it('is at least 3:1 on every page colour', () => {
    const pct = Number(/--ink-300: color-mix\(in srgb, var\(--read-ink\) (\d+)%/.exec(CSS)?.[1]) / 100;
    expect(pct).toBeGreaterThan(0);
    const mixHex = (a, b) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * pct + parseInt(b.slice(i, i + 2), 16) * (1 - pct)).toString(16).padStart(2, '0')).join('')}`;
    for (const [id, bg] of Object.entries(READER.BACKGROUNDS)) expect(contrast(mixHex(bg.ink, bg.bg), bg.bg), id).toBeGreaterThanOrEqual(3);
  });
});

describe('the lamp', () => {
  for (const [id, bg] of Object.entries(READER.BACKGROUNDS)) {
    const set = id === 'night' ? LAMP.night : LAMP.light;
    it(`${id}: text on the band is at least 7:1, and the bar beside the paragraph and the word underline are at least 3:1`, () => {
      expect(contrast(bg.ink, set.lamp), 'text on band').toBeGreaterThanOrEqual(7);
      expect(contrast(set['lamp-bar'], bg.bg), 'bar on page').toBeGreaterThanOrEqual(3);
      expect(contrast(set['lamp-word'], bg.bg), 'underline on page').toBeGreaterThanOrEqual(3);
      expect(contrast(set['lamp-word'], set.lamp), 'underline on band').toBeGreaterThanOrEqual(3);
    });
  }
  it('is stronger than the old band against the page', () => {
    expect(contrast(LAMP.light.lamp, '#FFFFFF')).toBeGreaterThan(contrast('#FFE2A1', '#FFFFFF'));
    expect(contrast(LAMP.night.lamp, READER.BACKGROUNDS.night.bg)).toBeGreaterThan(contrast('#4D3F12', READER.BACKGROUNDS.night.bg));
  });
  it('has a second cue that is not colour: a bar drawn beside the current paragraph', () => {
    expect(CSS).toMatch(/\.block\.is-current::after\s*{[^}]*background:\s*var\(--lamp-bar\)/);
  });
});

describe('app.css', () => {
  const rule = (selector) => {
    const line = CSS.split('\n').find((l) => l.startsWith(`${selector} {`));
    expect(line, `rule for ${selector}`).toBeTruthy();
    return line;
  };
  it('has hit areas of at least 48 px on chips, tabs, row-more buttons, the speed pill and the other small controls', () => {
    for (const sel of ['.tab', '.more-btn', '.speed-pill', '.fbar-filter', '.count-clear', '.sort-btn', '.btn-text', '.notice-close', '.notice-action', '.toast-action', '.mini-queue', '.view-btn', '.shelf-play']) {
      expect(rule(sel), sel).not.toMatch(/(?:min-)?(?:width|height):\s*(?:3\d|4[0-7])px/);
    }
    expect(CSS).toMatch(/\.icon-btn \{[^}]*min-height: 48px/);
    expect(CSS).toMatch(/\.chip \{[^}]*min-height: 48px/);
  });
  it('colours the app screens from tokens, so Dark follows the theme (no fixed white or ink on a screen or sheet)', () => {
    for (const sel of ['.screen', '.sheet', '.popover', '.lib-row', '.lib-open', '.tab', '.toast']) {
      const text = CSS.split('\n').filter((l) => l.startsWith(`${sel} {`) || l.startsWith(`  ${sel} {`)).join(' ');
      expect(text, sel).not.toMatch(/background:\s*#(?:fff|FFF|ffffff|1D2433)/);
    }
    const sheet = CSS.slice(CSS.indexOf('.sheet {'), CSS.indexOf('.sheet-layer.open .sheet'));
    expect(sheet).not.toMatch(/--ink-900:\s*#/);
  });
  it('every token the screens use is defined for both themes', () => {
    const used = new Set([...CSS.matchAll(/var\(--([a-z0-9-]+)/g)].map((m) => m[1]));
    const defined = new Set([...Object.keys(THEME.light), 'lamp', 'lamp-bar', 'lamp-word']);
    const local = new Set([...CSS.matchAll(/(?:^|[\s;{])--([a-z0-9-]+):/g)].map((m) => m[1]));
    const scale = new Set(['safe-t', 'safe-b', 'ease', 'ui-font', 'safe-area-inset-top', 'safe-area-inset-bottom']);
    for (const t of used) {
      if (defined.has(t) || local.has(t) || scale.has(t) || /^(read|r-|p$|shelf|space|font|radius|target|motion|transport|header)/.test(t)) continue;
      expect.soft(t, `--${t} is not a theme token`).toBeUndefined();
    }
  });
});
