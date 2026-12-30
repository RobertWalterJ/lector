// The layout rules that keep the player and the controls usable at large text, at a 206 px width and in landscape.
// The browser guard (test/robust/regress.mjs) measures them in a real page; this keeps the rules from being deleted.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(import.meta.dirname, '..', 'mobile', 'web', 'app.css'), 'utf8');

describe('layout rules', () => {
  it('segmented controls wrap when their labels no longer fit', () => {
    expect(CSS).toMatch(/\.segmented \{[^}]*flex-wrap: wrap/);
    expect(CSS).toMatch(/\.seg \{[^}]*min-width: max-content/);
    // the gap between buttons is the ink showing through, so each button must paint its own ground (a later "background: none" blanks them)
    const seg = /\.seg \{([^}]*)\}/.exec(CSS)[1];
    expect(seg).toMatch(/background: var\(--surface\)/);
    expect(seg).not.toMatch(/background: none/);
  });
  it('the play button is a fixed circle that never squeezes', () => {
    expect(CSS).toMatch(/\.play-btn \{ flex: none; aspect-ratio: 1; \}/);
  });
  it('the player bar answers to its own width: fewer buttons below 304 px, a tighter bar below 260 px', () => {
    expect(CSS).toMatch(/\.transport \{ container-type: inline-size/);
    expect(CSS).toMatch(/@container tp \(max-width: 303px\) \{[^}]*\.transport-time \{ display: none; \}/);
    expect(CSS).toMatch(/@container tp \(max-width: 259px\)/);
  });
  it('landscape on a phone makes the player one slim row', () => {
    expect(CSS).toMatch(/@media \(orientation: landscape\) and \(max-height: 520px\) \{[\s\S]*grid-template-areas: 'handle handle handle' 'row scrub meta'/);
  });
  it('the Aa button can grow with its label instead of clipping', () => {
    expect(CSS).toMatch(/\.aa-btn \{ width: auto;/);
  });
  it('a hidden transport really is hidden', () => {
    expect(CSS).toMatch(/\.transport\[hidden\] \{ display: none; \}/);
  });
});
