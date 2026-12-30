// SPDX-License-Identifier: GPL-3.0-or-later
// Settings: a full screen reached from the Library. Every change applies live and is saved by main.js.
import { h } from '../../../src/shared/dom.js';
import { PACING, READER, SPEED } from '../../../src/constants.js';
import { applyReadingStyle } from '../../../src/reader/reading-surface.js';
import { LETTER_SPACING, wordSpacingFor } from '../lib/prefs.js';
import { sanitizeSkip } from '../lib/skip.js';
import { LAB, VOLS, sound } from '../lib/sound.js';
import { detent, segmented, switchControl } from './controls.js';
import { icon } from './icons.js';
import { PAGE_OPTIONS, section } from './quick-sheet.js';
import { openSheet } from './sheet.js';
import { openAboutLector } from './about-lector.js';

let names = null;
function languageName(lang) {
  const code = String(lang || '').replace('_', '-');
  if (!code) return 'Unknown language';
  try {
    names ??= new Intl.DisplayNames(['en-CA'], { type: 'language', languageDisplay: 'standard' });
    return names.of(code) || code;
  } catch {
    return code;
  }
}
// Android names such as "en-us-x-tpf-local" are codes, not names. Say the language instead.
const looksLikeCode = (name) => /^[a-z]{2,3}([-_][A-Za-z0-9]+)+$/.test(String(name ?? '').trim());

/** Rows to show: {uri, label, detail}. */
export function describeVoices(voices) {
  const counts = new Map();
  return voices.map((v) => {
    const lang = languageName(v.lang);
    if (looksLikeCode(v.name)) {
      const n = (counts.get(v.lang) ?? 0) + 1;
      counts.set(v.lang, n);
      return { uri: v.uri, lang: v.lang, label: lang, detail: `Voice ${n}` };
    }
    return { uri: v.uri, lang: v.lang, label: v.name, detail: lang };
  });
}

/** A plain text view, used for the licences. */
export function openTextView(title, loader) {
  openSheet({
    title,
    build(body) {
      const pre = h('pre', { class: 'textview', text: 'Loading…' });
      body.append(pre);
      Promise.resolve(loader()).then((t) => { pre.textContent = t; }).catch(() => { pre.textContent = 'Could not load this text.'; });
    },
  });
}

const PAUSES = [
  { value: 0, label: 'None' },
  { value: 150, label: 'Short' },
  { value: PACING.PARAGRAPH_PAUSE_MS, label: 'Normal' },
  { value: 700, label: 'Long' },
];

/**
 * @param {object} cb  getPrefs, onPrefs(patch)->prefs, getSpeed, onSpeed, engine, voiceURI, onVoice, onPreview, onBack,
 *   onClearRecent, onBackup, onRestore(file), onLicences, version,
 *   openVoices and voiceLabel (the Android app: the Voices screen replaces the plain list)
 */
export function createSettings(cb) {
  const backBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Back to library' }, on: { click: () => cb.onBack() } }, icon('back', 24));
  const scroll = h('main', { class: 'settings-scroll' });
  const el = h('section', { class: 'screen screen-settings', attrs: { 'aria-label': 'Settings', hidden: true } },
    h('header', { class: 'bar' }, backBtn, h('h1', { class: 'bar-title', text: 'Settings' }), h('span', { class: 'bar-spacer' })),
    scroll);
  const status = h('p', { class: 'fine settings-status', attrs: { role: 'status', 'aria-live': 'polite' } });
  let unsubUpdates = null;
  let paintVoiceLabel = () => {};

  function build() {
    let prefs = cb.getPrefs();
    const apply = (patch) => { prefs = { ...prefs, ...cb.onPrefs(patch) }; paintPreview(); };

    // Voice
    const voiceBox = h('div', { class: 'voice-list', attrs: { role: 'radiogroup', 'aria-label': 'Voice' } }, h('p', { class: 'muted pad', text: 'Looking for voices…' }));
    let all = [];
    let showAll = false;
    let selected = cb.voiceURI();
    const phoneBase = String(navigator.language || 'en').toLowerCase().split('-')[0];
    const paintVoices = () => {
      voiceBox.replaceChildren();
      if (!all.length) {
        voiceBox.removeAttribute('role');
        voiceBox.append(h('p', { class: 'muted pad', text: 'No offline voices found. Install one in Android Settings, then come back.' }));
        return;
      }
      voiceBox.setAttribute('role', 'radiogroup');
      const rows = describeVoices(all);
      const local = rows.filter((r) => r.lang.toLowerCase().replace('_', '-').startsWith(phoneBase) || r.uri === selected);
      const shown = showAll || !local.length ? rows : local;
      for (const r of shown) {
        const on = r.uri === selected;
        voiceBox.append(h('button', {
          class: 'voice-row',
          attrs: { type: 'button', role: 'radio', 'aria-checked': String(on) },
          on: { click: () => { selected = r.uri; cb.onVoice(r.uri); cb.onPreview(r.uri); paintVoices(); } },
        },
        h('span', { class: 'voice-name' }, h('span', { class: 'voice-label', text: r.label }), h('span', { class: 'voice-detail', text: r.detail })),
        on ? h('span', { class: 'voice-check' }, icon('check', 22)) : null));
      }
      if (!showAll && rows.length > shown.length) {
        voiceBox.append(h('button', { class: 'btn-text voice-more', attrs: { type: 'button' }, text: 'Show voices in other languages', on: { click: () => { showAll = true; paintVoices(); } } }));
      }
    };
    Promise.resolve(cb.engine.voices()).then((v) => { all = v; selected = cb.voiceURI(); paintVoices(); }).catch(() => { all = []; paintVoices(); });
    const previewBtn = h('button', { class: 'btn btn-secondary btn-block', attrs: { type: 'button' }, on: { click: () => cb.onPreview(cb.openVoices ? cb.voiceURI() : selected) } }, icon('speaker', 20), h('span', { text: 'Hear this voice' }));

    // On the phone the Voices screen replaces the plain list: natural voices, sizes, samples, remove.
    let voiceBlock = [section('Voice', voiceBox, h('div', { attrs: { style: 'margin-top:12px' } }, previewBtn))];
    if (cb.openVoices) {
      const detail = h('span', { class: 'action-detail', text: '' });
      paintVoiceLabel = async () => { try { detail.textContent = await cb.voiceLabel(); } catch { detail.textContent = ''; } };
      paintVoiceLabel();
      voiceBlock = [section('Voice',
        h('button', { class: 'row-card voice-open', attrs: { type: 'button' }, on: { click: () => cb.openVoices() } },
          h('span', { class: 'action-icon' }, icon('speaker', 22)),
          h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: 'Choose a voice' }), detail),
          h('span', { class: 'action-chev' }, icon('chevron', 20))),
        h('div', { attrs: { style: 'margin-top:4px' } }, previewBtn))];
    }

    // Reading
    const speed = segmented({ label: 'Speed', options: SPEED.PRESETS.map((v) => ({ value: v, label: `${v.toFixed(1)}×`, aria: `${v.toFixed(1)} times` })), value: cb.getSpeed(), onChange: (v) => cb.onSpeed(v) });
    const pdfView = segmented({ label: 'Open PDFs and books as', options: [{ value: 'text', label: 'Text' }, { value: 'pages', label: 'Pages' }], value: prefs.pdfView === 'pages' ? 'pages' : 'text', onChange: (v) => apply({ pdfView: v }) });
    const skipBy = segmented({ label: 'Skip by', options: [{ value: '5s', label: '5 seconds' }, { value: '10s', label: '10 seconds' }, { value: '2s', label: '2 sentences' }], value: sanitizeSkip(prefs.skipBy), onChange: (v) => apply({ skipBy: v }) });
    const pause = segmented({ label: 'Pause between paragraphs', options: PAUSES, value: PAUSES.reduce((b, p) => (Math.abs(p.value - prefs.paragraphPauseMs) < Math.abs(b.value - prefs.paragraphPauseMs) ? p : b)).value, onChange: (v) => apply({ paragraphPauseMs: v }) });

    // Page
    const preview = h('div', { class: 'preview', attrs: { 'aria-label': 'Preview of the reading style' } },
      h('p', { class: 'preview-text' }, h('span', { class: 'lamp' }, 'A calm voice reads one ', h('span', { class: 'preview-word', text: 'sentence' }), ' at a time,'), ' and the band follows along.'));
    function paintPreview() {
      applyReadingStyle(preview, prefs);
      preview.style.setProperty('--read-ls', `${prefs.letterSpacing}em`);
      preview.style.setProperty('--read-ws', `${wordSpacingFor(prefs.letterSpacing)}em`);
      preview.classList.toggle('no-word', !prefs.wordHighlight);
    }
    paintPreview();
    const page = segmented({ label: 'Page colour', options: PAGE_OPTIONS, value: prefs.background, onChange: (v) => apply({ background: v }) });
    const sr = READER.RANGES.size;
    const sizeVal = h('span', { class: 'scale-value', text: `${prefs.size} px` });
    const size = detent({ label: 'Text size', min: sr.min, max: sr.max, step: 2, value: prefs.size, format: (v) => `${v} px`, onChange: (v) => { sizeVal.textContent = `${v} px`; apply({ size: v }); } });
    const lhVal = h('span', { class: 'scale-value', text: prefs.lineHeight.toFixed(1) });
    const lh = detent({ label: 'Line spacing', min: 1.3, max: 2.0, step: 0.1, value: prefs.lineHeight, format: (v) => v.toFixed(1), onChange: (v) => { lhVal.textContent = v.toFixed(1); apply({ lineHeight: v }); } });
    const lsText = (v) => `${v.toFixed(2)} em`;
    const lsVal = h('span', { class: 'scale-value', text: lsText(prefs.letterSpacing) });
    const ls = detent({ label: 'Letter spacing', min: LETTER_SPACING.MIN, max: LETTER_SPACING.MAX, step: LETTER_SPACING.STEP, value: prefs.letterSpacing, format: lsText, onChange: (v) => { lsVal.textContent = lsText(v); apply({ letterSpacing: v }); } });

    const switchRow = (label, detail, key) => h('div', { class: 'set-row' },
      h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: label }), detail ? h('span', { class: 'action-detail', text: detail }) : null),
      switchControl({ label, value: prefs[key], onChange: (v) => apply({ [key]: v }) }));

    // Library and privacy
    const restoreInput = h('input', { class: 'visually-hidden', attrs: { type: 'file', accept: '.json,application/json', tabindex: '-1', 'aria-hidden': 'true' } });
    restoreInput.addEventListener('change', () => {
      const f = restoreInput.files?.[0];
      restoreInput.value = '';
      if (f) cb.onRestore(f);
    });
    const buttonRow = (ic, label, detail, fn, danger = false) => h('button', { class: `set-row set-button${danger ? ' is-danger' : ''}`, attrs: { type: 'button' }, on: { click: fn } },
      h('span', { class: 'action-icon' }, icon(ic, 22)),
      h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: label }), detail ? h('span', { class: 'action-detail', text: detail }) : null));

    const soundBox = soundSection();

    scroll.replaceChildren(
      h('div', { class: 'column' },
        ...voiceBlock,
        section('Reading',
          h('p', { class: 'set-sub', text: 'Speed' }), speed,
          h('div', { class: 'set-list' },
            switchRow('Underline each word', 'Follow the voice word by word.', 'wordHighlight'),
            cb.openVoices ? switchRow('Keep the screen on while reading', 'Uses more battery.', 'keepScreenOn') : null,
            switchRow('Play Up next automatically', 'When an item ends, start the next one in your Up next list.', 'upNextAuto'),
            switchRow('Academic mode for PDFs', 'Skips citations, bracketed numbers and web addresses while reading.', 'academicPdf')),
          h('p', { class: 'set-sub', text: 'Open PDFs and books as' }), pdfView,
          h('p', { class: 'view-note', text: 'Pages shows the real page when the file is saved on this phone. You can switch any time in the Aa menu.' }),
          h('p', { class: 'set-sub', text: 'Skip by' }), skipBy,
          h('p', { class: 'view-note', text: 'The skip buttons beside play, and the skip buttons on your lock screen and headphones.' }),
          h('p', { class: 'set-sub', text: 'Pause between paragraphs' }), pause),
        section('Page',
          preview,
          h('p', { class: 'set-sub', text: 'Colour' }), page,
          h('div', { class: 'set-list' }, switchRow('Follow the phone’s dark mode', 'Uses the Night page colour when the phone is dark.', 'followDark')),
          h('p', { class: 'set-sub', text: 'Text size' }), h('div', { class: 'scale-row' }, size, sizeVal),
          h('p', { class: 'set-sub', text: 'Line spacing' }), h('div', { class: 'scale-row' }, lh, lhVal),
          h('p', { class: 'set-sub', text: 'Letter spacing' }), h('div', { class: 'scale-row' }, ls, lsVal)),
        section('Library and privacy',
          h('div', { class: 'set-list' },
            switchRow('Tidy finished items after 30 days', 'Removes only items you finished, not on a shelf, not in Up next and with no notes. Nothing else is ever removed for you.', 'keepThirtyDays'),
            buttonRow('trash', 'Clear recent items', 'Removes everything from your library', () => cb.onClearRecent(), true),
            buttonRow('upload', 'Back up', 'Saves your library, places and notes to a file', () => cb.onBackup()),
            buttonRow('library', 'Restore from a backup', 'Adds what is in a Lector backup file', () => restoreInput.click()),
            restoreInput),
          status),
        soundBox,
        updatesSection(),
        section('About',
          h('p', { class: 'about-text', text: 'Everything stays on this phone. No accounts, no tracking. The network is used only for a page or PDF link you send, and natural voice downloads (checked before use).' }),
          h('div', { class: 'set-list' }, buttonRow('book', 'Why the name Lector', 'A short story', () => openAboutLector())),
          h('p', { class: 'about-meta' }, h('span', { text: `Lector ${cb.version}` }), ' ', h('button', { class: 'btn-text', attrs: { type: 'button' }, text: 'Licences', on: { click: () => cb.onLicences() } }))),
      ));
  }

  /** The Sound section: mode, volume, the reading room, the skipped-citation tick, vibration and the Sound lab. */
  function soundSection() {
    const HINT = {
      full: 'Every sound, and a quiet room tone if you switch it on. While the voice speaks, only soft reading cues play.',
      simple: 'Clean ticks and chimes only. No textures, no room tone.',
      off: 'Silent.',
    };
    const hint = h('p', { class: 'view-note', text: HINT[sound.mode()] });
    const labNote = h('p', { class: 'view-note', text: 'Sound is off. Choose Full or Simple to hear these.', attrs: { hidden: sound.mode() !== 'off' } });
    const mode = segmented({
      label: 'Sound',
      options: [{ value: 'full', label: 'Full' }, { value: 'simple', label: 'Simple' }, { value: 'off', label: 'Off' }],
      value: sound.mode(),
      onChange: (v) => { sound.set({ mode: v }); hint.textContent = HINT[v]; labNote.hidden = v !== 'off'; },
    });
    const volText = (i) => (i === 1 ? 'Quiet' : i === VOLS.length ? 'Louder' : `Level ${i}`);
    const vol = detent({
      label: 'Sound volume',
      min: 1, max: VOLS.length, step: 1, value: sound.volume() + 1, format: volText,
      onChange: (v) => sound.set({ vol: v - 1 }),
    });
    const row = (label, detail, key) => h('div', { class: 'set-row' },
      h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: label }), detail ? h('span', { class: 'action-detail', text: detail }) : null),
      switchControl({ label, value: sound.config()[key], onChange: (v) => sound.set({ [key]: v }) }));
    const variants = [['room', 'Reading room'], ['rain', 'Rain'], ['fire', 'Fireplace']];
    const variant = segmented({
      label: 'Room tone',
      options: variants.map(([value, label]) => ({ value, label })),
      value: sound.config().roomVariant,
      onChange: (v) => { sound.set({ roomVariant: v }); if (sound.config().room) sound.play('scape', undefined, { force: true }); },
    });
    const lab = h('details', { class: 'sound-lab' },
      h('summary', { class: 'set-sub sound-lab-sum', text: 'Sound lab' }),
      labNote,
      ...LAB.map((s) => h('div', { class: 'set-row' },
        h('span', { class: 'action-text' },
          h('span', { class: 'action-label' }, s.label, s.full ? h('span', { class: 'tag', text: 'Full only' }) : null),
          h('span', { class: 'action-detail', text: s.desc })),
        h('button', { class: 'icon-btn', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Play ${s.label}` }, on: { click: () => sound.play(s.id, s.id === 'detent' ? 3 : undefined, { force: true }) } }, icon('play', 22)))));
    return section('Sound',
      mode, hint,
      h('p', { class: 'set-sub', text: 'Volume' }), h('div', { class: 'scale-row' }, vol),
      h('div', { class: 'set-list' },
        row('Reading room', 'A very quiet room tone while the voice reads. Full only.', 'room'),
        h('div', { attrs: { style: 'padding:10px 0' } }, variant),
        row('Mark skipped citations with a tick', 'A faint tick where academic mode skips something. Full only.', 'skipTick'),
        row('Vibration', 'A light buzz with presses and saves.', 'vibration')),
      lab);
  }

  /** The Updates section, repainted whenever the updater's state changes. Empty where there is no native updater. */
  function updatesSection() {
    unsubUpdates?.();
    unsubUpdates = null;
    const u = cb.updater;
    if (!u?.supported) return null;
    const box = h('div', { class: 'updates' });
    const paint = () => {
      const st = u.state();
      const kids = [h('p', { class: 'about-meta', text: `Lector ${cb.version}${st.build ? `, build ${st.build}` : ''}` })];
      if (st.token === false) {
        const field = h('input', { class: 'search-field boxed', attrs: { type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'GitHub pass', placeholder: 'GitHub pass' } });
        kids.push(
          h('p', { class: 'about-text', text: 'Lector checks its GitHub page for new versions. Paste your read-only GitHub pass once.' }),
          field,
          h('button', { class: 'btn btn-secondary btn-block', attrs: { type: 'button' }, text: 'Save', on: { click: async () => { const ok = await u.saveToken(field.value); if (ok) field.value = ''; } } }));
      } else if (st.token) {
        const busy = st.busy !== '';
        kids.push(
          h('p', { class: 'about-text', text: 'Connected.' }),
          h('button', { class: 'btn btn-secondary btn-block', attrs: { type: 'button', disabled: busy }, text: st.busy === 'checking' ? 'Checking…' : 'Check for updates', on: { click: async () => { const found = await u.check(); if (!found && !u.state().error) say('Lector is up to date.'); } } }),
          h('div', { class: 'set-list' }, h('div', { class: 'set-row' },
            h('span', { class: 'action-text' }, h('span', { class: 'action-label', text: 'Check automatically' }), h('span', { class: 'action-detail', text: 'At most once a day, when Lector opens.' })),
            switchControl({ label: 'Check automatically', value: u.auto(), onChange: (v) => u.setAuto(v) }))),
          h('button', { class: 'btn-text', attrs: { type: 'button' }, text: 'Forget the pass', on: { click: () => u.forget() } }));
      }
      if (st.update) {
        const pct = st.progress;
        kids.push(h('div', { class: 'update-card' },
          h('p', { class: 'about-text', text: `A new version of Lector is ready (build ${st.update.build}).` }),
          h('button', { class: 'btn btn-primary btn-block', attrs: { type: 'button', disabled: st.busy !== '' }, text: st.busy === 'installing' ? (typeof pct === 'number' ? `Downloading ${pct}%` : 'Downloading…') : 'Install', on: { click: () => cb.onInstallUpdate() } })));
      }
      if (st.error) kids.push(h('p', { class: 'fine update-error', attrs: { role: 'alert' }, text: st.error }));
      box.replaceChildren(...kids);
    };
    const say = (m) => { status.textContent = m; };
    unsubUpdates = u.subscribe(paint);
    paint();
    u.loadInfo();
    u.refreshToken();
    return section('Updates', box);
  }

  return {
    el,
    /** Rebuilds the screen from the current prefs (on opening, and after a restore). */
    open() { status.textContent = ''; build(); scroll.scrollTop = 0; },
    /** The line under "Choose a voice" (after the voice changes). */
    refreshVoice() { paintVoiceLabel(); },
    say(msg) { status.textContent = msg; },
    focusBack: () => backBtn.focus(),
  };
}
