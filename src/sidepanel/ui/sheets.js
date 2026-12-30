// SPDX-License-Identifier: GPL-3.0-or-later
// Sheets and dialogs. One "Reading options" sheet with three tabs (Look, Voice, Contents)
// replaces separate Display, Voice and Outline sheets, so every adjustment lives in one place
// and the reader's transport bar stays calm.
import { h } from '../../shared/dom.js';
import { t } from '../../shared/i18n.js';
import { openSheet } from './components.js';
import { buildLookControls } from './look-controls.js';
import { buildVoiceControls } from './voice-controls.js';

const TABS = ['look', 'voice', 'contents'];

function buildContents({ doc, currentSentence, onPick, close }) {
  if (!doc || !doc.headings.length) return h('p', { class: 'empty-note', text: doc ? t('outlineEmpty') : t('contentsNothing') });
  const currentBlock = doc.sentences[currentSentence]?.blockIndex ?? 0;
  let active = null;
  for (const hd of doc.headings) if (hd.blockIndex <= currentBlock) active = hd;
  const minLevel = Math.min(...doc.headings.map((x) => x.level));
  return h('ul', { class: 'outline-list' }, doc.headings.map((hd) =>
    h('li', { attrs: { style: `padding-inline-start:${(hd.level - minLevel) * 16}px` } },
      h('button', {
        class: 'outline-item', text: hd.text, attrs: { type: 'button', 'aria-current': hd === active ? 'true' : undefined },
        on: { click: () => { close(); onPick(hd.sentenceIndex); } },
      }))));
}

/**
 * @param {{host: HTMLElement, trigger?: HTMLElement, tab?: 'look'|'voice'|'contents', getPrefs: () => object, setPrefs: (p: object) => void,
 *          voices: () => Promise<any[]>, previewSample: (engineId: string, voice: string) => void,
 *          natural: import('../../engines/piper-voice.js').PiperVoice, doc: object | null, currentSentence: number,
 *          onPick: (i: number) => void, registerSync: (fn: ((p: object) => void) | null) => void}} o
 */
export function openOptionsSheet({ host, trigger, tab = 'look', getPrefs, setPrefs, voices, previewSample, natural, doc, currentSentence, onPick, registerSync }) {
  const look = buildLookControls({ getPrefs, setPrefs });
  const voice = buildVoiceControls({ getPrefs, setPrefs, voices, previewSample, natural });
  registerSync((p) => { look.sync(p); voice.sync(p); });

  let handle;
  const panels = {
    look: look.element,
    voice: voice.element,
    contents: buildContents({ doc, currentSentence, onPick, close: () => handle.close() }),
  };
  const labels = { look: t('tabLook'), voice: t('tabVoice'), contents: t('tabContents') };

  const tabButtons = TABS.map((id) =>
    h('button', { class: 'tab', text: labels[id], data: { tab: id }, attrs: { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `panel-${id}` } }));
  const tablist = h('div', { class: 'tabs', attrs: { role: 'tablist', 'aria-label': t('optionsTitle') } }, tabButtons);
  const body = h('div', { class: 'tab-panels' }, TABS.map((id) =>
    h('div', { class: 'tab-panel', attrs: { role: 'tabpanel', id: `panel-${id}`, 'aria-labelledby': `tab-${id}` } }, panels[id])));

  const select = (id, focus = false) => {
    tabButtons.forEach((b) => {
      const on = b.dataset.tab === id;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    body.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.id !== `panel-${id}`; });
    if (focus) tabButtons.find((b) => b.dataset.tab === id)?.focus();
  };
  tabButtons.forEach((b) => b.addEventListener('click', () => select(b.dataset.tab)));
  tablist.addEventListener('keydown', (e) => {
    const i = TABS.indexOf(document.activeElement?.dataset?.tab);
    if (i < 0) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); select(TABS[(i + 1) % TABS.length], true); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); select(TABS[(i - 1 + TABS.length) % TABS.length], true); }
  });
  select(tab);

  handle = openSheet({ host, trigger, title: t('optionsTitle'), headerNode: tablist, body, onClose: () => { registerSync(null); voice.dispose(); } });
  handle.element.querySelector('.tab[aria-selected="true"]')?.focus();
  return handle;
}

export function openFixPronunciationSheet({ host, trigger, written, onHear, onSave }) {
  const from = h('input', { class: 'input', attrs: { id: 'fix-from', type: 'text', maxlength: 200, value: written, autocomplete: 'off' } });
  const to = h('input', { class: 'input', attrs: { id: 'fix-to', type: 'text', maxlength: 200, autocomplete: 'off' } });
  const error = h('p', { class: 'field-error', attrs: { role: 'alert', hidden: true } });
  let handle;
  const save = h('button', { class: 'btn btn-primary', text: t('actionSave'), attrs: { type: 'button' }, on: {
    click: async () => {
      if (!from.value.trim() || !to.value.trim()) { error.textContent = t('fixNeedBoth'); error.hidden = false; return; }
      const ok = await onSave({ from: from.value.trim(), to: to.value.trim() });
      if (ok === false) { error.textContent = t('fixNoRoom'); error.hidden = false; return; }
      handle.close();
    } } });
  const body = h('div', { class: 'stack' },
    h('div', { class: 'field' }, h('label', { class: 'field-label', text: t('fixWritten'), attrs: { for: 'fix-from' } }), from),
    h('div', { class: 'field' }, h('label', { class: 'field-label', text: t('fixSayAs'), attrs: { for: 'fix-to' } }), to),
    h('button', { class: 'btn btn-small', text: t('fixHear'), attrs: { type: 'button' }, on: { click: () => to.value.trim() && onHear(to.value.trim()) } }),
    h('p', { class: 'field-hint', text: t('fixScopeNote') }),
    error,
    h('div', { class: 'sheet-actions' },
      h('button', { class: 'btn', text: t('actionCancel'), attrs: { type: 'button' }, on: { click: () => handle.close() } }), save));
  handle = openSheet({ host, trigger, title: t('fixTitle'), body, doneLabel: t('actionCancel') });
  (written ? to : from).focus();
  return handle;
}

export function openDiagnosticSheet({ host, trigger, report }) {
  const area = h('textarea', { class: 'report', attrs: { readonly: true, rows: 10, 'aria-label': t('diagTitle') } });
  area.value = report;
  const status = h('p', { class: 'field-hint', attrs: { role: 'status' } });
  const body = h('div', { class: 'stack' },
    h('p', { text: t('diagIntro') }), area,
    h('button', { class: 'btn btn-primary', text: t('diagCopy'), attrs: { type: 'button' }, on: { click: async () => {
      try { await navigator.clipboard.writeText(report); status.textContent = t('diagCopied'); } catch { area.select(); status.textContent = t('diagCopyFailed'); }
    } } }), status);
  return openSheet({ host, trigger, title: t('diagTitle'), body });
}

/** Keyboard shortcuts and "something not working?" in one calm place. */
export function openHelpSheet({ host, trigger, onDiagnostic }) {
  const rows = [
    ['Space', t('keyPlayPause')], ['←  →', t('keyPrevNext')], ['R', t('keyRepeat')],
    ['H  /  Shift+H', t('keyHeadings')], ['?', t('keyHelp')], ['Esc', t('keyClose')],
  ];
  const body = h('div', { class: 'stack' },
    h('div', { class: 'section-head' }, h('h3', { class: 'section-title', text: t('helpShortcuts') })),
    h('dl', { class: 'keys' }, rows.flatMap(([k, d]) => [h('dt', {}, h('kbd', { text: k })), h('dd', { text: d })])),
    h('div', { class: 'section-head' }, h('h3', { class: 'section-title', text: t('helpProblem') })),
    h('p', { class: 'field-hint', text: t('helpProblemDesc') }),
    h('button', { class: 'btn', text: t('menuDiagnostic'), attrs: { type: 'button' }, on: { click: () => onDiagnostic() } }));
  return openSheet({ host, trigger, title: t('helpTitle'), body });
}
