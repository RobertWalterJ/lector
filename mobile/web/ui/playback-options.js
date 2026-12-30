// SPDX-License-Identifier: GPL-3.0-or-later
// The playback options under the player bar's transport row: speed (big readout, minus and plus, a slider and
// quick chips), voice (the ones already on the phone), the sleep timer and keep-the-screen-on, all applied
// live while reading. The panel in transport-panel.js owns the open and close; this builds the content.
import { h } from '../../../src/shared/dom.js';
import { SPEED } from '../../../src/constants.js';
import { icon } from './icons.js';
import { haptic } from './controls.js';
import { section } from './quick-sheet.js';
import { SPEED_CHIPS, atLimit, clampSpeed, installedVoices, matchingChip, speedLabel, speedNumber, speedWords, stepSpeed, voiceLoadingText } from '../lib/now-playing.js';

const APPLY_EVERY_MS = 120;
/** A voice that has not been heard after this long stops showing as loading. */
const LOADING_GIVE_UP_MS = 20000;

/**
 * @param {HTMLElement} body  where the sections go
 * @param {{speed: number, onSpeed: (v: number) => void, collapse?: () => void,
 *   voices?: (() => Promise<object[]>) | null, getVoiceId?: () => string, onVoice?: (id: string) => void,
 *   onMoreVoices?: () => void, sleepLabel?: string, onSleep?: () => void, isPlaying?: () => boolean,
 *   onVoiceStatus?: (fn: (e: {voiceId: string, loading: boolean}) => void) => () => void,
 *   upNextLabel?: string, onUpNext?: () => void,
 *   keepScreenOn?: boolean, onKeepScreenOn?: (on: boolean) => void}} o
 *   `voices` is null when the reader cannot list voices (a browser preview); the Voice part is then left out.
 *   `onVoiceStatus` subscribes to "the voice has started to be heard" so the spinner can end; it returns an unsubscribe.
 *   `collapse` folds the panel away (before the sleep list or the voices sheet opens).
 * @returns {{destroy: () => void, speedBlock: HTMLElement}}
 */
export function buildPlaybackOptions(body, o) {
  const cleanups = [];
  const api = { close: () => o.collapse?.() };
  let speed = clampSpeed(o.speed);

  // ---- speed
  const readout = h('div', { class: 'np-readout', attrs: { 'aria-hidden': 'true' } });
  const minus = h('button', { class: 'np-step', attrs: { type: 'button', 'aria-label': 'Slower by 0.1' }, on: { click: () => change(stepSpeed(speed, -1), true) } }, icon('minus', 24));
  const plus = h('button', { class: 'np-step', attrs: { type: 'button', 'aria-label': 'Faster by 0.1' }, on: { click: () => change(stepSpeed(speed, 1), true) } }, icon('plus', 24));
  const slider = h('input', { class: 'np-slider', attrs: { type: 'range', min: String(SPEED.MIN), max: String(SPEED.MAX), step: String(SPEED.STEP), 'aria-label': 'Reading speed' } });
  const chips = SPEED_CHIPS.map((c) => h('button', { class: 'np-chip', attrs: { type: 'button', 'aria-label': `${speedNumber(c)} times` }, text: speedLabel(c), on: { click: () => change(c, true) } }));
  const live = h('div', { class: 'visually-hidden', attrs: { role: 'status', 'aria-live': 'polite' } });

  // The engine hears a change at the next sentence; a drag on the slider is passed on a few times a
  // second, with the last value always delivered.
  let lastApplied = 0;
  let trailing = 0;
  function apply(v) {
    clearTimeout(trailing);
    trailing = 0;
    lastApplied = Date.now();
    o.onSpeed(v);
  }
  function applySoon(v) {
    const wait = APPLY_EVERY_MS - (Date.now() - lastApplied);
    clearTimeout(trailing);
    if (wait <= 0) apply(v);
    else trailing = setTimeout(() => apply(v), wait);
  }

  function paintSpeed() {
    readout.textContent = speedLabel(speed);
    slider.value = String(speed);
    slider.style.setProperty('--p', `${((speed - SPEED.MIN) / (SPEED.MAX - SPEED.MIN)) * 100}%`);
    slider.setAttribute('aria-valuetext', speedWords(speed));
    minus.disabled = atLimit(speed, -1);
    plus.disabled = atLimit(speed, 1);
    const on = matchingChip(speed);
    chips.forEach((b, i) => b.setAttribute('aria-pressed', String(SPEED_CHIPS[i] === on)));
  }
  function change(v, immediate) {
    const next = clampSpeed(v);
    if (next === speed) return;
    speed = next;
    haptic(6);
    paintSpeed();
    if (immediate) apply(next); else applySoon(next);
    live.textContent = `Speed ${speedWords(next)}`;
  }
  slider.addEventListener('input', () => change(slider.value, false));
  slider.addEventListener('change', () => apply(speed));
  paintSpeed();

  const speedBlock = section('Speed',
    h('div', { class: 'np-speed' }, minus, readout, plus),
    slider,
    h('div', { class: 'np-chips' }, chips),
  );
  speedBlock.classList.add('np-section');
  body.append(speedBlock, live);

  // ---- voice
  if (o.voices) {
    const box = h('div', { class: 'voice-list np-voices', attrs: { role: 'radiogroup', 'aria-label': 'Voice' } });
    const note = h('p', { class: 'np-note', attrs: { role: 'status', 'aria-live': 'polite' } });
    const more = h('button', { class: 'btn-text np-more', attrs: { type: 'button' }, text: 'More voices', on: { click: () => { api.close(); o.onMoreVoices?.(); } } });
    const voiceBlock = section('Voice', box, note, h('div', { class: 'np-more-row' }, more));
    voiceBlock.classList.add('np-section');
    box.append(h('p', { class: 'muted pad', text: 'Looking for voices…' }));
    body.append(voiceBlock);
    let loaded = [];
    let shownId = o.getVoiceId?.() ?? ''; // the check; it moves when the new voice is heard
    let loadingId = '';
    let loadingTimer = 0;
    const labelOf = (id) => installedVoices(loaded, id).find((x) => x.id === id)?.label ?? 'voice';
    const paintVoices = () => {
      const list = installedVoices(loaded, shownId);
      box.replaceChildren(...list.map((v) => {
        const busy = v.id === loadingId;
        return h('button', {
          class: `voice-row${busy ? ' is-loading' : ''}`, attrs: { type: 'button', role: 'radio', 'aria-checked': String(v.selected), 'aria-busy': String(busy), 'data-voice': v.id },
          on: { click: () => pick(v) },
        },
        h('span', { class: 'voice-name' }, h('span', { class: 'voice-label', text: busy ? voiceLoadingText(v.label) : v.label }), h('span', { class: 'voice-detail', text: v.detail })),
        busy ? h('span', { class: 'np-spinner', attrs: { 'aria-hidden': 'true' } }) : null,
        v.selected && !busy ? h('span', { class: 'voice-check', attrs: { 'aria-hidden': 'true' } }, icon('check', 22)) : null);
      }));
    };
    const heard = () => {
      clearTimeout(loadingTimer);
      if (!loadingId) return;
      shownId = loadingId;
      loadingId = '';
      note.textContent = '';
      paintVoices();
    };
    const pick = (v) => {
      if (v.selected || v.id === loadingId) return;
      haptic(6);
      o.onVoice?.(v.id);
      clearTimeout(loadingTimer);
      if (o.isPlaying?.() && o.onVoiceStatus) {
        loadingId = v.id;
        note.textContent = '';
        live.textContent = voiceLoadingText(labelOf(v.id)); // the row itself shows it; this is for screen readers
        loadingTimer = setTimeout(heard, LOADING_GIVE_UP_MS);
      } else {
        loadingId = '';
        shownId = v.id;
        note.textContent = o.isPlaying?.() ? '' : `${v.label} will read when you press play.`;
      }
      paintVoices();
      box.querySelector(`[data-voice="${CSS.escape(v.id)}"]`)?.focus({ preventScroll: true });
    };
    const off = o.onVoiceStatus?.((e) => { if (e && e.loading === false && (!e.voiceId || e.voiceId === loadingId)) heard(); });
    cleanups.push(() => { clearTimeout(loadingTimer); off?.(); });
    Promise.resolve(o.voices()).then((list) => { loaded = Array.isArray(list) ? list : []; paintVoices(); })
      .catch(() => { loaded = []; paintVoices(); });
  }

  // ---- sleep timer (a quiet row: it opens the same list as the menu)
  if (o.onSleep) {
    body.append(h('button', { class: 'np-row', attrs: { type: 'button' }, on: { click: () => { api.close(); o.onSleep(); } } },
      h('span', { class: 'np-row-ic', attrs: { 'aria-hidden': 'true' } }, icon('timer', 22)),
      h('span', { class: 'np-row-text' }, h('span', { class: 'voice-label', text: 'Sleep timer' }), h('span', { class: 'voice-detail', text: o.sleepLabel || 'Off' })),
      h('span', { class: 'np-row-go', attrs: { 'aria-hidden': 'true' } }, icon('chevron', 20))));
  }

  // ---- Up next (opens the list)
  if (o.onUpNext) {
    body.append(h('button', { class: 'np-row', attrs: { type: 'button' }, on: { click: () => { api.close(); o.onUpNext(); } } },
      h('span', { class: 'np-row-ic', attrs: { 'aria-hidden': 'true' } }, icon('queue', 22)),
      h('span', { class: 'np-row-text' }, h('span', { class: 'voice-label', text: 'Up next' }), h('span', { class: 'voice-detail', text: o.upNextLabel || 'Nothing queued' })),
      h('span', { class: 'np-row-go', attrs: { 'aria-hidden': 'true' } }, icon('chevron', 20))));
  }

  // ---- keep the screen on (a quiet switch row)
  if (o.onKeepScreenOn) {
    let on = Boolean(o.keepScreenOn);
    const sw = h('span', { class: 'switch', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'switch-knob' }));
    const row = h('button', { class: 'np-row np-row-switch', attrs: { type: 'button', role: 'switch', 'aria-checked': String(on) } },
      h('span', { class: 'np-row-ic', attrs: { 'aria-hidden': 'true' } }, icon('eye', 22)),
      h('span', { class: 'np-row-text' }, h('span', { class: 'voice-label', text: 'Keep the screen on' }), h('span', { class: 'voice-detail', text: 'Uses more battery.' })),
      sw);
    row.addEventListener('click', () => {
      on = !on;
      row.setAttribute('aria-checked', String(on));
      haptic(4);
      o.onKeepScreenOn(on);
    });
    body.append(row);
  }

  return { destroy: () => { for (const f of cleanups.splice(0)) f(); }, speedBlock: body.querySelector('.np-section') };
}
