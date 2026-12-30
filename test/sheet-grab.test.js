// Every sheet shows a grab handle, so every sheet must be draggable from it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../mobile/web/ui/sheet.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../mobile/web/app.css', import.meta.url), 'utf8');

describe('sheet grab handle', () => {
  it('makes sheets draggable by default', () => {
    expect(src).toMatch(/interactive = true/);
  });
  it('no caller turns dragging off while keeping the handle', () => {
    expect(src).not.toMatch(/interactive = false/);
  });
  it('the drag zone takes the touch and shows a grab cursor', () => {
    expect(css).toMatch(/\.sheet-drag-zone \{[^}]*touch-action: none[^}]*cursor: grab/);
  });
});
