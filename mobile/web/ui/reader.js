// SPDX-License-Identifier: GPL-3.0-or-later
// Reader: the text is the hero. Top bar, reading area, transport bar. This module only builds and
// updates the elements; main.js owns the state and the playback controller.
import { h } from '../../../src/shared/dom.js';
import { applyReadingStyle } from '../../../src/reader/reading-surface.js';
import { icon } from './icons.js';
import { haptic } from './controls.js';

/**
 * @param {{onBack: () => void, onSettings: () => void, onPlay: () => void, onPrev: () => void, onNext: () => void,
 *          onSpeed: () => void, onReturn: () => void, onRetry: () => void}} cb
 */
export function createReader(cb) {
  const source = h('div', { class: 'reader-source' });
  const title = h('div', { class: 'reader-title' });
  const backBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Back to Home' }, on: { click: () => cb.onBack() } }, icon('back', 24));
  const aaBtn = h('button', { class: 'icon-btn aa-btn', attrs: { type: 'button', 'aria-label': 'Voice and look' }, on: { click: () => cb.onSettings() } }, h('span', { attrs: { 'aria-hidden': 'true' }, text: 'Aa' }));

  const reading = h('div', { class: 'reading', attrs: { tabindex: '-1', role: 'document', 'aria-label': 'Article text' } });
  const state = h('div', { class: 'reader-state', attrs: { hidden: true } });
  const returnPill = h('button', { class: 'pill-return', attrs: { type: 'button', hidden: true }, on: { click: () => cb.onReturn() } }, icon('down', 18), h('span', { text: 'Back to reading' }));
  const area = h('div', { class: 'reading-area' }, reading, state, returnPill);
  // One quiet line above the text, e.g. what was set aside from a PDF. Dismissible.
  const noticeText = h('p', { class: 'notice-text' });
  const notice = h('div', { class: 'reader-notice', attrs: { hidden: true } },
    noticeText,
    h('button', { class: 'icon-btn notice-close', attrs: { type: 'button', 'aria-label': 'Dismiss this note' }, on: { click: () => { notice.hidden = true; } } }, icon('x', 18)),
  );

  const info = h('div', { class: 'transport-info', attrs: { 'aria-live': 'off' } });
  const prevBtn = h('button', { class: 'icon-btn transport-skip', attrs: { type: 'button', 'aria-label': 'Previous sentence' }, on: { click: () => cb.onPrev() } }, icon('prev', 26));
  const nextBtn = h('button', { class: 'icon-btn transport-skip', attrs: { type: 'button', 'aria-label': 'Next sentence' }, on: { click: () => cb.onNext() } }, icon('next', 26));
  const playBtn = h('button', { class: 'play-btn', attrs: { type: 'button', 'aria-label': 'Play' }, on: { click: () => { haptic(6); cb.onPlay(); } } });
  const speedBtn = h('button', { class: 'chip speed-chip', attrs: { type: 'button' }, on: { click: () => { haptic(4); cb.onSpeed(); } } });
  const live = h('div', { class: 'visually-hidden', attrs: { 'aria-live': 'polite', role: 'status' } });

  const transport = h('footer', { class: 'transport' },
    info,
    h('div', { class: 'transport-row' },
      h('div', { class: 'transport-side' }),
      h('div', { class: 'transport-main' }, prevBtn, playBtn, nextBtn),
      h('div', { class: 'transport-side transport-right' }, speedBtn),
    ),
    live,
  );

  const el = h('section', { class: 'screen screen-reader', attrs: { 'aria-label': 'Reader', hidden: true } },
    h('header', { class: 'bar reader-bar' }, backBtn, h('div', { class: 'reader-heading' }, source, title), aaBtn),
    notice,
    area,
    transport,
  );

  let playing = false;
  let finished = false;
  function paintPlay() {
    playBtn.replaceChildren(icon(finished ? 'replay' : playing ? 'pause' : 'play', 32));
    playBtn.setAttribute('aria-label', finished ? 'Read again from the start' : playing ? 'Pause' : 'Play');
    playBtn.classList.toggle('is-playing', playing);
  }
  paintPlay();

  return {
    el,
    reading,
    focusBack: () => backBtn.focus(),
    applyPrefs(prefs) {
      applyReadingStyle(el, prefs);
    },
    setHeader(src, ttl) {
      source.textContent = src || '';
      title.textContent = ttl || '';
    },
    /** A quiet, dismissible line above the text. Empty or null hides it. */
    setNotice(text) {
      noticeText.textContent = text || '';
      notice.hidden = !text;
    },
    /** Updates the loading line in place (page progress) without rebuilding the state. */
    setLoadingTitle(text) {
      const t = state.querySelector('.state-title');
      if (t && !state.hidden) t.textContent = text;
    },
    /** status: null | {kind: 'loading', site?, title?} | {kind: 'error', message, retry} */
    setStatus(status) {
      state.replaceChildren();
      state.hidden = !status;
      area.classList.toggle('has-state', Boolean(status));
      transport.classList.toggle('is-disabled', Boolean(status));
      for (const b of [prevBtn, nextBtn, playBtn, speedBtn]) b.disabled = Boolean(status);
      if (status) info.textContent = '';
      if (!status) return;
      if (status.kind === 'loading') {
        state.append(
          h('div', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }),
          h('p', { class: 'state-title', text: status.title || 'Getting the article…' }),
          status.site ? h('p', { class: 'state-sub', text: status.site }) : null,
        );
        state.setAttribute('role', 'status');
      } else {
        state.setAttribute('role', 'alert');
        state.append(
          h('p', { class: 'state-title', text: status.message }),
          h('div', { class: 'state-actions' },
            h('button', { class: 'btn btn-secondary', attrs: { type: 'button' }, text: 'Back', on: { click: () => cb.onBack() } }),
            status.retry ? h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, text: 'Try again', on: { click: () => cb.onRetry() } }) : null,
          ),
        );
      }
    },
    setPlayback({ isPlaying, isFinished }) {
      playing = isPlaying;
      finished = isFinished;
      if (finished) info.textContent = 'Finished';
      paintPlay();
    },
    setPosition({ index, total, minutesLeft }) {
      if (finished) {
        info.textContent = 'Finished';
        return;
      }
      const left = minutesLeft <= 0 ? 'Less than a minute left' : `${minutesLeft} min left`;
      info.textContent = total ? `Sentence ${index + 1} of ${total} · ${left}` : '';
    },
    setSpeed(v) {
      speedBtn.textContent = `${v.toFixed(1)}×`;
      speedBtn.setAttribute('aria-label', `Speed ${v.toFixed(1)} times. Tap to change.`);
    },
    setAway(away) {
      returnPill.hidden = !away;
    },
    announce(text) {
      live.textContent = text;
    },
  };
}
