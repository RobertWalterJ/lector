// SPDX-License-Identifier: GPL-3.0-or-later
// Side Panel reader: loads a document from the service worker, shows it, plays it, and keeps
// the highlight, controls and preferences in step (spec 4, "Side Panel" and "Playback controller").
import { ACTIONS, READ_MODES, PACING, SPEED, STORAGE_KEYS, ENGINES } from '../constants.js';
import { validateMessage, validateExtractResponse, isServiceWorkerSender } from '../shared/validate-message.js';
import { h, icon, clear, fillIcons } from '../shared/dom.js';
import { t, localizeDom } from '../shared/i18n.js';
import { loadPrefs, updatePrefs, onPrefsChanged, loadUserEntries, saveUserEntries, recordErrorCode, loadErrorCodes } from '../shared/storage.js';
import { buildCompiled } from '../pronunciation/rules.js';
import { SystemVoiceEngine } from '../engines/system-voice-engine.js';
import { PiperVoice } from '../engines/piper-voice.js';
import { PlaybackController, STATES } from '../playback/controller.js';
import { buildDocument, findAnchorSentence, sentenceAt, charsRemaining, formatTimeLeft } from '../playback/document-model.js';
import { ReadingSurface } from '../reader/reading-surface.js';
import { Banners, Toasts, initLive, announce, openMenu, closeSheet } from './ui/components.js';
import { openOptionsSheet, openFixPronunciationSheet, openDiagnosticSheet, openHelpSheet } from './ui/sheets.js';
import { buildDiagnosticReport } from '../shared/diagnostics.js';

const $ = (id) => document.getElementById(id);

const surface = new ReadingSurface($('reading'));
const systemEngine = new SystemVoiceEngine();
const natural = new PiperVoice();
const controller = new PlaybackController(systemEngine);
/** Which engine the reader is set up to speak with. The Natural voice starts on first play, never on panel open. */
let activeEngineId = ENGINES.SYSTEM;
let slowNoticeShown = false;
const banners = new Banners($('banners'));
const toasts = new Toasts($('toasts'));
initLive($('live'));

let prefs;
let userEntries = [];
let doc = null;
let tabId = null;
let lastRequestId = -1;
let optionsSync = null;
let selectionOnly = false;
let currentVoice = null;

const swUrl = chrome.runtime.getURL('background.js');

// ---- Messaging with the service worker -----------------------------------------------------------
function sendToWorker(message) {
  return chrome.runtime.sendMessage(message);
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!isServiceWorkerSender(sender, chrome.runtime.id, swUrl)) return false;
  const checked = validateMessage(message);
  if (!checked.ok) return false;
  const msg = checked.value;
  if (msg.type === ACTIONS.READ_REQUEST) handleRequest(msg);
  else if (msg.type === ACTIONS.COMMAND) runCommand(msg.name);
  return false;
});

function handleRequest(req) {
  if (req.id === lastRequestId) return;
  lastRequestId = req.id;
  startReading(req.mode, req.tabId, req.selectionText);
}

function runCommand(name) {
  switch (name) {
    case 'play-pause': return togglePlay();
    case 'next-sentence': return controller.next();
    case 'prev-sentence': return controller.previous();
    case 'repeat-sentence': return controller.repeat();
    case 'slower': return setPrefs({ speed: Math.max(SPEED.MIN, prefs.speed - SPEED.STEP * 2) });
    case 'faster': return setPrefs({ speed: Math.min(SPEED.MAX, prefs.speed + SPEED.STEP * 2) });
  }
}

// ---- Loading and starting a document ---------------------------------------------------------------
const ERROR_TEXT = {
  'unreadable-page': 'errUnreadable',
  'no-text': 'errNoText',
  'no-selection': 'errNoSelection',
  'inject-failed': 'errInject',
  'tab-gone': 'errTabGone',
};

function showEmpty() {
  $('empty').hidden = false;
  $('reader').hidden = true;
  setHeader('', '');
}

function showLoading(mode) {
  banners.clearAll();
  closeSheet();
  $('empty').hidden = true;
  $('reader').hidden = false;
  surface.clear();
  const placeholders = h('div', { class: 'placeholders', attrs: { 'aria-hidden': 'true' } }, [0, 1, 2].map(() => h('div', { class: 'placeholder-line' })));
  $('reading').querySelector('.reading-content').append(placeholders);
  setPlayState(STATES.PREPARING);
  $('read-whole').hidden = true;
  $('fixbar').hidden = true;
  $('away').hidden = true;
}

async function startReading(mode, requestedTab, selectionText) {
  tabId = requestedTab ?? tabId;
  if (tabId === null) return showEmpty();
  controller.stop();
  showLoading(mode);

  let tabInfo = null;
  try { tabInfo = await chrome.tabs.get(tabId); } catch { /* no title available */ }
  setHeader(tabInfo?.title ?? '', hostOf(tabInfo?.url));

  let res;
  try {
    const msg = { type: ACTIONS.EXTRACT, tabId, mode };
    if (selectionText) msg.selectionText = selectionText;
    res = validateExtractResponse(await sendToWorker(msg));
  } catch {
    res = { ok: false };
  }
  const value = res.ok ? res.value : { ok: false, code: 'unreadable-page' };
  if (!value.ok) {
    surface.clear();
    showEmpty();
    setPlayState(STATES.IDLE);
    banners.show({ id: 'extract', priority: 90, kind: 'error', message: t(ERROR_TEXT[value.code] ?? 'errUnreadable'), actions: [{ label: t('actionTryAgain'), onClick: () => startReading(mode, tabId) }] });
    recordErrorCode(`extract-${value.code}`);
    return;
  }

  doc = buildDocument(value.blocks, { title: value.title || tabInfo?.title || '', source: value.source || hostOf(tabInfo?.url) });
  selectionOnly = value.selectionOnly;
  setHeader(selectionOnly ? t('headerSelection') : doc.title, doc.source);
  await surface.render(doc);
  surface.applyPrefs(prefs);

  let start = 0;
  if (mode === READ_MODES.HERE) {
    const found = value.anchor ? findAnchorSentence(doc, value.anchor) : -1;
    if (found >= 0) start = found;
    else banners.show({ id: 'anchor', priority: 20, kind: 'info', message: t(value.anchor ? 'noteAnchorMissing' : 'noteNoSelectionHere'), dismissible: true, actions: [] });
  }
  if (value.truncatedAt) banners.show({ id: 'trunc', priority: 60, kind: 'info', message: t('noteTooLong', value.truncatedAt), dismissible: true });
  else if (!selectionOnly && mode !== READ_MODES.HERE && value.blocks.length < 6) banners.show({ id: 'found', priority: 5, kind: 'info', message: t('noteFound', value.blocks.length), dismissible: true });

  $('read-whole').hidden = !selectionOnly;
  controller.setDocument(doc, start);
  updateProgress();
  if (prefs.autoStart) {
    await prepareEngine();
    controller.play({ fromGesture: false });
  } else setPlayState(STATES.READY);
}

function hostOf(url) {
  try { return url ? new URL(url).hostname : ''; } catch { return ''; }
}

function setHeader(title, source) {
  $('doc-title').textContent = title || t('appName');
  $('doc-source').textContent = source;
  $('doc-title').title = title;
}

// ---- Preferences ------------------------------------------------------------------------------------
function applyPrefs(next) {
  const prev = prefs;
  prefs = next;
  surface.applyPrefs(prefs);
  controller.setParagraphPause(prefs.paragraphPauseMs);
  controller.setSpeed(prefs.speed);
  if (currentVoice?.uri !== prefs.voiceURI && prefs.voiceURI) chooseVoice(prefs.voiceURI);
  rebuildRules();
  $('speed-chip').textContent = `${prefs.speed.toFixed(2).replace(/0$/, '')}×`;
  optionsSync?.(prefs);
  updateTimeLeft();
  if (prev && prev.piperVoice !== prefs.piperVoice && activeEngineId === ENGINES.PIPER) activeEngineId = ''; // a different voice is a different download: switch again
  natural.setVoice(prefs.piperVoice);
  if (prev && (prev.engine !== prefs.engine || prev.piperVoice !== prefs.piperVoice)) prepareEngine();
}

function setPrefs(patch) {
  applyPrefs({ ...prefs, ...patch }); // instant on screen; storage follows
  updatePrefs(patch).catch(() => recordErrorCode('prefs-save-failed'));
}

function rebuildRules() {
  controller.setRules(buildCompiled(prefs, userEntries));
}

async function chooseVoice(preferredURI) {
  currentVoice = await systemEngine.pickVoice(preferredURI);
  if (!currentVoice) {
    banners.show({ id: 'novoice', priority: 80, kind: 'error', message: t('errNoVoices') });
    recordErrorCode('no-local-voices');
    return;
  }
  banners.clear('novoice');
  if (activeEngineId === ENGINES.SYSTEM) controller.setVoice(currentVoice.uri);
}

// ---- Choosing the speaking engine ------------------------------------------------------------------------
// The Natural voice is used only when it is downloaded, verified and has started. Anything else
// falls back to the Basic voice, with a plain-words note, and reading is never left stuck.
let preparing = null;
function prepareEngine() {
  preparing ??= doPrepareEngine().finally(() => { preparing = null; });
  return preparing;
}

async function doPrepareEngine() {
  const wantNatural = prefs.engine === ENGINES.PIPER;
  if (wantNatural && natural.state === 'unknown') await natural.refresh();

  if (wantNatural && natural.state === 'ready') {
    banners.clear('natural-missing');
    if (activeEngineId !== ENGINES.PIPER) {
      if (controller.state === STATES.IDLE) setPlayState(STATES.PREPARING);
      try {
        const engine = await natural.getEngine();
        controller.switchEngineAtBoundary(engine, { player: natural.player, voice: prefs.piperVoice });
        activeEngineId = ENGINES.PIPER;
      } catch (e) {
        recordErrorCode(`natural-${e?.message ?? 'load-failed'}`);
        banners.show({ id: 'natural-load', priority: 70, kind: 'info', message: t('natBannerLoadFailed'), dismissible: true });
        useBasicEngine();
      }
      if (controller.state === STATES.IDLE) setPlayState(STATES.IDLE);
    } else {
      controller.setVoice(prefs.piperVoice);
    }
    return;
  }

  if (wantNatural && natural.state === 'missing') {
    banners.show({ id: 'natural-missing', priority: 40, kind: 'info', message: t('natBannerMissing'), dismissible: true,
      actions: [{ label: t('naturalDownload', natural.sizeMb), onClick: () => natural.download() }] });
  }
  useBasicEngine();
}

function useBasicEngine() {
  if (activeEngineId === ENGINES.SYSTEM) return;
  activeEngineId = ENGINES.SYSTEM;
  controller.switchEngineAtBoundary(systemEngine, { voice: currentVoice?.uri ?? '' });
}

natural.on(() => {
  if (natural.state === 'ready' && prefs?.engine === ENGINES.PIPER) prepareEngine();
});

// ---- Highlight, progress, time left -------------------------------------------------------------------
controller.on('position', ({ index, sentence, total }) => {
  surface.setSentence(sentence);
  updateProgress(index, total);
  updateTimeLeft();
  // If the Natural voice cannot keep up on this computer, say so once, with a way out.
  const rtf = natural.engineIfLoaded?.averageRtf;
  if (activeEngineId === ENGINES.PIPER && rtf && rtf > 1.15 && !slowNoticeShown) {
    slowNoticeShown = true;
    banners.show({ id: 'natural-slow', priority: 30, kind: 'info', message: t('natBannerSlow'), dismissible: true,
      actions: [{ label: t('actionUseBasic'), onClick: () => { setPrefs({ engine: ENGINES.SYSTEM }); banners.clear('natural-slow'); } }] });
  }
});
controller.on('word', (w) => surface.setWord(w, prefs.wordHighlight));
surface.onAwayChange((away) => { $('away').hidden = !away; });

function updateProgress(index = controller.index, total = doc?.sentences.length ?? 0) {
  const bar = $('progress');
  const pct = total > 1 ? (index / (total - 1)) * 100 : 0;
  $('progress-fill').style.width = `${pct}%`;
  bar.setAttribute('aria-valuemax', String(Math.max(0, total - 1)));
  bar.setAttribute('aria-valuenow', String(index));
  bar.setAttribute('aria-valuetext', t('progressText', index + 1, total));
}

function updateTimeLeft() {
  const el = $('doc-time');
  if (!doc || !doc.sentences.length) { el.textContent = ''; return; }
  const mins = formatTimeLeft(charsRemaining(doc, controller.index), prefs.speed, PACING.CHARS_PER_SECOND_AT_1X);
  el.textContent = mins < 1 ? t('timeLeftUnder') : t('timeLeft', mins);
}

// ---- Transport ------------------------------------------------------------------------------------------
/** Play or pause. Starting the Natural voice may take a moment the first time, so wait for it. */
async function togglePlay() {
  if (controller.state === STATES.PLAYING || controller.state === STATES.PREPARING) return controller.pause();
  await prepareEngine();
  controller.play();
}

const PLAY_LABEL = { [STATES.IDLE]: 'labelPlay', [STATES.PREPARING]: 'labelPreparing', [STATES.PLAYING]: 'labelPause', [STATES.PAUSED]: 'labelResume', [STATES.READY]: 'labelReady' };

function setPlayState(state) {
  const btn = $('play');
  const label = t(PLAY_LABEL[state]);
  btn.dataset.state = state;
  btn.setAttribute('aria-label', label);
  btn.dataset.tip = label;
  clear(btn);
  btn.append(icon(state === STATES.PLAYING ? 'pause' : 'play', 24));
  chrome.action.setBadgeText({ text: state === STATES.PLAYING ? '▶' : '' }).catch(() => {});
}

controller.on('state', (state) => {
  setPlayState(state);
  if (state === STATES.PLAYING) announce(t('statusPlaying'));
  else if (state === STATES.PAUSED) announce(t('statusPaused'));
  else if (state === STATES.READY) announce(t('labelReady'));
});
controller.on('needs-gesture', () => { /* the play button already says "Press play to start" */ });
controller.on('error', ({ code, engineId, index }) => {
  if (engineId === ENGINES.PIPER) {
    // Keep reading with the Basic voice from the same sentence, and say so (spec 5.3).
    recordErrorCode(`natural-${code}`);
    activeEngineId = ENGINES.SYSTEM;
    controller.setEngine(systemEngine, { voice: currentVoice?.uri ?? '' });
    banners.show({ id: 'natural-fallback', priority: 75, kind: 'info', message: t('natBannerFallback'), dismissible: true });
    controller.jumpTo(index);
    controller.play();
    return;
  }
  recordErrorCode(`speech-${code}`);
  banners.show({ id: 'speech', priority: 85, kind: 'error', message: t('errSpeech'), actions: [{ label: t('actionTryAgain'), onClick: () => { banners.clear('speech'); controller.play(); } }] });
});
controller.on('finished', () => {
  chrome.action.setBadgeText({ text: '' }).catch(() => {});
  if (selectionOnly && tabId !== null) toasts.show(t('toastFinishedSelection'), { label: t('actionReadWholePage'), onClick: () => startReading(READ_MODES.PAGE, tabId) });
  else toasts.show(t('toastFinished'));
});

$('play').addEventListener('click', () => togglePlay());
$('prev').addEventListener('click', () => controller.previous());
$('next').addEventListener('click', () => controller.next());
$('away').addEventListener('click', () => surface.returnToCurrent());
$('read-whole').addEventListener('click', () => tabId !== null && startReading(READ_MODES.PAGE, tabId));
$('empty-page').addEventListener('click', () => requestFromEmpty(READ_MODES.PAGE));
$('empty-selection').addEventListener('click', () => requestFromEmpty(READ_MODES.SELECTION));

async function requestFromEmpty(mode) {
  if (tabId === null) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id ?? null;
  }
  if (tabId === null) return;
  await startReading(mode, tabId);
}

// Progress line: tap to jump to the nearest sentence start; arrow and page keys when focused.
$('progress').addEventListener('click', (e) => {
  if (!doc) return;
  const box = e.currentTarget.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
  controller.jumpTo(Math.round(f * (doc.sentences.length - 1)));
});
$('progress').addEventListener('keydown', (e) => {
  if (!doc) return;
  const keys = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
  if (e.key in keys) { e.preventDefault(); e.stopPropagation(); controller.jumpTo(controller.index + keys[e.key]); }
  else if (e.key === 'PageDown' || e.key === 'PageUp') {
    e.preventDefault();
    e.stopPropagation();
    const bi = doc.sentences[controller.index].blockIndex;
    const target = e.key === 'PageDown' ? bi + 1 : Math.max(0, doc.sentences[controller.index].indexInBlock > 0 ? bi : bi - 1);
    const first = doc.firstSentenceOfBlock[Math.min(target, doc.blocks.length - 1)];
    controller.jumpTo(first);
  }
});

// Click a sentence to start reading there (ignored when the click ends a text selection).
$('reading').addEventListener('click', (e) => {
  if (!doc || !getSelection().isCollapsed) return;
  const hit = surface.hitTest(e.clientX, e.clientY);
  if (!hit) return;
  const i = sentenceAt(doc, hit.blockIndex, hit.offset);
  if (i < 0) return;
  controller.jumpTo(i);
  if (controller.state !== STATES.PLAYING && controller.state !== STATES.PREPARING) controller.play();
});

// ---- Sheets and menu ---------------------------------------------------------------------------------------
const sheetHost = $('sheets');
// One options sheet with three tabs. The speed chip opens it on Voice, the menu on Contents.
function openOptions(trigger, tab) {
  openOptionsSheet({
    host: sheetHost, trigger, tab, getPrefs: () => prefs, setPrefs, doc, currentSentence: controller.index,
    voices: () => systemEngine.voices(), natural, previewSample: (engineId, voice) => previewSample(engineId, voice),
    onPick: (i) => { controller.jumpTo(i); if (controller.state === STATES.IDLE || controller.state === STATES.READY) controller.play(); },
    registerSync: (fn) => { optionsSync = fn; },
  });
}
$('btn-options').addEventListener('click', (e) => openOptions(e.currentTarget, 'look'));
$('speed-chip').addEventListener('click', (e) => openOptions(e.currentTarget, 'voice'));

function openHelp(trigger) {
  openHelpSheet({
    host: sheetHost, trigger,
    onDiagnostic: async () => openDiagnosticSheet({ host: sheetHost, trigger, report: await buildDiagnosticReport(prefs, await loadErrorCodes()) }),
  });
}

// Four items, in the order people reach for them.
$('btn-more').addEventListener('click', (e) => {
  const trigger = e.currentTarget;
  openMenu({
    anchor: trigger, host: $('menus'),
    items: [
      { label: t('menuContents'), disabled: !doc, onSelect: () => openOptions(trigger, 'contents') },
      { label: t('menuFixPronunciation'), onSelect: () => openFix(trigger, surface.selectionInfo()?.text ?? '') },
      'separator',
      { label: t('menuSettings'), onSelect: () => chrome.runtime.openOptionsPage() },
      { label: t('menuHelp'), onSelect: () => openHelp(trigger) },
    ],
  });
});

function stopPreviews() {
  systemEngine.cancel();
  natural.stopSample();
}

/** Speaks a short text with a chosen engine and voice, pausing the reading first. */
function previewSample(engineId, voice) {
  speakText(t('voiceSampleText'), engineId, voice);
}

function speakText(text, engineId = activeEngineId, voice) {
  if (controller.state === STATES.PLAYING || controller.state === STATES.PREPARING) controller.pause();
  stopPreviews();
  if (engineId === ENGINES.PIPER && natural.state === 'ready') {
    natural.sample(text, { speed: prefs.speed }).catch(() => {});
  } else {
    systemEngine.speak(text, { voiceURI: voice || currentVoice?.uri || '', rate: prefs.speed }).catch(() => {});
  }
}

// ---- Fix a pronunciation, in context ------------------------------------------------------------------------------
document.addEventListener('selectionchange', () => {
  const sel = surface.selectionInfo();
  $('fixbar').hidden = !sel;
});
$('fix-btn').addEventListener('pointerdown', (e) => e.preventDefault()); // keep the selection
$('fix-btn').addEventListener('click', (e) => openFix(e.currentTarget, surface.selectionInfo()?.text ?? ''));

function openFix(trigger, written) {
  openFixPronunciationSheet({
    host: sheetHost, trigger, written,
    onHear: (spoken) => speakText(spoken),
    onSave: async ({ from, to }) => {
      const next = [...userEntries.filter((e) => e.from.toLowerCase() !== from.toLowerCase()), { from, to }];
      const res = await saveUserEntries(next);
      if (!res.ok) return false;
      userEntries = next;
      rebuildRules();
      toasts.show(t('toastPronunciationSaved'));
      const s = doc?.sentences[controller.index];
      if (s && s.text.toLowerCase().includes(from.toLowerCase())) {
        controller.repeat();
        if (controller.state !== STATES.PLAYING && controller.state !== STATES.PREPARING) controller.play();
      }
      return true;
    },
  });
}

// ---- Keyboard (spec 5.5). Ignored while typing, and Space leaves buttons alone. ------------------------------------
function isEditable(el) {
  return el?.matches?.('input,textarea,select,[contenteditable="true"],[contenteditable=""]') ?? false;
}
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
  const el = e.target;
  if (isEditable(el)) return;
  if (document.querySelector('.sheet')) return; // sheets handle their own keys
  const onControl = el?.matches?.('button,a,summary,[role="button"],[role="menuitem"],[role="slider"]');
  switch (e.key) {
    case ' ':
      if (onControl) return;
      e.preventDefault();
      return togglePlay();
    case 'ArrowLeft':
      if (onControl && el.matches('[role="slider"]')) return;
      e.preventDefault();
      return controller.previous();
    case 'ArrowRight':
      if (onControl && el.matches('[role="slider"]')) return;
      e.preventDefault();
      return controller.next();
    case 'r': case 'R':
      return controller.repeat();
    case 'h': case 'H':
      return e.shiftKey ? controller.previousHeading() : controller.nextHeading();
    case '?':
      return openHelp(el);
  }
});

// ---- Start-up ----------------------------------------------------------------------------------------------------------
async function init() {
  localizeDom();
  fillIcons();
  prefs = await loadPrefs();
  userEntries = await loadUserEntries();
  surface.applyPrefs(prefs);
  rebuildRules();
  applyPrefs(prefs);
  setPlayState(STATES.IDLE);
  await fillShortcutTip();
  chooseVoice(prefs.voiceURI);
  natural.refresh(); // checks what is stored; never starts the voice

  onPrefsChanged((p) => applyPrefs(p));
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith(STORAGE_KEYS.DICT_PREFIX) || k === STORAGE_KEYS.DICT_META)) {
      userEntries = await loadUserEntries();
      rebuildRules();
    }
  });
  showEmpty();

  try {
    const res = await sendToWorker({ type: ACTIONS.PANEL_READY });
    if (res?.pending) {
      const checked = validateMessage(res.pending);
      if (checked.ok && checked.value.type === ACTIONS.READ_REQUEST) handleRequest(checked.value);
    }
  } catch { /* the worker will message us when it has a request */ }
  window.addEventListener('pagehide', () => { controller.stop(); natural.unload(); chrome.action.setBadgeText({ text: '' }).catch(() => {}); });
}

async function fillShortcutTip() {
  try {
    const cmds = await chrome.commands.getAll();
    const key = cmds.find((c) => c.name === 'read-page')?.shortcut;
    $('tip').textContent = key ? t('emptyTip', key) : t('emptyTipNoKey');
  } catch {
    $('tip').textContent = t('emptyTipNoKey');
  }
}

init();
