// @vitest-environment jsdom
// The progress bar must not move the place on a tap, or on a touch that heads up towards the panel handle.
import { describe, it, expect, vi } from 'vitest';
import { createScrubber } from '../mobile/web/ui/scrubber.js';

function setup() {
  const onSeek = vi.fn();
  const s = createScrubber({ onSeek, previewFor: () => '' });
  document.body.append(s.el);
  s.el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 44, right: 400, bottom: 44 });
  s.set(500, 1001); // thumb at x = 200
  return { s, onSeek };
}
const fire = (el, type, x, y = 20) => {
  const e = new Event(type, { bubbles: true });
  Object.assign(e, { clientX: x, clientY: y, pointerId: 1, button: 0 });
  el.dispatchEvent(e);
};

describe('scrubber', () => {
  it('ignores a tap on the bar away from the thumb', () => {
    const { s, onSeek } = setup();
    fire(s.el, 'pointerdown', 40);
    fire(s.el, 'pointerup', 40);
    expect(onSeek).not.toHaveBeenCalled();
  });
  it('ignores a touch that moves up, towards the panel handle', () => {
    const { s, onSeek } = setup();
    fire(s.el, 'pointerdown', 40, 30);
    fire(s.el, 'pointermove', 44, 0);
    fire(s.el, 'pointerup', 44, -30);
    expect(onSeek).not.toHaveBeenCalled();
  });
  it('seeks after a clear sideways drag', () => {
    const { s, onSeek } = setup();
    fire(s.el, 'pointerdown', 40);
    fire(s.el, 'pointermove', 80);
    fire(s.el, 'pointerup', 100);
    expect(onSeek).toHaveBeenCalledWith(250);
  });
  it('drags the thumb straight away', () => {
    const { s, onSeek } = setup();
    fire(s.el, 'pointerdown', 205);
    fire(s.el, 'pointerup', 300);
    expect(onSeek).toHaveBeenCalledWith(750);
  });
});
