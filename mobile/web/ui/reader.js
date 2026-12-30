// SPDX-License-Identifier: GPL-3.0-or-later
// Reader: the text is the hero. Top bar, reading area, transport bar. This module only builds and
// updates the elements; main.js owns the state and the playback controller.
import { h } from '../../../src/shared/dom.js';
import { applyReadingStyle } from '../../../src/reader/reading-surface.js';
import { icon } from './icons.js';
import { haptic } from './controls.js';
import { createScrubber } from './scrubber.js';
import { createPageView } from './page-view.js';
import { createBookPane } from './book-pane.js';
import { createTransportPanel } from './transport-panel.js';
import { wordSpacingFor } from '../lib/prefs.js';
import { takeHint } from '../lib/sheet-drag.js';
import { skipLabel, skipSeconds } from '../lib/skip.js';
import { speedButtonLabel, speedLabel } from '../lib/now-playing.js';
import { STEP_LABEL } from '../lib/error-copy.js';

/**
 * @param {{onBack: () => void, onQuick: () => void, onMore: () => void, onPlay: () => void, onPrev: () => void, onNext: () => void,
 *          onBuildOptions: (into: HTMLElement, collapse: () => void) => ({destroy: () => void, speedBlock?: HTMLElement} | null),
 *          onCover?: (px: number) => void,
 *          onSkip: (direction: -1 | 1) => void, onReturn: () => void, onRetry: () => void, onPickFile?: () => void, onPaste?: () => void,
 *          onSeek: (i: number) => void, previewFor: (i: number) => string,
 *          onPrevSection: () => void, onNextSection: () => void,
 *          onPageTap: (blockIndex: number, offset: number) => void, onPageBlank: () => void, onPageAway: (away: boolean) => void,
 *          loadBook?: () => Promise<object>, onBookTap?: (sentence: number) => void, onBookPress?: (sentence: number) => void,
 *          onBookBlank?: () => void, onBookAway?: (away: boolean) => void, onBookWhere?: (w: object) => void}} cb
 */
export function createReader(cb) {
  const source = h('div', { class: 'reader-source' });
  const title = h('div', { class: 'reader-title' });
  const backBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Back to library' }, on: { click: () => cb.onBack() } }, icon('back', 24));
  const aaBtn = h('button', { class: 'icon-btn aa-btn', attrs: { type: 'button', 'aria-label': 'Text size and page colour' }, on: { click: () => cb.onQuick() } }, h('span', { attrs: { 'aria-hidden': 'true' }, text: 'Aa' }));
  const moreBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'More options', 'aria-haspopup': 'dialog' }, on: { click: () => cb.onMore() } }, icon('more', 24));

  const reading = h('div', { class: 'reading', attrs: { tabindex: '-1', role: 'document', 'aria-label': 'Article text' } });
  const state = h('div', { class: 'reader-state', attrs: { hidden: true } });
  const returnPill = h('button', { class: 'pill-return', attrs: { type: 'button', hidden: true }, on: { click: () => cb.onReturn() } }, icon('down', 18), h('span', { text: 'Back to where I was' }));
  const pages = createPageView({ onTap: (b, o) => cb.onPageTap(b, o), onBlank: () => cb.onPageBlank(), onAway: (a) => cb.onPageAway(a) });
  const book = createBookPane({
    loadBook: () => cb.loadBook(),
    onTap: (i) => cb.onBookTap?.(i),
    onPress: (i) => cb.onBookPress?.(i),
    onBlank: () => cb.onBookBlank?.(),
    onAway: (a) => cb.onBookAway?.(a),
    onWhere: (w) => cb.onBookWhere?.(w),
  });
  const area = h('div', { class: 'reading-area' }, reading, pages.el, book.el, state, returnPill);
  // One quiet line above the text, e.g. what was set aside from a PDF. Dismissible.
  const noticeText = h('p', { class: 'notice-text' });
  const noticeAction = h('button', { class: 'btn-text notice-action', attrs: { type: 'button', hidden: true } });
  const notice = h('div', { class: 'reader-notice', attrs: { hidden: true } },
    noticeText,
    noticeAction,
    h('button', { class: 'icon-btn notice-close', attrs: { type: 'button', 'aria-label': 'Dismiss this note' }, on: { click: () => { notice.hidden = true; } } }, icon('x', 18)),
  );

  const info = h('div', { class: 'transport-info', attrs: { 'aria-live': 'off' } });
  // The speed, always in reach: tap to open the playback options (speed first). Swiping up on the bar does the same.
  const speedBtn = h('button', { class: 'speed-pill', attrs: { type: 'button' }, on: { click: () => { haptic(6); panelCtl.expand({ toSpeed: true }); } } }, h('span', { class: 'speed-pill-face', attrs: { 'aria-hidden': 'true' } }));
  const speedFace = speedBtn.firstChild;
  function paintSpeedPill(v) {
    speedFace.textContent = speedLabel(v);
    speedBtn.setAttribute('aria-label', speedButtonLabel(v));
  }
  paintSpeedPill(1);
  // Tap for a sentence, press and hold for a section.
  const skipButton = (label, longLabel, tap, hold) => {
    let timer = 0;
    let held = false;
    const btn = h('button', { class: 'icon-btn transport-skip', attrs: { type: 'button', 'aria-label': label, 'aria-description': longLabel } }, icon(label.startsWith('Previous') ? 'prev' : 'next', 26));
    const stop = () => clearTimeout(timer);
    btn.addEventListener('pointerdown', () => {
      held = false;
      clearTimeout(timer);
      timer = setTimeout(() => { held = true; haptic(12); hold(); }, 500);
    });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(t, stop);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      if (held) { held = false; return; }
      tap();
    });
    return btn;
  };
  const prevBtn = skipButton('Previous sentence', 'Press and hold for the previous section.', () => cb.onPrev(), () => cb.onPrevSection());
  const nextBtn = skipButton('Next sentence', 'Press and hold for the next section.', () => cb.onNext(), () => cb.onNextSection());
  // Skip by a little time (or two sentences): a circular arrow with the amount inside.
  const timeSkip = (direction) => {
    const num = h('span', { class: 'skip-num', attrs: { 'aria-hidden': 'true' } });
    const btn = h('button', { class: 'icon-btn transport-time', attrs: { type: 'button' }, on: { click: () => { haptic(8); cb.onSkip(direction); } } },
      icon(direction < 0 ? 'skipBack' : 'skipFwd', 30), num);
    return { btn, num };
  };
  const skipBack = timeSkip(-1);
  const skipFwd = timeSkip(1);
  function paintSkip(setting) {
    const sec = skipSeconds(setting);
    for (const [s, dir] of [[skipBack, -1], [skipFwd, 1]]) {
      s.btn.setAttribute('aria-label', skipLabel(setting, dir));
      s.btn.classList.toggle('is-sentences', !sec);
      s.num.textContent = sec ? String(sec) : '2';
    }
  }
  paintSkip('10s');
  const playBtn = h('button', { class: 'play-btn', attrs: { type: 'button', 'aria-label': 'Play' }, on: { click: () => { haptic(6); cb.onPlay(); } } });
  const scrubber = createScrubber({ onSeek: (i) => cb.onSeek(i), previewFor: (i) => cb.previewFor(i) });
  const live = h('div', { class: 'visually-hidden', attrs: { 'aria-live': 'polite', role: 'status' } });

  // The grab handle at the top edge of the bar: tap it, or pull it up, and the bar grows into the full player.
  const optionsId = 'playback-options';
  const pullBtn = h('button', { class: 'pull-handle', attrs: { type: 'button', 'aria-label': 'Show playback options', 'aria-expanded': 'false', 'aria-controls': optionsId } },
    h('span', { class: 'pull-bar', attrs: { 'aria-hidden': 'true' } }),
    h('span', { class: 'pull-hint', attrs: { 'aria-hidden': 'true' } }, icon('chevronUp', 18)));
  let hintTimer = 0;

  // The bar (handle, progress line, info line, transport row) is the top of the panel; the options sit under it.
  const head = h('div', { class: 'transport-head' },
    pullBtn,
    scrubber.el,
    h('div', { class: 'transport-meta' }, info, speedBtn),
    h('div', { class: 'transport-row' },
      h('div', { class: 'transport-main' }, skipBack.btn, prevBtn, playBtn, nextBtn, skipFwd.btn),
    ),
    live,
  );
  const optionsContent = h('div', { class: 'np-content' });
  const extra = h('div', { class: 'transport-extra', attrs: { id: optionsId, role: 'region', 'aria-label': 'Playback options', tabindex: '-1', inert: '' } }, optionsContent);
  const panel = h('div', { class: 'transport-panel' }, head, extra);
  const transport = h('footer', { class: 'transport' }, panel);
  const dim = h('div', { class: 'reader-dim', attrs: { 'aria-hidden': 'true' } });
  area.append(dim);

  const panelCtl = createTransportPanel({
    transport, panel, head, extra, content: optionsContent, scrim: dim, handle: pullBtn,
    viewport: () => el.clientHeight || innerHeight,
    build: () => cb.onBuildOptions(optionsContent, () => panelCtl.close()),
    onCover: (px) => cb.onCover?.(px),
    onOpened: () => pullBtn.classList.remove('is-hinting'),
  });

  const el = h('section', { class: 'screen screen-reader', attrs: { 'aria-label': 'Reader', hidden: true } },
    h('header', { class: 'bar reader-bar' }, backBtn, h('div', { class: 'reader-heading' }, source, title), aaBtn, moreBtn),
    notice,
    area,
    transport,
  );

  let playing = false;
  let finished = false;
  let infoText = '';
  let sleepNote = '';
  function paintInfo() {
    if (finished) return;
    info.textContent = infoText && sleepNote ? `${infoText} \u00b7 Sleep ${sleepNote}` : infoText;
  }
  function paintPlay() {
    playBtn.replaceChildren(icon(finished ? 'replay' : playing ? 'pause' : 'play', 32));
    playBtn.setAttribute('aria-label', finished ? 'Read again from the start' : playing ? 'Pause' : 'Play');
    playBtn.classList.toggle('is-playing', playing);
  }
  paintPlay();

  return {
    el,
    reading,
    pages,
    book,
    /** 'text' shows the reading text; 'pages' shows the PDF pages; 'book' shows a book's own pages. */
    setMode(mode) {
      const on = mode === 'pages';
      const bk = mode === 'book';
      reading.hidden = on || bk;
      pages.el.hidden = !on;
      book.el.hidden = !bk;
      area.classList.toggle('is-pages', on || bk);
      el.dataset.view = on ? 'pages' : bk ? 'book' : 'text';
      if (on) pages.show();
    },
    get mode() { return el.dataset.view === 'pages' ? 'pages' : el.dataset.view === 'book' ? 'book' : 'text'; },
    setTicks: (list) => scrubber.setTicks(list),
    focusBack: () => backBtn.focus(),
    applyPrefs(prefs) {
      applyReadingStyle(el, prefs);
      // Letter spacing is the phone's own setting, in em (the shared multiplier was too wide).
      const ls = typeof prefs.letterSpacing === 'number' ? prefs.letterSpacing : 0.02;
      el.style.setProperty('--read-ls', `${ls}em`);
      el.style.setProperty('--read-ws', `${wordSpacingFor(ls)}em`);
    },
    setFocus(on) {
      el.classList.toggle('is-focus', on);
    },
    get focus() { return el.classList.contains('is-focus'); },
    setSkip: paintSkip,
    /** The sleep timer lives in the More menu now; the reader line shows it while it runs. */
    setSleep(label) {
      sleepNote = label || '';
      paintInfo();
    },
    setHeader(src, ttl) {
      source.textContent = src || '';
      title.textContent = ttl || '';
    },
    /** A quiet, dismissible line above the text. Empty or null hides it. `action` adds one button: {label, onClick}. */
    setNotice(text, action = null) {
      noticeText.textContent = text || '';
      notice.hidden = !text;
      noticeAction.hidden = !(text && action);
      noticeAction.textContent = action?.label ?? '';
      noticeAction.onclick = action ? () => action.onClick() : null;
    },
    /** Updates the loading line in place (page progress) without rebuilding the state. */
    setLoadingTitle(text) {
      const t = state.querySelector('.state-title');
      if (t && !state.hidden) t.textContent = text;
    },
    /** True while the loading line (spinner) is showing. */
    get loading() { return !state.hidden && Boolean(state.querySelector('.spinner')); },
    /** status: null | {kind: 'loading', site?, title?} | {kind: 'error', title, message, icon, steps, retry} (see lib/error-copy.js) */
    setStatus(status) {
      state.replaceChildren();
      state.hidden = !status;
      area.classList.toggle('has-state', Boolean(status));
      transport.classList.toggle('is-disabled', status?.kind === 'loading');
      transport.hidden = status?.kind === 'error'; // nothing to play: no dead controls under an error
      if (status) panelCtl.close({ instant: true });
      for (const b of [skipBack.btn, prevBtn, playBtn, nextBtn, skipFwd.btn, speedBtn, pullBtn, moreBtn, aaBtn]) b.disabled = Boolean(status);
      if (status) { infoText = ''; info.textContent = ''; }
      if (!status) return;
      if (status.kind === 'loading') {
        state.append(
          h('div', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }),
          h('p', { class: 'state-title', text: status.title || 'Getting the article…' }),
          ...(status.site ? [h('p', { class: 'state-sub', text: status.site })] : []),
        );
        state.setAttribute('role', 'status');
      } else {
        // An error says what happened (title), why (reason) and what to do next (buttons). Back is always there.
        state.setAttribute('role', 'alert');
        const go = { retry: () => cb.onRetry(), file: () => cb.onPickFile?.(), paste: () => cb.onPaste?.() };
        const steps = (status.steps ?? []).filter((id) => go[id] && (id === 'retry' ? status.retry : true));
        state.append(
          h('span', { class: 'state-art', attrs: { 'aria-hidden': 'true' } }, icon(status.icon || 'alert', 30)),
          h('p', { class: 'state-title', text: status.title || status.message }),
          ...(status.title && status.message ? [h('p', { class: 'state-sub', text: status.message })] : []),
          h('div', { class: 'state-actions' },
            ...steps.map((id, i) => h('button', { class: `btn ${i === 0 ? 'btn-primary' : 'btn-secondary'}`, attrs: { type: 'button' }, text: STEP_LABEL[id], on: { click: go[id] } })),
            h('button', { class: steps.length ? 'btn-text' : 'btn btn-secondary', attrs: { type: 'button' }, text: 'Back to library', on: { click: () => cb.onBack() } })),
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
      scrubber.set(index, total);
      const where = cb.previewFor(index) || `Sentence ${index + 1} of ${total}`;
      infoText = total ? `${where} \u00b7 ${left}` : '';
      paintInfo();
    },
    /** The pill on the bar shows the speed; it opens the Now playing sheet. */
    setSpeed: paintSpeedPill,
    focusSpeed: () => speedBtn.focus(),
    /** True when the panel is open (the back button folds it away first). */
    get panelOpen() { return panelCtl.isOpen(); },
    /** Folds the options away. Returns true when it was open. */
    collapsePanel: (opts) => panelCtl.close(opts),
    expandPanel: (opts) => panelCtl.expand(opts),
    /** The chevron nudge over the handle: the first few times the reader opens, until the sheet has been pulled up once. */
    showPullHint() {
      if (!takeHint(localStorage)) return;
      pullBtn.classList.add('is-hinting');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => pullBtn.classList.remove('is-hinting'), 4200);
    },
    setAway(away) {
      returnPill.hidden = !away;
    },
    announce(text) {
      live.textContent = text;
    },
  };
}
