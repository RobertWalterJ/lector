// SPDX-License-Identifier: GPL-3.0-or-later
// Welcome: three steps, one decision each (hear it, choose a look, start anywhere).
// Every step can be skipped; the whole path takes under a minute (UX/UI spec 3.8).
import { h, icon, clear, fillIcons } from '../shared/dom.js';
import { t, localizeDom } from '../shared/i18n.js';
import { loadPrefs, updatePrefs, onPrefsChanged, loadUserEntries } from '../shared/storage.js';
import { buildCompiled } from '../pronunciation/rules.js';
import { SystemVoiceEngine } from '../engines/system-voice-engine.js';
import { PlaybackController, STATES } from '../playback/controller.js';
import { buildDocument } from '../playback/document-model.js';
import { ReadingSurface } from '../reader/reading-surface.js';
import { initLive, announce } from '../sidepanel/ui/components.js';
import { buildLookControls } from '../sidepanel/ui/look-controls.js';
import { PiperVoice } from '../engines/piper-voice.js';

const $ = (id) => document.getElementById(id);
const STEPS = 3;
initLive($('live'));

const surface = new ReadingSurface($('sample'));
const engine = new SystemVoiceEngine();
const controller = new PlaybackController(engine);
const natural = new PiperVoice();
let prefs;
let step = 1;
let looks = null;

function setPlay(state) {
  const btn = $('sample-play');
  const label = t(state === STATES.PLAYING ? 'labelPause' : state === STATES.PAUSED ? 'labelResume' : 'labelPlay');
  btn.dataset.state = state;
  btn.setAttribute('aria-label', label);
  clear(btn);
  btn.append(icon(state === STATES.PLAYING ? 'pause' : 'play', 32));
}

async function setPrefs(patch) {
  prefs = { ...prefs, ...patch };
  apply();
  prefs = await updatePrefs(patch);
}

function apply() {
  surface.applyPrefs(prefs);
  controller.setSpeed(prefs.speed);
  looks?.sync(prefs);
}

function show(n) {
  step = Math.min(STEPS, Math.max(1, n));
  if (step !== 1) controller.stop();
  for (let i = 1; i <= STEPS; i++) $(`step-${i}`).hidden = i !== step;
  [...$('dots').children].forEach((li, i) => {
    li.toggleAttribute('aria-current', false);
    li.classList.toggle('done', i + 1 < step);
    if (i + 1 === step) li.setAttribute('aria-current', 'step');
  });
  $('step-count').textContent = t('welcomeStepOf', step, STEPS);
  $('back').hidden = step === 1;
  $('skip').hidden = step === STEPS;
  $('next').textContent = step === STEPS ? t('welcomeDone') : t('welcomeNext');
  const heading = document.querySelector(`#step-${step} h1`);
  heading.setAttribute('tabindex', '-1');
  heading.focus();
  announce(t('welcomeStepOf', step, STEPS));
}

async function finish() {
  controller.stop();
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id !== undefined) return chrome.tabs.remove(tab.id);
  } catch { /* fall through */ }
  window.close();
}

async function buildKeycaps() {
  const host = $('keycaps');
  let commands = [];
  try { commands = await chrome.commands.getAll(); } catch { /* shortcuts unavailable */ }
  for (const [name, key] of [['read-page', 'welcomeKeyPage'], ['read-selection', 'welcomeKeySelection'], ['play-pause', 'welcomeKeyPlay']]) {
    const shortcut = commands.find((c) => c.name === name)?.shortcut;
    host.append(h('dt', {}, h('kbd', { text: shortcut || t('welcomeKeyUnset') })), h('dd', { text: t(key) }));
  }
}

// Step 3 offers the Natural voice, with its size, and a quiet "Download now" button. Skippable.
function buildNaturalOffer() {
  const note = $('natural-note');
  const render = () => {
    note.replaceChildren();
    if (natural.state === 'ready') return note.append(t('welcomeNaturalReady'));
    if (natural.state === 'downloading') {
      return note.append(
        t('naturalDownloading', Math.round(natural.progress * 100)), ' ',
        h('button', { class: 'btn btn-link', text: t('actionCancel'), attrs: { type: 'button' }, on: { click: () => natural.cancel() } }));
    }
    note.append(
      t('welcomeNaturalNote', natural.sizeMb), ' ',
      h('button', { class: 'btn btn-small', text: t('naturalDownload', natural.sizeMb), attrs: { type: 'button' }, on: { click: () => natural.download() } }));
    if (natural.state === 'error') note.append(h('span', { class: 'field-error', text: ' ' + t('naturalErr_offline') }));
  };
  natural.on(render);
  natural.setVoice(prefs.piperVoice);
  natural.refresh().then(render);
}

async function init() {
  localizeDom();
  fillIcons();
  prefs = await loadPrefs();
  controller.setRules(buildCompiled(prefs, await loadUserEntries()));
  const doc = buildDocument([{ id: 0, type: 'paragraph', text: t('welcomeSampleText') }]);
  await surface.render(doc);
  controller.setDocument(doc);
  const voice = await engine.pickVoice(prefs.voiceURI);
  if (voice) controller.setVoice(voice.uri);

  controller.on('position', ({ sentence }) => surface.setSentence(sentence));
  controller.on('word', (w) => surface.setWord(w, prefs.wordHighlight));
  controller.on('state', (s) => { setPlay(s); if (s === STATES.PLAYING) announce(t('statusPlaying')); });
  controller.on('finished', () => setPlay(STATES.IDLE));
  $('sample-play').addEventListener('click', () => controller.togglePlayPause());
  setPlay(STATES.IDLE);

  looks = buildLookControls({ getPrefs: () => prefs, setPrefs });
  $('look-host').append(looks.element);
  await buildKeycaps();
  buildNaturalOffer();

  $('next').addEventListener('click', () => (step === STEPS ? finish() : show(step + 1)));
  $('back').addEventListener('click', () => show(step - 1));
  $('skip').addEventListener('click', () => show(STEPS));
  apply();
  show(1);
  onPrefsChanged((p) => { prefs = p; apply(); });
  window.addEventListener('pagehide', () => { controller.stop(); natural.unload(); });
}

init();
