// @vitest-environment jsdom
// Settings is a short list of pages. Each control has one home, and Back goes up a level before it leaves.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSettings } from '../mobile/web/ui/settings.js';
import { openQuickSheet } from '../mobile/web/ui/quick-sheet.js';
import { SETTINGS_PAGES, pageSummaries } from '../mobile/web/lib/settings-pages.js';
import { loadPrefs } from '../mobile/web/lib/prefs.js';

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="sheet-root"></div>';
  localStorage.clear();
  globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});

const make = (extra = {}) => {
  let prefs = loadPrefs();
  const cb = {
    getPrefs: () => prefs, onPrefs: vi.fn((p) => { prefs = { ...prefs, ...p }; return prefs; }),
    getSpeed: () => 1, onSpeed: vi.fn(), engine: { voices: async () => [] }, voiceURI: () => '', onVoice: vi.fn(), onPreview: vi.fn(),
    onBack: vi.fn(), onClearRecent: vi.fn(), onBackup: vi.fn(), onRestore: vi.fn(), onLicences: vi.fn(), version: '9.9.9', ...extra,
  };
  const s = createSettings(cb);
  document.getElementById('app').append(s.el);
  s.el.hidden = false;
  s.open();
  return { s, cb };
};
const rowFor = (s, id) => s.el.querySelector(`[data-page="${id}"]`);
const title = (s) => s.el.querySelector('.bar-title').textContent;

describe('Settings pages', () => {
  it('opens on a short list with one row per page, each with a current value', () => {
    const { s } = make();
    expect(s.page).toBeNull();
    expect([...s.el.querySelectorAll('.set-pages .row-card')].map((r) => r.querySelector('.action-label').textContent))
      .toEqual(['Reading', 'Voices', 'Look', 'Library and backup', 'Sounds', 'About']);
    for (const r of s.el.querySelectorAll('.set-pages .row-card')) expect(r.querySelector('.action-detail').textContent.length).toBeGreaterThan(2);
    // the top is short: no switches or sliders on it
    expect(s.el.querySelectorAll('.switch, .detent, .segmented')).toHaveLength(0);
  });
  it('goes into a page and up with up(), and only leaves from the top', () => {
    const { s, cb } = make();
    rowFor(s, 'reading').click();
    expect(s.page).toBe('reading');
    expect(title(s)).toBe('Reading');
    expect(s.el.querySelector('.bar button').getAttribute('aria-label')).toBe('Back to settings');
    expect(s.up()).toBe(true);
    expect(s.page).toBeNull();
    expect(title(s)).toBe('Settings');
    expect(s.up()).toBe(false); // the caller (Back or Escape) now leaves Settings
    s.el.querySelector('.bar button').click();
    expect(cb.onBack).toHaveBeenCalledTimes(1);
  });
  it('the header Back goes up a page before it leaves', () => {
    const { s, cb } = make();
    rowFor(s, 'sounds').click();
    s.el.querySelector('.bar button').click();
    expect(s.page).toBeNull();
    expect(cb.onBack).not.toHaveBeenCalled();
  });
  it('opens at the top again each time', () => {
    const { s } = make();
    rowFor(s, 'look').click();
    s.open();
    expect(s.page).toBeNull();
  });
  it('every page builds, and none repeats the speed segmented control or the page-colour control', () => {
    const { s } = make();
    for (const p of SETTINGS_PAGES) {
      s.open();
      rowFor(s, p.id).click();
      expect(s.el.querySelector('.column').children.length, p.id).toBeGreaterThan(0);
      expect(s.el.querySelector('[role="radiogroup"][aria-label="Speed"]'), `${p.id}: speed presets`).toBeNull();
      expect(s.el.querySelector('[role="radiogroup"][aria-label="Page colour"]'), `${p.id}: page colour`).toBeNull();
      expect(s.el.querySelector('[aria-label="Text size"]'), `${p.id}: text size`).toBeNull();
    }
  });
  it('Reading holds speed as one link row that opens the speed controls, not a second copy of them', () => {
    const { s, cb } = make();
    rowFor(s, 'reading').click();
    const speed = [...s.el.querySelectorAll('.row-card')].find((r) => /Reading speed/.test(r.textContent));
    expect(speed).toBeTruthy();
    speed.click();
    document.querySelector('.np-chip:not([aria-pressed="true"])').click();
    expect(cb.onSpeed).toHaveBeenCalled();
  });
  it('Look opens the same Aa sheet the reader uses, for colour and text size', () => {
    const { s, cb } = make();
    rowFor(s, 'look').click();
    [...s.el.querySelectorAll('.row-card')].find((r) => /Page colour and text size/.test(r.textContent)).click();
    expect(document.querySelector('.sheet [aria-label="Text size"]')).toBeTruthy();
    expect(document.querySelector('.sheet [aria-label="Page colour"]')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/More in Settings/); // no link back to where we already are
    document.querySelector('.sheet [aria-label="Page colour"] [data-value="night"]').click();
    expect(cb.onPrefs).toHaveBeenCalledWith({ background: 'night' });
  });
  it('Sounds keeps the Sound lab out of the page, and shows the room tones only while the room is on', () => {
    const { s } = make();
    rowFor(s, 'sounds').click();
    expect(s.el.querySelector('.sound-lab')).toBeNull();
    expect(s.el.querySelectorAll('button[aria-label^="Play "]')).toHaveLength(0);
    const variant = s.el.querySelector('.set-variant');
    expect(variant.hidden).toBe(true);
    const room = s.el.querySelector('.switch[aria-label="Reading room"]');
    room.click();
    expect(variant.hidden).toBe(false);
    [...s.el.querySelectorAll('.set-button')].find((b) => /Sound lab/.test(b.textContent)).click();
    expect(document.querySelectorAll('.sheet button[aria-label^="Play "]').length).toBeGreaterThan(5);
  });
  it('Library and backup names its destructive row plainly and puts it last', () => {
    const { s } = make();
    rowFor(s, 'library').click();
    const rows = [...s.el.querySelectorAll('.set-row')];
    expect(rows.at(-1).textContent).toMatch(/Remove everything from the library/);
    expect(s.el.textContent).not.toMatch(/Clear recent items/);
  });
});

describe('the summaries', () => {
  const prefs = { ...loadPrefs(), background: 'paper', size: 18, keepThirtyDays: false };
  it('says the current value in plain words', () => {
    const s = pageSummaries({ prefs, speed: 1.25, voice: 'Ava', soundMode: 'off', version: '0.9.3' });
    expect(s).toMatchObject({ reading: 'Speed 1.3\u00d7', voices: 'Ava', look: 'Paper, 18 px', library: 'Nothing is tidied for you', sounds: 'Off', about: 'Lector 0.9.3' });
  });
  it('covers every page, with no em dashes', () => {
    const s = pageSummaries({ prefs });
    for (const p of SETTINGS_PAGES) expect(s[p.id], p.id).toBeTruthy();
    expect(JSON.stringify([s, SETTINGS_PAGES])).not.toMatch(/\u2014/);
  });
});

describe('the Aa sheet', () => {
  it('is about how the page looks: no speed (the player owns it)', () => {
    openQuickSheet({ prefs: loadPrefs(), onPrefs: () => ({}), onMore: () => {} });
    expect(document.querySelector('.sheet [aria-label="Speed"]')).toBeNull();
    expect(document.querySelector('.sheet [aria-label="Text size"]')).toBeTruthy();
    expect(document.body.textContent).toMatch(/More in Settings/);
  });
});

describe('Back and Escape in main.js', () => {
  const main = readFileSync(join(import.meta.dirname, '..', 'mobile', 'web', 'main.js'), 'utf8');
  it('both go up a Settings level before they leave', () => {
    expect(main).toMatch(/view === 'settings'\) return settings\.up\(\) \|\| closeSettings\(\)/);
    expect(main).toMatch(/if \(!settings\.up\(\)\) closeSettings\(\)/);
  });
});
