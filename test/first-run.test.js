// @vitest-environment jsdom
// First run: the empty Library teaches the core loop, offers a short sample, points to natural voices, and goes away
// by itself once there is something in the Library.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SAMPLE_TEXT, SAMPLE_TITLE, FIRST_RUN_STEPS } from '../mobile/web/lib/first-run.js';
import { createLibrary } from '../mobile/web/ui/library.js';

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="sheet-root"></div>';
  localStorage.clear();
  globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
});

const callbacks = (extra = {}) => ({
  onOpen: vi.fn(), onRemove: vi.fn(), onAdd: vi.fn(), onSettings: vi.fn(), onSort: vi.fn(),
  onMini: { onToggle: vi.fn(), onOpen: vi.fn(), onClose: vi.fn() },
  ...extra,
});
const make = (extra) => {
  const cb = callbacks(extra);
  const lib = createLibrary(cb);
  document.getElementById('app').append(lib.el);
  return { lib, cb };
};
const item = { id: 'x', kind: 'text', title: 'Some text', source: '', sentences: 10, position: 0, progress: 0, openedAt: 1 };

describe('the first-run copy', () => {
  it('has a sample short enough to hear at once, with no em dashes', () => {
    const words = SAMPLE_TEXT.split(/\s+/).length;
    expect(words).toBeGreaterThan(40);
    expect(words).toBeLessThan(140);
    expect(`${SAMPLE_TITLE} ${SAMPLE_TEXT} ${JSON.stringify(FIRST_RUN_STEPS)}`).not.toMatch(/\u2014/);
  });
  it('teaches the three ways in: share, paste and open a file', () => {
    expect(FIRST_RUN_STEPS.map((s) => s.id)).toEqual(['share', 'paste', 'file']);
    expect(SAMPLE_TEXT).toMatch(/Share/);
    expect(SAMPLE_TEXT).toMatch(/Settings/); // points to natural voices
  });
});

describe('the empty Library', () => {
  it('shows the loop, a sample button, the paste and file steps, and natural voices when offered', () => {
    const { lib, cb } = make({ onSample: vi.fn(), onPaste: vi.fn(), onFile: vi.fn(), onVoices: vi.fn() });
    lib.refresh([]);
    const empty = lib.el.querySelector('.empty');
    expect(empty.hidden).toBe(false);
    expect(empty.classList.contains('is-first')).toBe(true);
    expect(empty.textContent).toMatch(/Share from Chrome/);
    expect(empty.textContent).toMatch(/Try a natural voice/);
    const byText = (re) => [...empty.querySelectorAll('button')].find((b) => re.test(b.textContent));
    byText(new RegExp(SAMPLE_TITLE)).click();
    byText(/Paste text or a link/).click();
    byText(/Open a file/).click();
    byText(/natural voice/).click();
    expect(cb.onSample).toHaveBeenCalledTimes(1);
    expect(cb.onPaste).toHaveBeenCalledTimes(1);
    expect(cb.onFile).toHaveBeenCalledTimes(1);
    expect(cb.onVoices).toHaveBeenCalledTimes(1);
  });
  it('leaves out what it was not given (no natural voices in a browser)', () => {
    const { lib } = make({ onSample: vi.fn() });
    lib.refresh([]);
    expect(lib.el.querySelector('.empty').textContent).not.toMatch(/natural voice/i);
  });
  it('dismisses itself once the Library has an item, and comes back when it is empty again', () => {
    const { lib } = make({ onSample: vi.fn() });
    lib.refresh([]);
    expect(lib.el.querySelector('.empty').hidden).toBe(false);
    lib.refresh([item]);
    expect(lib.el.querySelector('.empty').hidden).toBe(true);
    expect(lib.el.querySelector('.fr-steps')).toBeNull();
    lib.refresh([]);
    expect(lib.el.querySelector('.empty').hidden).toBe(false);
  });
});
