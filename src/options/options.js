// SPDX-License-Identifier: GPL-3.0-or-later
// Settings: four sections, changes save instantly, no Save button.
//   Reading                 looks, behaviour
//   Voice and pronunciation speed, voice, packs, my entries
//   Privacy and data        what it sees and stores, clear all data
//   Help and about          shortcuts, diagnostic report, licences
import { URLS, FILES, LIMITS } from '../constants.js';
import { h, clear, fillIcons } from '../shared/dom.js';
import { t, localizeDom, appName } from '../shared/i18n.js';
import { loadPrefs, updatePrefs, onPrefsChanged, loadUserEntries, saveUserEntries, clearAllData, loadErrorCodes } from '../shared/storage.js';
import { parseDictionaryText, serializeDictionary } from '../pronunciation/dictionary.js';
import { PACK_IDS } from '../pronunciation/rules.js';
import { SystemVoiceEngine } from '../engines/system-voice-engine.js';
import { readPackagedText } from '../shared/network.js';
import { buildDiagnosticReport } from '../shared/diagnostics.js';
import { buildLookControls } from '../sidepanel/ui/look-controls.js';
import { buildVoiceControls } from '../sidepanel/ui/voice-controls.js';
import { PiperVoice } from '../engines/piper-voice.js';
import { slider, toggle } from '../sidepanel/ui/components.js';

const SECTIONS = ['reading', 'voice', 'privacy', 'help'];
let prefs;
let savedTimer;
let syncers = [];
const engine = new SystemVoiceEngine();
const natural = new PiperVoice();
window.addEventListener('pagehide', () => natural.unload());

function flashSaved() {
  const el = document.getElementById('saved');
  el.textContent = t('settingsSaved');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { el.textContent = ''; }, 2000);
}

async function setPrefs(patch) {
  prefs = { ...prefs, ...patch };
  syncers.forEach((fn) => fn(prefs));
  prefs = await updatePrefs(patch);
  flashSaved();
}

const getPrefs = () => prefs;
const openUrl = (url) => chrome.tabs.create({ url });
const hint = (key, ...subs) => h('p', { class: 'field-hint', text: t(key, ...subs) });
const group = (...children) => h('div', { class: 'group' }, ...children);

// ---- Sections ---------------------------------------------------------------------------------
function readingSection() {
  const looks = buildLookControls({ getPrefs, setPrefs });
  syncers.push(looks.sync);
  return [
    group(looks.element),
    group(
      h('h3', { text: t('settingsBehaviour') }),
      toggle({ id: 'autostart', label: t('settingAutoStart'), description: t('settingAutoStartDesc'), checked: prefs.autoStart, onChange: (v) => setPrefs({ autoStart: v }) }),
      toggle({ id: 'autoscroll', label: t('settingAutoScroll'), description: t('settingAutoScrollDesc'), checked: prefs.autoScroll, onChange: (v) => setPrefs({ autoScroll: v }) }),
      slider({ id: 'pause', label: t('settingPause'), min: 0, max: 1500, step: 50, value: prefs.paragraphPauseMs, valueText: (v) => t('settingPauseValue', v), minusLabel: t('ariaDecrease', t('settingPause')), plusLabel: t('ariaIncrease', t('settingPause')), onInput: (v) => setPrefs({ paragraphPauseMs: v }) }),
      hint('settingPauseDesc')),
  ];
}

async function voiceSection() {
  const voice = buildVoiceControls({
    getPrefs, setPrefs, voices: () => engine.voices(), natural,
    previewSample: (engineId, voice) => {
      engine.cancel();
      natural.stopSample();
      if (engineId === 'piper') natural.sample(t('voiceSampleText'), { speed: prefs.speed }).catch(() => {});
      else engine.speak(t('voiceSampleText'), { voiceURI: voice, rate: prefs.speed }).catch(() => {});
    },
  });
  syncers.push(voice.sync);
  natural.setVoice(prefs.piperVoice);
  return [group(voice.element), ...(await pronunciationsSection())];
}

async function pronunciationsSection() {
  let entries = await loadUserEntries();
  const list = h('ul', { class: 'entry-list' });
  const status = h('p', { class: 'field-hint', attrs: { role: 'status' } });
  const preview = h('div', { attrs: { hidden: true } });

  const renderList = () => {
    clear(list);
    if (!entries.length) list.append(h('li', { class: 'empty-note', text: t('dictEmpty') }));
    for (const [i, e] of entries.entries()) {
      list.append(h('li', { class: 'entry' },
        h('span', { class: 'entry-text' }, h('strong', { text: e.from }), h('span', { class: 'entry-arrow', text: '  →  ' }), e.to),
        h('button', { class: 'btn btn-small', text: t('actionRemove'), attrs: { type: 'button', 'aria-label': t('dictRemoveLabel', e.from) }, on: { click: () => persist(entries.filter((_, j) => j !== i)) } })));
    }
  };
  const persist = async (next) => {
    const res = await saveUserEntries(next);
    if (!res.ok) { status.textContent = t('dictFull'); return false; }
    entries = next;
    renderList();
    status.textContent = res.nearLimit ? t('dictNearLimit') : '';
    flashSaved();
    return true;
  };

  const from = h('input', { class: 'input', attrs: { id: 'new-from', type: 'text', maxlength: LIMITS.DICT_ENTRY_CHARS } });
  const to = h('input', { class: 'input', attrs: { id: 'new-to', type: 'text', maxlength: LIMITS.DICT_ENTRY_CHARS } });
  const add = async () => {
    if (!from.value.trim() || !to.value.trim()) return;
    const next = [...entries.filter((e) => e.from.toLowerCase() !== from.value.trim().toLowerCase()), { from: from.value.trim(), to: to.value.trim() }];
    if (await persist(next)) { from.value = ''; to.value = ''; from.focus(); }
  };

  // Import is untrusted input: capped, parsed as plain text, previewed before anything is saved.
  const file = h('input', { attrs: { type: 'file', accept: '.txt,text/plain', hidden: true, id: 'import-file' } });
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    clear(preview);
    if (!f) return;
    if (f.size > LIMITS.DICT_IMPORT_BYTES) { status.textContent = t('dictTooLarge'); return; }
    const { entries: incoming, errors } = parseDictionaryText(await f.text());
    preview.hidden = false;
    preview.append(
      h('h3', { text: t('dictPreviewTitle', incoming.length) }),
      errors.length ? h('p', { class: 'field-error', text: t('dictPreviewErrors', errors.length, errors.slice(0, 5).map((e) => e.line).join(', ')) }) : null,
      h('ul', { class: 'entry-list' }, incoming.slice(0, 20).map((e) => h('li', { class: 'entry' }, h('span', { class: 'entry-text', text: `${e.from}  →  ${e.to}` })))),
      incoming.length > 20 ? hint('dictPreviewMore', incoming.length - 20) : null,
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-primary', text: t('dictImportConfirm'), attrs: { type: 'button' }, on: { click: async () => {
          const keys = new Set(incoming.map((e) => e.from.toLowerCase()));
          if (await persist([...entries.filter((e) => !keys.has(e.from.toLowerCase())), ...incoming])) { clear(preview); preview.hidden = true; }
        } } }),
        h('button', { class: 'btn', text: t('actionCancel'), attrs: { type: 'button' }, on: { click: () => { clear(preview); preview.hidden = true; } } })));
  });

  const exportEntries = () => {
    const url = URL.createObjectURL(new Blob([serializeDictionary(entries)], { type: 'text/plain' }));
    const a = h('a', { attrs: { href: url, download: 'pronunciations.txt' } });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  renderList();
  // One toggle per pack, in the order of PACKS. Name and one-line description come from the strings file.
  // Chrome allows only letters, digits and underscores in message names, so hyphens become underscores.
  const packToggle = (id) => toggle({ id: `pack-${id}`, label: t(`packName_${id.replaceAll('-', '_')}`), description: t(`packDesc_${id.replaceAll('-', '_')}`), checked: prefs.packs[id], onChange: (v) => setPrefs({ packs: { ...prefs.packs, [id]: v } }) });

  return [
    group(h('h3', { text: t('dictPacks') }), hint('dictPacksDesc'), PACK_IDS.map(packToggle)),
    group(
      h('h3', { text: t('dictMine') }), hint('dictMineDesc'),
      h('div', { class: 'row' },
        h('div', { class: 'field' }, h('label', { class: 'field-label', text: t('fixWritten'), attrs: { for: 'new-from' } }), from),
        h('div', { class: 'field' }, h('label', { class: 'field-label', text: t('fixSayAs'), attrs: { for: 'new-to' } }), to),
        h('button', { class: 'btn btn-primary', text: t('actionAdd'), attrs: { type: 'button' }, on: { click: add } })),
      list, status, preview,
      h('details', { class: 'disclosure' },
        h('summary', { text: t('dictImportExport') }),
        h('div', { class: 'disclosure-body' },
          h('div', { class: 'row' },
            h('button', { class: 'btn', text: t('dictImport'), attrs: { type: 'button' }, on: { click: () => file.click() } }), file,
            h('button', { class: 'btn', text: t('dictExport'), attrs: { type: 'button' }, on: { click: exportEntries } })),
          hint('dictFormat')))),
  ];
}

async function shortcutsSection() {
  let commands = [];
  try { commands = await chrome.commands.getAll(); } catch { /* unavailable */ }
  const rows = commands.filter((c) => c.name !== '_execute_action').map((c) => [h('dt', {}, h('kbd', { text: c.shortcut || t('welcomeKeyUnset') })), h('dd', { text: c.description })]);
  return [
    group(h('h3', { text: t('settingsShortcutsExt') }), h('dl', { class: 'keys' }, rows.flat()),
      h('button', { class: 'btn', text: t('settingsShortcutsChange'), attrs: { type: 'button' }, on: { click: () => openUrl(URLS.SHORTCUTS) } }), hint('settingsShortcutsDesc')),
    group(h('h3', { text: t('settingsShortcutsPanel') }), h('dl', { class: 'keys' }, [
      ['Space', 'keyPlayPause'], ['←  →', 'keyPrevNext'], ['R', 'keyRepeat'], ['H  /  Shift+H', 'keyHeadings'], ['?', 'keyHelp'], ['Esc', 'keyClose'],
    ].flatMap(([k, d]) => [h('dt', {}, h('kbd', { text: k })), h('dd', { text: t(d) })]))),
  ];
}

function privacySection() {
  const status = h('p', { class: 'field-hint', attrs: { role: 'status' } });
  const confirmRow = h('div', { class: 'row', attrs: { hidden: true } },
    h('p', { text: t('privacyClearConfirm') }),
    h('button', { class: 'btn btn-primary', text: t('privacyClearYes'), attrs: { type: 'button' }, on: { click: async () => {
      await clearAllData();
      confirmRow.hidden = true;
      status.textContent = t('privacyCleared');
      prefs = await loadPrefs();
    } } }),
    h('button', { class: 'btn', text: t('actionCancel'), attrs: { type: 'button' }, on: { click: () => { confirmRow.hidden = true; } } }));
  return [
    h('div', { class: 'statements' }, ['privacy1', 'privacy2', 'privacy3'].map((k) => h('p', { text: t(k) }))),
    group(h('h3', { text: t('privacyCan') }), hint('privacyCanDesc'), h('h3', { text: t('privacyStores') }), hint('privacyStoresDesc'), h('h3', { text: t('privacyNever') }), hint('privacyNeverDesc')),
    group(h('h3', { text: t('privacyClearTitle') }), hint('privacyClearDesc'),
      h('div', { class: 'row' }, h('button', { class: 'btn', text: t('privacyClear'), attrs: { type: 'button' }, on: { click: () => { confirmRow.hidden = false; } } })),
      confirmRow, status),
  ];
}

async function aboutSection() {
  const manifest = chrome.runtime.getManifest();
  const notices = h('pre', { class: 'notices', attrs: { tabindex: 0, 'aria-label': t('aboutLicences') } });
  readPackagedText(FILES.NOTICES).then((txt) => { notices.textContent = txt; }).catch(() => { notices.textContent = t('aboutNoticesMissing'); });
  const link = (key, url) => h('li', {}, h('a', { text: t(key), attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } }));
  const diag = h('textarea', { class: 'report', attrs: { readonly: true, rows: 9, hidden: true, 'aria-label': t('diagTitle') } });
  return [
    group(h('h3', { text: `${appName()} ${t('aboutVersion', manifest.version)}` }), hint('aboutTagline'),
      h('ul', { class: 'link-list' }, [link('aboutSource', URLS.SOURCE), link('aboutReport', URLS.ISSUES), link('aboutSecurity', URLS.SECURITY), link('aboutAccessibility', URLS.ACCESSIBILITY)])),
    group(h('h3', { text: t('diagTitle') }), hint('diagIntro'),
      h('div', { class: 'row' }, h('button', { class: 'btn', text: t('aboutShowReport'), attrs: { type: 'button' }, on: { click: async () => { diag.value = await buildDiagnosticReport(prefs, await loadErrorCodes()); diag.hidden = false; } } }),
        h('button', { class: 'btn', text: t('diagCopy'), attrs: { type: 'button' }, on: { click: async () => { diag.value = await buildDiagnosticReport(prefs, await loadErrorCodes()); diag.hidden = false; try { await navigator.clipboard.writeText(diag.value); flashSaved(); } catch { diag.select(); } } } })),
      diag),
    group(h('h3', { text: t('aboutLicences') }), notices),
  ];
}

async function helpSection() {
  return [...(await shortcutsSection()), ...(await aboutSection())];
}

const BUILDERS = { reading: readingSection, voice: voiceSection, privacy: privacySection, help: helpSection };

async function show(id) {
  syncers = [];
  const host = document.getElementById('section');
  clear(host);
  const nodes = await BUILDERS[id]();
  host.append(h('section', { class: 'section', attrs: { 'aria-labelledby': 'section-title' } }, h('h2', { text: t(`nav_${id}`), attrs: { id: 'section-title' } }), nodes));
  for (const b of document.querySelectorAll('.nav-link')) {
    if (b.dataset.id === id) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  history.replaceState(null, '', `#${id}`);
}

async function init() {
  localizeDom();
  fillIcons();
  prefs = await loadPrefs();
  const list = document.getElementById('nav-list');
  for (const id of SECTIONS) {
    list.append(h('li', {}, h('button', { class: 'nav-link', text: t(`nav_${id}`), data: { id }, attrs: { type: 'button' }, on: { click: () => show(id) } })));
  }
  onPrefsChanged((p) => { prefs = p; syncers.forEach((fn) => fn(p)); });
  const wanted = location.hash.slice(1);
  await show(SECTIONS.includes(wanted) ? wanted : 'reading');
}

init();
