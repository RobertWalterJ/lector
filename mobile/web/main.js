// SPDX-License-Identifier: GPL-3.0-or-later
// Lector for Android: the phone screens. This file owns the state and wires the platform
// (share-in, back button, keep awake, native voice) to the shared reading engine.
// State flow: prefs (localStorage) and recent items (IndexedDB) are the only stored state. The
// PlaybackController owns the sentence position and playback state; its events drive the reading
// surface (lamp and word), the transport bar and the saved position. The UI never holds a second
// copy of the position.
import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { App } from '@capacitor/app';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { h } from '../../src/shared/dom.js';
import { PACING, SPEED } from '../../src/constants.js';
import { PlaybackController, STATES } from '../../src/playback/controller.js';
import { buildDocument, charsRemaining, formatTimeLeft, sentenceAt } from '../../src/playback/document-model.js';
import { ReadingSurface } from '../../src/reader/reading-surface.js';
import { compileRules } from '../../src/pronunciation/dictionary.js';
import { blocksFromText } from '../../src/extractor/blocks.js';
import general from '../../src/pronunciation/packs/general.json';
import { NativeTtsEngine } from './lib/native-tts-engine.js';
import { ArticleError, fetchArticle, hostOf } from './lib/article.js';
import { interpretShared } from './lib/shared-input.js';
import { openFileBytes, DocumentError, typeLabel } from './lib/documents.js';
import { createHistory } from './lib/history.js';
import { loadPrefs, updatePrefs } from './lib/prefs.js';
import { createHome } from './ui/home.js';
import { createReader } from './ui/reader.js';
import { closeTop, hasSheet } from './ui/sheet.js';
import { openTextView, openVoiceAndLook } from './ui/voice-sheet.js';

const ShareIn = registerPlugin('ShareIn');
const FileIn = registerPlugin('FileIn'); // native only: a file shared from another app
const native = Capacitor.isNativePlatform();
const quiet = (fn) => {
  try {
    const r = fn();
    if (r && typeof r.catch === 'function') r.catch(() => {});
    return r;
  } catch {
    return undefined;
  }
};

// ---- pronunciation packs ----------------------------------------------------------------------
const PACK_LOADERS = {
  planning: () => import('../../src/pronunciation/packs/ontario-planning-legal.json'),
  'housing-finance': () => import('../../src/pronunciation/packs/housing-finance.json'),
  'environment-heritage': () => import('../../src/pronunciation/packs/environment-heritage.json'),
  'transport-transit': () => import('../../src/pronunciation/packs/transport-transit.json'),
  'academic-citations': () => import('../../src/pronunciation/packs/academic-citations.json'),
};
async function loadRules(prefs) {
  const layers = [];
  if (prefs.packs.general !== false) layers.push(general.entries);
  for (const [id, load] of Object.entries(PACK_LOADERS)) {
    if (!prefs.packs[id]) continue;
    try {
      layers.push((await load()).default.entries);
    } catch {
      /* a pack that fails to load is skipped */
    }
  }
  return compileRules(layers);
}

// ---- state ------------------------------------------------------------------------------------
let prefs = loadPrefs();
const history = createHistory();
const engine = new NativeTtsEngine(TextToSpeech);
const controller = new PlaybackController(engine);
controller.setSpeed(prefs.speed);
controller.setParagraphPause(prefs.paragraphPauseMs);
loadRules(prefs).then((r) => controller.setRules(r));

let view = 'home';
let currentId = null;
let currentVoice = '';
let finished = false;
let openToken = 0;
let retryFn = null;

engine.pickVoice(prefs.voiceURI).then((v) => {
  if (v) {
    currentVoice = v.uri;
    controller.setVoice(v.uri);
  }
}).catch(() => {});

// ---- screens ----------------------------------------------------------------------------------
const home = createHome({
  onRead: (text) => {
    home.clearField();
    openShared({ text });
  },
  onFile: (file) => openPickedFile(file),
  onOpen: (id) => openRecent(id),
  onRemove: async (id) => {
    await history.remove(id);
    refreshHome();
  },
  onClear: async () => {
    await history.clear();
    refreshHome();
  },
  onSettings: () => openSettings(),
});

const reader = createReader({
  onBack: () => showHome(),
  onSettings: () => openSettings(),
  onPlay: () => {
    if (finished) finished = false;
    controller.togglePlayPause();
  },
  onPrev: () => controller.previous(),
  onNext: () => controller.next(),
  onSpeed: () => {
    const at = SPEED.PRESETS.reduce((best, v, i) => (Math.abs(v - controller.speed) < Math.abs(SPEED.PRESETS[best] - controller.speed) ? i : best), 0);
    setSpeed(SPEED.PRESETS[(at + 1) % SPEED.PRESETS.length]);
  },
  onReturn: () => surface.returnToCurrent(),
  onRetry: () => retryFn?.(),
});

const surface = new ReadingSurface(reader.reading);
surface.onAwayChange((away) => reader.setAway(away));

const app = document.getElementById('app');
app.append(home.el, reader.el);
const toastEl = h('div', { class: 'toast', attrs: { role: 'status', 'aria-live': 'polite', hidden: true } });
document.body.append(toastEl);

function applyAllPrefs() {
  reader.applyPrefs(prefs);
  surface.applyPrefs(prefs);
}
applyAllPrefs();
reader.setSpeed(controller.speed);

function showView(next) {
  view = next;
  app.dataset.view = next;
  home.el.hidden = next !== 'home';
  reader.el.hidden = next !== 'reader';
}

async function refreshHome() {
  try {
    home.refresh(await history.list());
  } catch {
    home.refresh([]);
  }
}

function showHome() {
  flushPosition();
  controller.stop();
  openToken++;
  retryFn = null;
  reader.setStatus(null);
  showView('home');
  refreshHome();
}

let toastTimer = 0;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 4500);
}

// ---- reading ----------------------------------------------------------------------------------
async function startReading({ id, kind, url = '', title, source, blocks, notes = null, position = 0, autoplay = true, token = ++openToken }) {
  const doc = buildDocument(blocks, { title, source });
  if (!doc.sentences.length) return showError('no-text', null, token);
  const startAt = position >= doc.sentences.length - 1 ? 0 : position;
  try {
    id ??= await history.save({ kind, url, title, source, blocks, notes, sentences: doc.sentences.length });
  } catch {
    id = null; // the page still reads if the recent list cannot be written
  }
  if (token !== openToken) return;
  currentId = id;
  finished = false;
  surface.clear();
  reader.setHeader(source || 'Pasted text', title);
  reader.setStatus(null);
  reader.setNotice(noticeFor(notes));
  controller.setDocument(doc, startAt);
  showView('reader');
  await surface.render(doc);
  if (token !== openToken) return;
  surface.setSentence(doc.sentences[controller.index]);
  if (autoplay) controller.play({ fromGesture: false });
}

async function openRecent(id) {
  const item = await history.get(id).catch(() => null);
  if (!item) return refreshHome();
  startReading({ id, kind: item.kind, url: item.url, title: item.title, source: item.kind === 'text' ? '' : item.source, blocks: item.blocks, notes: item.notes, position: item.position ?? 0 });
  history.save({ kind: item.kind, url: item.url, title: item.title, source: item.source, blocks: item.blocks, notes: item.notes, sentences: item.sentences }).catch(() => {});
}

const ERRORS = {
  'bad-url': ["That doesn't look like a web address Lector can open.", false],
  offline: ["Couldn't reach that page. Check your connection, or copy the text and paste it on the Home screen.", true],
  'not-html': ["That link isn't a web page Lector can read yet.", false],
  'too-big': ['That page is too big for Lector to read.', false],
  'no-text': ["Lector couldn't find any text on that page.", false],
  // documents
  scanned: ["This PDF is pictures of pages, not text. Lector can't read scans yet.", false],
  drm: ["This book is copy-protected, so Lector can't open it. Books you can download as DRM-free EPUB or PDF from Google Play Books will work.", false],
  unsupported: ["Lector can read PDF, EPUB, Word (.docx) and text files.", false],
  'doc-too-big': ['That file is too big for Lector to read. The limit is 60 MB.', false],
  'doc-empty': ["Lector couldn't find any text in that file.", false],
  unreadable: ["Lector couldn't open that file. It may be damaged.", false],
  password: ['This PDF is password-protected, so Lector can\'t open it.', false],
};
const DOC_ERROR_KEY = { 'too-big': 'doc-too-big', 'no-text': 'doc-empty' };
function showError(code, detail, token) {
  if (token !== openToken) return;
  controller.stop();
  surface.clear();
  const [message, retry] = code === 'http' ? [`That page didn't open (error ${detail || 'unknown'}).`, true] : ERRORS[code] ?? ['Something went wrong opening that page.', true];
  reader.setStatus({ kind: 'error', message, retry });
  showView('reader');
}

async function openShared(input) {
  const r = interpretShared(input);
  if (!r) return;
  if (r.kind === 'text') {
    const blocks = blocksFromText(r.text);
    if (!blocks.length) return;
    return startReading({ kind: 'text', title: r.title, source: '', blocks });
  }
  const token = ++openToken;
  const site = hostOf(r.url);
  retryFn = () => openShared(input);
  controller.stop();
  surface.clear();
  reader.setHeader(site, r.title);
  reader.setStatus({ kind: 'loading', site });
  showView('reader');
  try {
    const a = await fetchArticle(r.url, CapacitorHttp);
    if (token !== openToken) return;
    retryFn = null;
    if (a.kind === 'pdf-bytes') return openDocumentBytes({ bytes: a.bytes, name: a.name, mime: 'application/pdf', token });
    await startReading({ kind: 'url', url: r.url, title: a.title || r.title || site, source: a.source || site, blocks: a.blocks, token });
  } catch (e) {
    if (e instanceof ArticleError) showError(e.code, e.detail, token);
    else showError('unknown', null, token);
  }
}

// ---- documents: PDF, EPUB, Word, text -----------------------------------------------------------
function noticeFor(notes) {
  if (!notes) return '';
  const parts = [];
  const s = notes.setAside;
  if (s) {
    const labels = [['references', 'reference', 'references'], ['footnotes', 'footnote', 'footnotes'], ['tables', 'table', 'tables'], ['figures', 'figure', 'figures'], ['captions', 'caption', 'captions'], ['other', 'other item', 'other items']];
    const list = labels.filter(([k]) => s[k] > 0).map(([k, one, many]) => `${s[k]} ${s[k] === 1 ? one : many}`);
    if (list.length) parts.push(`Set aside, not read: ${list.join(', ')}.`);
  }
  const scans = notes.scanPages ?? [];
  if (scans.length) {
    const shown = scans.length > 8 ? `${scans.slice(0, 8).join(', ')} and ${scans.length - 8} more` : scans.join(', ');
    parts.push(`${scans.length === 1 ? 'Page' : 'Pages'} ${shown} ${scans.length === 1 ? 'is a scanned picture' : 'are scanned pictures'} and can't be read yet.`);
  }
  if (notes.truncated) parts.push('This document is very long, so only the first part is here.');
  return parts.join(' ');
}

/** Reads a file's bytes with the document reader, with page progress, then starts reading it. */
async function openDocumentBytes({ bytes, name, mime, token = ++openToken }) {
  retryFn = null;
  controller.stop();
  surface.clear();
  reader.setHeader('Opening', name);
  reader.setStatus({ kind: 'loading', title: /\.pdf$/i.test(name) || /pdf/i.test(mime) ? 'Opening the PDF…' : 'Opening the document…' });
  reader.setNotice('');
  showView('reader');
  let last = 0;
  try {
    const d = await openFileBytes(bytes, {
      name,
      mime,
      onProgress: (page, total) => {
        const now = Date.now();
        if (token !== openToken || (page < total && now - last < 400)) return;
        last = now;
        reader.setLoadingTitle(`Reading page ${page} of ${total}…`);
      },
    });
    if (token !== openToken) return;
    const label = d.pages ? `${typeLabel(d.kind)} · ${d.pages} ${d.pages === 1 ? 'page' : 'pages'}` : typeLabel(d.kind);
    const notes = { setAside: d.setAside, scanPages: d.scanPages, truncated: d.truncated };
    const hasNotes = (d.setAside && Object.values(d.setAside).some((n) => n > 0)) || d.scanPages?.length || d.truncated;
    await startReading({ kind: 'document', title: d.title, source: label, blocks: d.blocks, notes: hasNotes ? notes : null, token });
  } catch (e) {
    if (e instanceof DocumentError) showError(DOC_ERROR_KEY[e.code] ?? e.code, e.detail, token);
    else showError('unreadable', null, token);
  }
}

async function openPickedFile(file) {
  const token = ++openToken;
  if (file.size > 60 * 1024 * 1024) return showError('doc-too-big', null, token);
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return showError('unreadable', null, token);
  }
  return openDocumentBytes({ bytes, name: file.name || 'document', mime: file.type || '', token });
}

// A file shared from another app: the native plugin keeps a copy in the app's cache. It is read
// once, then deleted in a finally block, so nothing lingers on the phone.
let lastFile = { key: '', at: 0 };
async function handleFile(f) {
  if (!f?.path) return;
  const key = `${f.path}|${f.size ?? ''}`;
  if (key === lastFile.key && Date.now() - lastFile.at < 5000) return;
  lastFile = { key, at: Date.now() };
  const token = ++openToken;
  let bytes = null;
  try {
    if (f.size && f.size > 60 * 1024 * 1024) showError('doc-too-big', null, token);
    else bytes = new Uint8Array(await (await fetch(Capacitor.convertFileSrc(f.path))).arrayBuffer());
  } catch {
    showError('unreadable', null, token);
  } finally {
    quiet(() => FileIn.release({ path: f.path }));
  }
  if (bytes) await openDocumentBytes({ bytes, name: f.name || 'document', mime: f.mime || '', token });
}
async function takeFile() {
  if (!native) return;
  try {
    await handleFile(await FileIn.take());
  } catch {
    /* no file was shared */
  }
}

// ---- playback events --------------------------------------------------------------------------
function paintTransport() {
  const s = controller.state;
  reader.setPlayback({ isPlaying: s === STATES.PLAYING || s === STATES.PREPARING, isFinished: finished });
}
function paintPosition({ index, total }) {
  const doc = controller.doc;
  const minutesLeft = doc ? formatTimeLeft(charsRemaining(doc, index), controller.speed, PACING.CHARS_PER_SECOND_AT_1X) : 0;
  reader.setPosition({ index, total, minutesLeft });
}

let lastDetail = null;
let saveTimer = 0;
let lastSaved = 0;
function flushPosition() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!currentId || !lastDetail || !lastDetail.total) return;
  lastSaved = Date.now();
  history.setPosition(currentId, lastDetail.index, lastDetail.total).catch(() => {});
}
function savePositionSoon() {
  if (saveTimer) return;
  const wait = Math.max(0, 2000 - (Date.now() - lastSaved));
  saveTimer = setTimeout(flushPosition, wait);
}

controller.on('position', (d) => {
  lastDetail = d;
  finished = false;
  paintTransport();
  paintPosition(d);
  surface.setSentence(d.sentence);
  if (view === 'reader') savePositionSoon();
});
controller.on('word', (w) => surface.setWord(w, prefs.wordHighlight));
controller.on('state', (s) => {
  paintTransport();
  const on = s === STATES.PLAYING || s === STATES.PREPARING;
  quiet(() => (on ? KeepAwake.keepAwake() : KeepAwake.allowSleep()));
  if (!on) flushPosition();
});
controller.on('finished', () => {
  finished = true;
  paintTransport();
  flushPosition();
  reader.announce('Finished reading.');
});
controller.on('needs-gesture', () => toast('Tap play to start.'));
controller.on('error', ({ code }) => {
  toast(code === 'voice-unavailable' ? 'No voice is available. Install one in Android Settings, then come back.' : "Couldn't read aloud just now. Try again.");
});

// Tap a sentence to jump to it.
reader.reading.addEventListener('click', (e) => {
  const doc = controller.doc;
  if (!doc || window.getSelection?.()?.toString()) return;
  const hit = surface.hitTest(e.clientX, e.clientY);
  if (!hit) return;
  const i = sentenceAt(doc, hit.blockIndex, hit.offset);
  if (i >= 0) controller.jumpTo(i);
});

// ---- settings ---------------------------------------------------------------------------------
function setSpeed(v) {
  controller.setSpeed(v);
  prefs = updatePrefs({ speed: v });
  reader.setSpeed(controller.speed);
  if (lastDetail) paintPosition(lastDetail);
}

function openSettings() {
  openVoiceAndLook({
    prefs,
    speed: controller.speed,
    engine,
    voiceURI: () => currentVoice || prefs.voiceURI,
    onVoice: (uri) => {
      currentVoice = uri;
      prefs = updatePrefs({ voiceURI: uri });
      controller.setVoice(uri);
    },
    onSpeed: (v) => setSpeed(v),
    onPrefs: (patch) => {
      prefs = updatePrefs(patch);
      applyAllPrefs();
      if (controller.doc && view === 'reader') requestAnimationFrame(() => surface.setSentence(controller.doc.sentences[controller.index]));
      return prefs;
    },
    onLicences: () => openTextView('Licences', loadLicences),
  });
}

async function loadLicences() {
  const get = async (name) => {
    const res = await fetch(name);
    if (!res.ok) throw new Error(name);
    return res.text();
  };
  const parts = [];
  for (const [label, file] of [['Lector', 'LICENSE'], ['Third-party notices', 'THIRD_PARTY_NOTICES.txt']]) {
    try {
      parts.push(`${label}\n\n${await get(file)}`);
    } catch {
      /* missing file: skip */
    }
  }
  if (!parts.length) throw new Error('none');
  return parts.join('\n\n\n');
}

// ---- platform wiring --------------------------------------------------------------------------
let lastShare = { key: '', at: 0 };
function handleShared(payload) {
  const key = `${payload?.subject ?? ''}\n${payload?.text ?? ''}`;
  if (!payload?.text) return;
  if (key === lastShare.key && Date.now() - lastShare.at < 5000) return;
  lastShare = { key, at: Date.now() };
  openShared({ text: payload.text, subject: payload.subject });
}
async function takeShared() {
  if (!native) return;
  try {
    handleShared(await ShareIn.take());
  } catch {
    /* nothing was shared */
  }
  takeFile();
}

if (native) {
  quiet(() => ShareIn.addListener('shared', takeShared));
  quiet(() => FileIn.addListener('file', (f) => handleFile(f)));
  quiet(() => App.addListener('resume', takeShared));
  quiet(() => App.addListener('backButton', () => {
    if (hasSheet()) return void closeTop();
    if (view === 'reader') return showHome();
    App.exitApp();
  }));
}
quiet(() => App.addListener('pause', () => flushPosition()));
window.addEventListener('pagehide', flushPosition);

showView('home');
refreshHome();
takeShared();

// A small hook for screenshots and manual testing in a desktop browser only.
if (!native) {
  window.__lector = {
    controller,
    surface,
    history,
    open: (text, o = {}) => startReading({ kind: 'text', title: o.title ?? text.split('\n')[0].slice(0, 60), source: o.source ?? '', blocks: blocksFromText(text), position: o.position ?? 0, autoplay: o.autoplay ?? false }),
    openUrlResult: (o) => startReading({ kind: 'url', ...o, autoplay: false }),
    showHome,
    refreshHome,
    openSettings,
    fakeVoices: (list) => { engine.voices = async () => list; },
    setPrefs: (p) => { prefs = updatePrefs(p); applyAllPrefs(); },
    shared: openShared,
    openFile: (bytes, name, mime = '') => openDocumentBytes({ bytes, name, mime }),
  };
}
