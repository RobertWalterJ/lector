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
import { applyPronunciations, compileRules } from '../../src/pronunciation/dictionary.js';
import { blocksFromText } from '../../src/extractor/blocks.js';
import general from '../../src/pronunciation/packs/general.json';
import { NativeTtsEngine } from './lib/native-tts-engine.js';
import { ArticleError, fetchArticle, hostOf } from './lib/article.js';
import { interpretShared, isPlayBooksShare, firstWords } from './lib/shared-input.js';
import { openFileBytes, DocumentError, typeLabel } from './lib/documents.js';
import { createHistory, progressOf } from './lib/history.js';
import { recentShortcuts, trimLabel } from './lib/shortcuts.js';
import { effectivePrefs, loadPrefs, updatePrefs } from './lib/prefs.js';
import { createDocCache } from './lib/doc-cache.js';
import { createFileStore } from './lib/file-store.js';
import { buildPageMap, sectionJump, sectionStarts } from './lib/page-map.js';
import { createNotes } from './lib/notes.js';
import { exportBackup, importBackup } from './lib/backup.js';
import { academicRules } from './lib/academic.js';
import { findInDocument } from './lib/search.js';
import { createGoogleBooks } from './lib/google-books.js';
import { Clipboard } from '@capacitor/clipboard';
import { createUpdater } from './lib/updates.js';
import { createLibrary } from './ui/library.js';
import { createReader } from './ui/reader.js';
import { closeTop, hasSheet } from './ui/sheet.js';
import { createSettings, openTextView } from './ui/settings.js';
import { openAddSheet, openPlayBooksNotice, ACCEPT } from './ui/add-sheet.js';
import { openActionList } from './ui/action-list.js';
import { openContents, currentHeading } from './ui/contents.js';
import { openGoToPage } from './ui/goto-sheet.js';
import { openSearchSheet } from './ui/search-sheet.js';
import { openNotesSheet, openNoteEditor } from './ui/notes-sheet.js';
import { openQuickSheet } from './ui/quick-sheet.js';
import { toast } from './ui/toast.js';
import { haptic } from './ui/controls.js';
import { pageChanged, skipsIn } from './lib/sound-cues.js';
import { sound } from './lib/sound.js';

const ShareIn = registerPlugin('ShareIn');
const FileIn = registerPlugin('FileIn'); // native only: a file shared from another app
const GoogleAuth = registerPlugin('GoogleAuth'); // native only: Google sign-in for Play Books
const Updater = registerPlugin('Updater'); // native only: self-update from the private GitHub page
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
async function loadRules(prefs, academic = false) {
  const layers = [];
  if (prefs.packs.general !== false) layers.push(general.entries);
  for (const [id, load] of Object.entries(PACK_LOADERS)) {
    if (!prefs.packs[id] && !(academic && id === 'academic-citations')) continue;
    try {
      layers.push((await load()).default.entries);
    } catch {
      /* a pack that fails to load is skipped */
    }
  }
  // Academic mode adds its removals as the top layer; the output is already compiled.
  return academic ? academicRules({ layers }) : compileRules(layers);
}

// ---- state ------------------------------------------------------------------------------------
let prefs = loadPrefs();
const history = createHistory();
history.setMaxAge(prefs.keepThirtyDays ? 30 : Infinity);
const notes = createNotes();
const docCache = createDocCache();
const fileStore = createFileStore(); // the original PDFs, for Pages view
const books = createGoogleBooks({ auth: GoogleAuth, http: CapacitorHttp });
const engine = new NativeTtsEngine(TextToSpeech);
const controller = new PlaybackController(engine);
controller.setSpeed(prefs.speed);
controller.setParagraphPause(prefs.paragraphPauseMs);

let view = 'library';
let settingsReturn = 'library';
let currentId = null;
let currentItem = null; // {title, source, kind, url, notes, cover}
let currentVoice = '';
let finished = false;
let openToken = 0;
let retryFn = null;
let academic = false;
let keepAlive = false; // reading continues behind the Library (mini player)
let booksConnected = false;
let pageMap = buildPageMap(null); // which page each sentence is on (PDFs only)
let pagesFor = null; // the library item whose PDF the page view holds

let activeRules = null; // the compiled rules the controller reads with, to spot what academic mode skips
const rebuildRules = () => loadRules(prefs, academic).then((r) => { activeRules = r; controller.setRules(r); });
rebuildRules();

engine.pickVoice(prefs.voiceURI).then((v) => {
  if (v) {
    currentVoice = v.uri;
    controller.setVoice(v.uri);
  }
}).catch(() => {});

const phoneDark = matchMedia('(prefers-color-scheme: dark)');
const shownPrefs = () => effectivePrefs(prefs, phoneDark.matches);

// ---- screens ----------------------------------------------------------------------------------
const updater = createUpdater({ plugin: native ? Updater : null });
const library = createLibrary({
  onInstallUpdate: () => updater.install(),
  onDismissUpdate: () => updater.dismiss(),
  onOpen: (id) => openRecent(id),
  onRemove: (ids) => removeItems(ids),
  onAdd: () => openAdd(),
  onSettings: () => openSettings('library'),
  onSort: (sort) => {
    prefs = updatePrefs({ librarySort: sort });
    library.setSort(sort);
  },
  onMini: {
    onToggle: () => { controller.togglePlayPause(); playPauseSound(); },
    onOpen: () => showReader(),
    onClose: () => closeMini(),
  },
  onGetBook: () => openExternal('https://play.google.com/books'),
  onConnect: () => connectBooks(),
  loadBooks: async () => {
    const shelves = await books.shelves();
    return Promise.all(shelves.slice(0, 8).map(async (shelf) => ({ shelf, volumes: await books.volumes(shelf.id) })));
  },
  onBookRead: (v) => openBook(v),
  onBookOpenInPlay: (v) => openExternal(v.playUrl),
  bookError: (e) => bookMessage(e),
});

const reader = createReader({
  onBack: () => showHome(),
  onQuick: () => openQuick(),
  onMore: () => openOverflow(),
  onPlay: () => {
    if (finished) finished = false;
    controller.togglePlayPause();
    playPauseSound();
  },
  onPrev: () => { controller.previous(); sectionTip(); },
  onNext: () => { controller.next(); sectionTip(); },
  onPrevSection: () => jumpSection(-1),
  onNextSection: () => jumpSection(1),
  onPageTap: (blockIndex, offset) => {
    const doc = controller.doc;
    const i = doc ? sentenceAt(doc, blockIndex, offset) : -1;
    if (i < 0) return;
    controller.jumpTo(i);
    if (controller.state !== STATES.PLAYING && controller.state !== STATES.PREPARING) controller.play({ fromGesture: true });
  },
  onPageBlank: () => reader.setFocus(!reader.focus),
  onPageAway: (away) => reader.setAway(away),
  onSpeed: () => {
    const at = SPEED.PRESETS.reduce((best, v, i) => (Math.abs(v - controller.speed) < Math.abs(SPEED.PRESETS[best] - controller.speed) ? i : best), 0);
    setSpeed(SPEED.PRESETS[(at + 1) % SPEED.PRESETS.length]);
  },
  onSleep: () => openSleep(),
  onReturn: () => (reader.mode === 'pages' ? reader.pages.returnToCurrent() : surface.returnToCurrent()),
  onRetry: () => retryFn?.(),
  onSeek: (i) => goTo(i),
  previewFor: (i) => whereIs(i),
});

const surface = new ReadingSurface(reader.reading);
surface.onAwayChange((away) => reader.setAway(away));

const settings = createSettings({
  updater,
  onInstallUpdate: () => updater.install(),
  version: typeof __LECTOR_VERSION__ === 'string' ? __LECTOR_VERSION__ : 'dev',
  getPrefs: () => prefs,
  onPrefs: (patch) => applyPrefsPatch(patch),
  getSpeed: () => controller.speed,
  onSpeed: (v) => setSpeed(v),
  engine,
  voiceURI: () => currentVoice || prefs.voiceURI,
  onVoice: (uri) => {
    currentVoice = uri;
    prefs = updatePrefs({ voiceURI: uri });
    controller.setVoice(uri);
  },
  onPreview: (uri) => previewVoice(uri),
  onBack: () => closeSettings(),
  onClearRecent: () => confirmClear(),
  onBackup: () => backUp(),
  onRestore: (file) => restoreFrom(file),
  booksConnected: () => booksConnected,
  onConnectBooks: () => connectBooks(),
  onDisconnectBooks: () => disconnectBooks(),
  onLicences: () => openTextView('Licences', loadLicences),
});

const app = document.getElementById('app');
app.append(library.el, reader.el, settings.el);

// A hidden file input that the Add sheet, the shortcut and the Quick Settings tile all use.
const picker = h('input', { class: 'visually-hidden', attrs: { type: 'file', id: 'doc-input', tabindex: '-1', 'aria-hidden': 'true', accept: ACCEPT } });
picker.addEventListener('change', () => {
  const file = picker.files?.[0];
  picker.value = '';
  if (file) openPickedFile(file);
});
document.body.append(picker);
const pickFile = () => picker.click();

function applyAllPrefs() {
  const p = shownPrefs();
  surface.applyPrefs(p);
  reader.applyPrefs(p);
  reader.pages.setNight(p.background === 'night');
  // The shared surface sets spacing from its multiplier; the phone's own letter spacing (em) wins.
  for (const k of ['--read-ls', '--read-ws']) reader.reading.style.setProperty(k, reader.el.style.getPropertyValue(k));
}
applyAllPrefs();
reader.setSpeed(controller.speed);
phoneDark.addEventListener?.('change', () => { if (prefs.followDark) applyAllPrefs(); });

function applyPrefsPatch(patch) {
  const before = prefs;
  prefs = updatePrefs(patch);
  applyAllPrefs();
  if ('paragraphPauseMs' in patch) controller.setParagraphPause(prefs.paragraphPauseMs);
  if ('keepThirtyDays' in patch) {
    history.setMaxAge(prefs.keepThirtyDays ? 30 : Infinity);
    refreshLibrary();
  }
  if (before.packs !== prefs.packs) rebuildRules();
  if (controller.doc && view === 'reader') requestAnimationFrame(() => surface.setSentence(controller.doc.sentences[controller.index]));
  return prefs;
}

function showView(next) {
  view = next;
  app.dataset.view = next;
  library.el.hidden = next !== 'library';
  reader.el.hidden = next !== 'reader';
  settings.el.hidden = next !== 'settings';
  paintMini();
}

async function refreshLibrary() {
  let items = [];
  try {
    items = await history.list();
    library.refresh(items, { sort: prefs.librarySort });
  } catch {
    library.refresh([]);
  }
  paintMini();
  syncShortcuts(items);
}

/** Keeps the launcher's long-press shortcuts pointing at the two latest items. Native only. */
let shortcutsKey = '';
async function syncShortcuts(items) {
  if (!native) return;
  try {
    const list = recentShortcuts(items ?? (await history.list()));
    const key = JSON.stringify(list);
    if (key === shortcutsKey) return;
    shortcutsKey = key;
    await ShareIn.setRecentShortcuts({ items: list.map((i) => ({ ...i, title: trimLabel(i.title, 80) })) });
  } catch {
    shortcutsKey = ''; // plugin missing or failed: try again next time
  }
}


/** Leaves the reader. Reading carries on behind the Library when it is playing (mini player). */
function showHome() {
  flushPosition();
  reader.setFocus(false);
  const on = controller.state === STATES.PLAYING || controller.state === STATES.PREPARING;
  if (on && currentId) keepAlive = true;
  else {
    keepAlive = false;
    controller.stop();
    clearSleep();
    openToken++;
  }
  retryFn = null;
  reader.setStatus(null);
  reader.pages.close(); // page images go back to the phone while the Library is showing
  pagesFor = null;
  showView('library');
  refreshLibrary();
}

function showReader() {
  if (!currentId) return;
  showView('reader');
  requestAnimationFrame(() => controller.doc && surface.setSentence(controller.doc.sentences[controller.index]));
  // Leaving the reader gave the page images back to the phone; bring them back.
  if (reader.mode === 'pages' && !reader.pages.isOpen) {
    setReadMode('pages', { persist: false }).then((ok) => { if (!ok) setReadMode('text', { persist: false }); });
  }
}

function closeMini() {
  keepAlive = false;
  controller.stop();
  clearSleep();
  flushPosition();
  paintMini();
}

function paintMini() {
  const live = keepAlive && view !== 'reader' && currentId && controller.doc && !finished;
  if (!live) return library.setMini(null);
  const s = controller.state;
  library.setMini({
    title: currentItem?.title,
    source: currentItem?.source || (currentItem?.kind === 'text' ? 'Pasted text' : ''),
    playing: s === STATES.PLAYING || s === STATES.PREPARING,
    progress: lastDetail && lastDetail.total > 1 ? lastDetail.index / (lastDetail.total - 1) : 0,
  });
}

// ---- reading ----------------------------------------------------------------------------------
async function startReading({ id, kind, url = '', title, source, blocks, notes: docNotes = null, position = 0, autoplay = true, cover = '', origin = '', academic: wantAcademic, pdf = null, view, token = ++openToken }) {
  const doc = buildDocument(blocks, { title, source });
  if (!doc.sentences.length) return showError('no-text', null, token);
  const startAt = position >= doc.sentences.length - 1 ? 0 : position;
  try {
    id ??= await history.save({ kind, url, title, source, blocks, notes: docNotes, sentences: doc.sentences.length, cover, origin, pdf });
  } catch {
    id = null; // the page still reads if the recent list cannot be written
  }
  if (id) syncShortcuts();
  if (token !== openToken) return;
  clearSleep();
  keepAlive = false;
  currentId = id;
  currentItem = { kind, url, title, source, notes: docNotes, cover, pdf };
  doc.outline = pdf?.outline ?? [];
  doc.pageSizes = pdf?.pageSizes ?? null;
  pageMap = buildPageMap(doc);
  finished = false;
  lastDetail = null;
  const isPdf = kind === 'document' && /^PDF\b/i.test(source || '');
  const nextAcademic = wantAcademic ?? (isPdf && prefs.academicPdf);
  if (nextAcademic !== academic) {
    academic = nextAcademic;
    await rebuildRules();
    if (token !== openToken) return;
  }
  headStarts = new Set(sectionStarts(doc));
  sound.play('open');
  surface.clear();
  reader.pages.close();
  pagesFor = null;
  reader.setMode('text');
  reader.setAway(false);
  reader.setTicks(sectionStarts(doc));
  reader.setFocus(false);
  reader.setHeader(source || 'Pasted text', title);
  reader.setStatus(null);
  reader.setNotice(noticeFor(docNotes));
  controller.setDocument(doc, startAt);
  showView('reader');
  await surface.render(doc);
  if (token !== openToken) return;
  surface.setSentence(doc.sentences[controller.index]);
  paintMarks();
  if (pdf && (view ?? prefs.pdfView) === 'pages') {
    const ok = await setReadMode('pages', { persist: false });
    if (!ok && token === openToken) toast('Open the file again to see its pages.');
    if (token !== openToken) return;
  }
  if (autoplay) controller.play({ fromGesture: false });
}

async function openRecent(id) {
  // The item that is already open (reading behind the Library) just comes back.
  if (id === currentId && controller.doc) return showReader();
  const item = await history.get(id).catch(() => null);
  if (!item || !item.blocks) return refreshLibrary();
  startReading({ id, kind: item.kind, url: item.url, title: item.title, source: item.kind === 'text' ? '' : item.source, blocks: item.blocks, notes: item.notes, position: item.position ?? 0, cover: item.cover, origin: item.origin, academic: typeof item.academic === 'boolean' ? item.academic : undefined, pdf: item.pdf ?? null, view: item.view });
  history.save({ kind: item.kind, url: item.url, title: item.title, source: item.source, blocks: item.blocks, notes: item.notes, sentences: item.sentences, cover: item.cover, origin: item.origin, pdf: item.pdf }).then(() => syncShortcuts()).catch(() => {});
}

const ERRORS = {
  'bad-url': ["That doesn't look like a web address Lector can open.", false],
  offline: ["Couldn't reach that page. Check your connection, or copy the text and paste it into Lector.", true],
  'not-html': ["That link isn't a web page Lector can read yet.", false],
  'too-big': ['That page is too big for Lector to read.', false],
  'no-text': ["Lector couldn't find any text on that page.", false],
  // documents
  scanned: ["This PDF is pictures of pages, not text. Lector can't read scans yet.", false],
  drm: ["This book is protected by its publisher, so Lector can't read it. Nothing has changed: it still opens in the app you bought it from.", false],
  unsupported: ['Lector can read PDF, EPUB, Word (.docx) and text files.', false],
  'doc-too-big': ['That file is too big for Lector to read. The limit is 60 MB.', false],
  'doc-empty': ["Lector couldn't find any text in that file.", false],
  unreadable: ["Lector couldn't open that file. It may be damaged.", false],
  password: ["This PDF is password-protected, so Lector can't open it.", false],
  // Play Books
  'not-configured': ["Google Play Books isn't set up on this phone yet.", false],
  'not-connected': ['Connect Google Play Books first, then try again.', false],
  cancelled: ['Connecting to Google Play Books was cancelled.', false],
  locked: ['This book is locked by its publisher. You can open it in Play Books instead.', false],
  'no-file': ["Google Play Books didn't offer a file for this book.", false],
};
const DOC_ERROR_KEY = { 'too-big': 'doc-too-big', 'no-text': 'doc-empty' };
function showError(code, detail, token) {
  if (token !== openToken) return;
  controller.stop();
  surface.clear();
  keepAlive = false;
  const [message, retry] = code === 'http' ? [`That page didn't open (error ${detail || 'unknown'}).`, true] : ERRORS[code] ?? ['Something went wrong opening that page.', true];
  reader.setStatus({ kind: 'error', message, retry });
  showView('reader');
}

/** A Play Books share read anyway: the quote itself, never the store page behind the link. */
function quoteOnly(input) {
  const text = String(input.text ?? '').replace(/\bhttps?:\/\/\S+/gi, '').replace(/[ \t]+\n/g, '\n').trim();
  return text ? { kind: 'text', text, title: String(input.subject ?? '').trim().slice(0, 300) || firstWords(text) } : null;
}

async function openShared(input) {
  if (!input.force && isPlayBooksShare(input)) return openPlayBooksNotice({ onAnyway: () => openShared({ ...input, force: true }) });
  const r = input.force && isPlayBooksShare(input) ? quoteOnly(input) : interpretShared(input);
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
  keepAlive = false;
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
function noticeFor(n) {
  if (!n) return '';
  const parts = [];
  const s = n.setAside;
  if (s) {
    const labels = [['references', 'reference', 'references'], ['footnotes', 'footnote', 'footnotes'], ['tables', 'table', 'tables'], ['figures', 'figure', 'figures'], ['captions', 'caption', 'captions'], ['unreadable', 'line in an unreadable font', 'lines in an unreadable font'], ['other', 'other item', 'other items']];
    const list = labels.filter(([k]) => s[k] > 0).map(([k, one, many]) => `${s[k]} ${s[k] === 1 ? one : many}`);
    if (list.length) parts.push(`Set aside, not read: ${list.join(', ')}.`);
  }
  const scans = n.scanPages ?? [];
  if (scans.length) {
    const shown = scans.length > 8 ? `${scans.slice(0, 8).join(', ')} and ${scans.length - 8} more` : scans.join(', ');
    parts.push(`${scans.length === 1 ? 'Page' : 'Pages'} ${shown} ${scans.length === 1 ? 'is a scanned picture' : 'are scanned pictures'} and can't be read yet.`);
  }
  if (n.truncated) parts.push('This document is very long, so only the first part is here.');
  return parts.join(' ');
}

/** Reads a file's bytes with the document reader (or the cache), then starts reading it. */
async function openDocumentBytes({ bytes, name, mime, cover = '', origin = '', token = ++openToken }) {
  retryFn = null;
  controller.stop();
  keepAlive = false;
  surface.clear();
  reader.setHeader('Opening', name);
  reader.setStatus({ kind: 'loading', title: /\.pdf$/i.test(name) || /pdf/i.test(mime) ? 'Opening the PDF…' : 'Opening the document…' });
  reader.setNotice('');
  showView('reader');
  let last = 0;
  try {
    let key = null;
    let d = null;
    try {
      key = await docCache.keyFor(bytes);
      d = await docCache.get(key);
      // A PDF read before Pages view existed has no page shapes: read it again so it can show them.
      if (d?.kind === 'pdf' && !d.pageSizes) d = null;
    } catch {
      /* the cache is a convenience; reading goes on without it */
    }
    if (token !== openToken) return;
    if (!d) {
      d = await openFileBytes(bytes, {
        name,
        mime,
        onProgress: (page, total) => {
          const now = Date.now();
          if (token !== openToken || (page < total && now - last < 400)) return;
          last = now;
          reader.setLoadingTitle(`Reading page ${page} of ${total}…`);
        },
      });
      if (key) docCache.put(key, d).catch(() => {});
    }
    if (token !== openToken) return;
    await presentParsed(d, { bytes, key, cover, origin, token });
  } catch (e) {
    if (e instanceof DocumentError) showError(DOC_ERROR_KEY[e.code] ?? e.code, e.detail, token);
    else showError('unreadable', null, token);
  }
}

/** A parsed document in hand: keep a PDF's bytes for Pages view, then start reading. */
async function presentParsed(d, { bytes, key, cover = '', origin = '', token }) {
  const label = d.pages ? `${typeLabel(d.kind)} · ${d.pages} ${d.pages === 1 ? 'page' : 'pages'}` : typeLabel(d.kind);
  const n = { setAside: d.setAside, scanPages: d.scanPages, truncated: d.truncated };
  const hasNotes = (d.setAside && Object.values(d.setAside).some((x) => x > 0)) || d.scanPages?.length || d.truncated;
  let pdf = null;
  if (d.kind === 'pdf' && key) {
    pdf = { key, pageSizes: d.pageSizes ?? null, outline: d.outline ?? null };
    try {
      if (!(await fileStore.has(key))) await fileStore.put(key, bytes);
    } catch {
      /* without the bytes, Pages explains that the file needs opening again */
    }
    if (token !== openToken) return;
  }
  await startReading({ kind: 'document', title: d.title, source: label, blocks: d.blocks, notes: hasNotes ? n : null, cover, origin, pdf, token });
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

// ---- Google Play Books --------------------------------------------------------------------------
const BOOK_MESSAGES = {
  'not-configured': "Google Play Books isn't set up on this phone yet.",
  cancelled: 'Connecting to Google Play Books was cancelled.',
  offline: "Couldn't reach Google. Check your connection and try again.",
  'not-connected': 'Connect Google Play Books first.',
  http: "Google Play Books didn't answer. Try again in a moment.",
  locked: 'This book is locked by its publisher. You can open it in Play Books instead.',
  'no-file': "Google Play Books didn't offer a file for this book.",
};
const bookMessage = (e) => BOOK_MESSAGES[e?.code] ?? "Something went wrong with Google Play Books. Try again.";

function openExternal(url) {
  try {
    window.open(url, '_system');
  } catch {
    toast("Couldn't open the browser.");
  }
}

async function connectBooks() {
  try {
    await books.connect();
    booksConnected = true;
    library.setBooksConnected(true, { show: true });
    settings.refreshBooks();
    if (view !== 'library' && view !== 'settings') showHome();
    if (view === 'settings') settings.say('Google Play Books is connected.');
    else toast('Google Play Books is connected.');
  } catch (e) {
    toast(bookMessage(e));
  }
}
async function disconnectBooks() {
  await books.disconnect().catch(() => {});
  booksConnected = false;
  library.setBooksConnected(false);
  settings.refreshBooks();
  settings.say('Google Play Books is disconnected.');
}

async function openBook(v) {
  if (v.locked || !v.format) return openExternal(v.playUrl);
  const token = ++openToken;
  controller.stop();
  keepAlive = false;
  surface.clear();
  reader.setHeader('Play Books', v.title);
  reader.setNotice('');
  reader.setStatus({ kind: 'loading', title: 'Getting your book…', site: v.title });
  showView('reader');
  try {
    const f = await books.download(v);
    if (token !== openToken) return;
    await openDocumentBytes({ bytes: f.bytes, name: f.name, mime: f.mime, cover: v.cover, origin: 'play-books', token });
  } catch (e) {
    showError(e?.code && ERRORS[e.code] ? e.code : e?.code === 'http' ? 'http' : 'offline', e?.message, token);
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

/** The heading the sentence sits under, for the scrubber and the line above the transport bar. */
function headingFor(i) {
  const heads = controller.doc?.headings;
  if (!heads?.length) return '';
  const at = currentHeading(heads, i);
  return at >= 0 ? heads[at].text : '';
}

/** "p. 12 · Heading" for the scrubber and the line above the transport bar. */
function whereIs(i) {
  const head = headingFor(i);
  const page = pageMap.pageOfSentence[i];
  return [page ? `p. ${page}` : '', head].filter(Boolean).join(' \u00b7 ');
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
  if (reader.mode === 'pages') reader.pages.setSentence(d.sentence, d.index);
  if (currentId) savePositionSoon();
  if (sleep?.section !== undefined && d.index >= sleep.section) {
    controller.pause();
    clearSleep();
    sound.play('sleep');
    toast('Paused at the end of the section.');
  }
  if (view !== 'reader') paintMini();
});
controller.on('word', (w) => surface.setWord(w, prefs.wordHighlight));

// ---- sound: reading cues -------------------------------------------------------------------------
// The voice is silent between two sentences, so cues are played there, at a reduced level (lib/sound.js).
let headStarts = new Set(); // sentence indexes where a heading starts
const isActive = () => controller.state === STATES.PLAYING || controller.state === STATES.PREPARING;
/** After the transport button: it now says what the press did. */
function playPauseSound() {
  try { sound.play(isActive() ? 'play' : 'pause'); } catch { /* sound never breaks the app */ }
}
controller.on('sentence-end', ({ index, next, nextIndex }) => {
  try {
    const cfg = sound.config();
    if (cfg.mode === 'off') return;
    sound.boundary({
      nextIsHeading: headStarts.has(nextIndex),
      pageChanged: cfg.mode === 'full' && pageChanged(pageMap.pageOfSentence, index, nextIndex),
      skipped: cfg.mode === 'full' && cfg.skipTick && academic && skipsIn(next.text, activeRules, applyPronunciations),
    });
  } catch { /* sound never breaks the app */ }
});
controller.on('state', (s) => {
  paintTransport();
  const on = s === STATES.PLAYING || s === STATES.PREPARING;
  sound.setSpeaking(s === STATES.PLAYING);
  sound.hold('reading', on);
  quiet(() => (on ? KeepAwake.keepAwake() : KeepAwake.allowSleep()));
  if (!on) flushPosition();
  if (s === STATES.IDLE && view !== 'reader') keepAlive = false;
  paintMini();
});
controller.on('finished', () => {
  finished = true;
  paintTransport();
  flushPosition();
  clearSleep();
  sound.play('finish');
  reader.announce('Finished reading.');
  paintMini();
});
controller.on('needs-gesture', () => toast('Tap play to start.'));
controller.on('error', ({ code }) => {
  sound.play('error');
  toast(code === 'voice-unavailable' ? 'No voice is available. Install one in Android Settings, then come back.' : "Couldn't read aloud just now. Try again.");
});

/** Moves to a sentence and brings it into view, whether or not it is playing. */
function goTo(i) {
  const doc = controller.doc;
  if (!doc) return;
  const at = Math.min(doc.sentences.length - 1, Math.max(0, i));
  controller.jumpTo(at);
  surface.setSentence(doc.sentences[at]);
  if (reader.mode === 'pages') {
    reader.pages.setSentence(doc.sentences[at], at, { autoscroll: false });
    reader.pages.returnToCurrent();
  } else surface.returnToCurrent();
}

function goToPage(n) {
  const i = pageMap.firstSentenceOnPage(n);
  if (i < 0) return;
  goTo(i);
  if (reader.mode === 'pages') reader.pages.scrollToPage(n);
}

/** Press and hold on the back or forward button: the previous or next heading. */
function jumpSection(dir) {
  const doc = controller.doc;
  if (!doc) return;
  const to = sectionJump(sectionStarts(doc), controller.index, dir);
  if (to < 0) return toast(dir > 0 ? 'That is the last section.' : 'That is the first section.');
  goTo(to);
  const head = headingFor(to);
  if (head) toast(head.length > 60 ? `${head.slice(0, 57)}…` : head, { ms: 1800 });
}
/** Once, after the first tap on back or forward in a document with headings. */
function sectionTip() {
  if (!controller.doc?.headings?.length) return;
  try {
    if (localStorage.getItem('lector-tip-sections')) return;
    localStorage.setItem('lector-tip-sections', '1');
  } catch { return; }
  toast('Tip: press and hold back or forward to jump a section.');
}

// ---- Text and Pages views of a PDF --------------------------------------------------------------
const isPdfItem = () => currentItem?.kind === 'document' && Boolean(currentItem?.pdf) && /^PDF\b/i.test(currentItem.source || '');
const hasRects = (doc) => doc.blocks.some((b) => b.rects?.length);

/** Loads the PDF's bytes into the page view. False when this item can't show its pages. */
async function openPages() {
  const doc = controller.doc;
  const meta = currentItem?.pdf;
  if (!doc || !meta?.key || !hasRects(doc)) return false;
  if (reader.pages.isOpen && pagesFor === currentId) return true;
  const bytes = await fileStore.get(meta.key).catch(() => null);
  if (!bytes) return false;
  const id = currentId;
  const token = openToken;
  try {
    await reader.pages.open({ bytes, doc, pageSizes: meta.pageSizes });
  } catch {
    return false;
  }
  if (token !== openToken || id !== currentId) {
    reader.pages.close();
    return false;
  }
  pagesFor = id;
  return true;
}

/** 'text' or 'pages'. Resolves false when Pages can't be shown. */
async function setReadMode(mode, { persist = true } = {}) {
  const doc = controller.doc;
  if (!doc) return false;
  if (mode === 'pages') {
    if (!(await openPages())) return false;
    reader.pages.setNight(shownPrefs().background === 'night');
    reader.pages.resetAway();
    reader.setAway(false);
    reader.pages.setSentence(doc.sentences[controller.index], controller.index, { autoscroll: false });
    reader.setMode('pages');
  } else {
    reader.setMode('text');
    reader.setAway(false);
    requestAnimationFrame(() => surface.returnToCurrent());
  }
  if (persist && currentId) history.patch(currentId, { view: mode }).catch(() => {});
  return true;
}

// ---- tapping, long-pressing and focus mode in the text --------------------------------------------
/** The sentence under a point, only when the point is on or just beside the words. */
function sentenceUnder(x, y) {
  const doc = controller.doc;
  if (!doc) return null;
  const hit = surface.hitTest(x, y);
  if (!hit) return null;
  const el = reader.reading.querySelector(`[data-i="${hit.blockIndex}"]`);
  const node = el?.firstChild;
  if (!node || !node.length) return null;
  const range = new Range();
  const from = Math.min(hit.offset, node.length - 1);
  range.setStart(node, Math.max(0, from));
  range.setEnd(node, Math.min(node.length, Math.max(0, from) + 1));
  const near = [...range.getClientRects()].some((r) => x >= r.left - 24 && x <= r.right + 24 && y >= r.top - 12 && y <= r.bottom + 12);
  if (!near) return null;
  const i = sentenceAt(doc, hit.blockIndex, hit.offset);
  return i >= 0 ? i : null;
}

let pressTimer = 0;
let pressFrom = null;
let pressed = false;
reader.reading.addEventListener('pointerdown', (e) => {
  pressed = false;
  pressFrom = { x: e.clientX, y: e.clientY };
  clearTimeout(pressTimer);
  pressTimer = setTimeout(() => {
    const i = sentenceUnder(pressFrom.x, pressFrom.y);
    if (i === null) return;
    pressed = true;
    haptic(10);
    openSentenceActions(i);
  }, 520);
});
reader.reading.addEventListener('pointermove', (e) => {
  if (pressFrom && Math.hypot(e.clientX - pressFrom.x, e.clientY - pressFrom.y) > 10) clearTimeout(pressTimer);
});
for (const t of ['pointerup', 'pointercancel']) reader.reading.addEventListener(t, () => clearTimeout(pressTimer));
reader.reading.addEventListener('contextmenu', (e) => e.preventDefault());

// Tap a sentence to start there. Tap the space around the text to hide or show the bars.
reader.reading.addEventListener('click', (e) => {
  if (pressed) { pressed = false; return; }
  const doc = controller.doc;
  if (!doc) return;
  const i = sentenceUnder(e.clientX, e.clientY);
  if (i === null) {
    reader.setFocus(!reader.focus);
    return;
  }
  controller.jumpTo(i);
  if (controller.state !== STATES.PLAYING && controller.state !== STATES.PREPARING) controller.play({ fromGesture: true });
});

// ---- bookmarks and highlights ---------------------------------------------------------------------
const marks = globalThis.CSS?.highlights && globalThis.Highlight ? new Highlight() : null;
if (marks) {
  marks.priority = -1;
  CSS.highlights.set('reader-marks', marks);
}
async function paintMarks() {
  if (!marks) return;
  marks.clear();
  const id = currentId;
  if (!id || !controller.doc) return;
  let rows = [];
  try { rows = await notes.list(id); } catch { return; }
  if (id !== currentId) return;
  for (const r of rows) {
    if (r.type !== 'highlight') continue;
    const s = controller.doc.sentences[r.sentence];
    const node = s && reader.reading.querySelector(`[data-i="${s.blockIndex}"]`)?.firstChild;
    if (!node) continue;
    const range = new Range();
    range.setStart(node, Math.min(s.start, node.length));
    range.setEnd(node, Math.min(s.end, node.length));
    marks.add(range);
  }
}

function openSentenceActions(i) {
  const s = controller.doc.sentences[i];
  const doc = controller.doc;
  const preview = s.text.length > 90 ? `${s.text.slice(0, 87)}…` : s.text;
  const save = async (note) => {
    if (!currentId) return toast("Couldn't save that.");
    try {
      await notes.addHighlight(currentId, { start: s.start, end: s.end, text: s.text, note, sentence: i });
      paintMarks();
      sound.play(note ? 'note' : 'highlight');
      toast(note ? 'Highlight and note saved.' : 'Highlighted.');
    } catch {
      toast("Couldn't save that.");
    }
  };
  openActionList({
    title: 'This sentence',
    intro: preview,
    items: [
      { icon: 'highlight', label: 'Highlight', onSelect: () => save('') },
      { icon: 'note', label: 'Add note', onSelect: () => openNoteEditor({ text: s.text, onSave: (n) => save(n) }) },
      { icon: 'copy', label: 'Copy', onSelect: () => copyText(s.text) },
      { icon: 'play', label: 'Read from here', onSelect: () => { controller.jumpTo(i); controller.play({ fromGesture: true }); } },
    ].filter(Boolean),
  });
  void doc;
}

async function copyText(t) {
  try {
    await Clipboard.write({ string: t });
    toast('Copied.');
  } catch {
    try {
      await navigator.clipboard.writeText(t);
      toast('Copied.');
    } catch {
      toast("Couldn't copy.");
    }
  }
}

// ---- reader menus -------------------------------------------------------------------------------
function openOverflow() {
  const doc = controller.doc;
  if (!doc) return;
  const hasNotes = currentItem?.kind === 'document' || Boolean(currentItem?.notes);
  openActionList({
    title: 'More',
    items: [
      { icon: 'list', label: 'Contents', onSelect: () => openContents({ doc, index: controller.index, pageMap, onJump: (i) => goTo(i) }) },
      pageMap.maxPage > 1 && pageMap.known ? { icon: 'file', label: 'Go to page', onSelect: () => openGoToPage({ pages: pageMap.maxPage, page: pageMap.pageOfSentence[controller.index] || 1, onGo: goToPage }) } : null,
      { icon: 'bookmark', label: 'Bookmarks and highlights', onSelect: () => openNotes() },
      { icon: 'search', label: 'Search in text', onSelect: () => openSearchSheet({ find: (q) => findInDocument(doc, q), onJump: goTo }) },
      { icon: 'bookmark', label: 'Add bookmark', onSelect: () => addBookmark() },
      { icon: 'focus', label: 'Hide the bars', detail: 'Tap the space around the text to bring them back.', onSelect: () => reader.setFocus(true) },
      hasNotes ? { icon: 'aside', label: 'What was set aside', onSelect: () => openSetAside() } : null,
      { icon: 'graduation', label: 'Academic mode', detail: 'Skips citations, bracketed numbers and web addresses.', switch: { value: academic, onChange: (on) => setAcademic(on) } },
      currentItem?.kind !== 'document' || currentItem?.url ? { icon: 'share', label: 'Share', onSelect: () => shareCurrent() } : null,
      { icon: 'trash', label: 'Remove from library', danger: true, onSelect: () => currentId && removeItems([currentId], { leave: true }) },
    ].filter(Boolean),
  });
}

async function setAcademic(on) {
  academic = on;
  await rebuildRules();
  if (currentId) history.patch(currentId, { academic: on }).catch(() => {});
  // Rules are read as each sentence is prepared; restart the sentence so the change is heard now.
  if (controller.state === STATES.PLAYING || controller.state === STATES.PREPARING) controller.jumpTo(controller.index);
  toast(on ? 'Academic mode is on.' : 'Academic mode is off.');
}

function openSetAside() {
  const text = noticeFor(currentItem?.notes);
  openActionList({ title: 'What was set aside', intro: text || 'Nothing was set aside. Lector read everything it found.', items: [] });
}

async function addBookmark() {
  const i = controller.index;
  const s = controller.doc?.sentences[i];
  if (!s || !currentId) return;
  const label = headingFor(i) || (s.text.length > 70 ? `${s.text.slice(0, 67)}…` : s.text);
  try {
    await notes.addBookmark(currentId, { sentence: i, label });
    sound.play('bookmark');
    toast('Bookmark added.');
  } catch {
    toast("Couldn't save that.");
  }
}

function openNotes() {
  const id = currentId;
  openNotesSheet({
    load: () => notes.list(id),
    onJump: goTo,
    onRemove: async (nid) => { await notes.remove(nid); paintMarks(); },
    onExport: async () => {
      const md = await notes.exportMarkdown(id, currentItem?.title || 'Untitled');
      try {
        if (navigator.share) await navigator.share({ title: currentItem?.title, text: md });
        else await copyText(md);
      } catch { /* share was dismissed */ }
    },
  });
}

async function shareCurrent() {
  const it = currentItem;
  if (!it) return;
  const text = it.kind === 'url' ? it.url : (controller.doc?.blocks ?? []).map((b) => b.text).join('\n\n').slice(0, 20000);
  try {
    if (navigator.share) await navigator.share({ title: it.title, ...(it.kind === 'url' ? { url: it.url } : { text }) });
    else await copyText(text);
  } catch { /* share was dismissed */ }
}

function openQuick() {
  openQuickSheet({
    prefs,
    speed: controller.speed,
    onSpeed: (v) => setSpeed(v),
    onPrefs: (patch) => applyPrefsPatch(patch),
    onMore: () => openSettings('reader'),
    view: isPdfItem() ? reader.mode : null,
    onView: (v) => setReadMode(v),
  });
}

// ---- sleep timer --------------------------------------------------------------------------------
let sleep = null; // {until} or {section}
let sleepTimer = 0;
let sleepTick = 0;
function clearSleep() {
  sleep = null;
  clearTimeout(sleepTimer);
  clearInterval(sleepTick);
  reader.setSleep('');
}
function setSleep(minutes) {
  clearSleep();
  if (minutes === 'section') {
    const doc = controller.doc;
    const next = doc?.headings.find((x) => x.sentenceIndex > controller.index);
    sleep = { section: next ? next.sentenceIndex : doc.sentences.length };
    reader.setSleep('Section');
    toast(next ? 'Will pause at the end of this section.' : 'Will pause at the end of the text.');
    return;
  }
  if (!minutes) return;
  const until = Date.now() + minutes * 60_000;
  sleep = { until };
  const label = () => `${Math.max(1, Math.ceil((until - Date.now()) / 60_000))} min`;
  reader.setSleep(label());
  sleepTick = setInterval(() => reader.setSleep(label()), 20_000);
  sleepTimer = setTimeout(() => {
    controller.pause();
    clearSleep();
    sound.play('sleep');
    toast('Sleep timer finished.');
  }, minutes * 60_000);
  toast(`Will pause in ${minutes} minutes.`);
}
function openSleep() {
  const cur = !sleep ? 'off' : sleep.section !== undefined ? 'section' : 'timed';
  openActionList({
    title: 'Sleep timer',
    radio: true,
    items: [
      { label: 'Off', checked: cur === 'off', onSelect: () => clearSleep() },
      ...[15, 30, 45, 60].map((m) => ({ label: `${m} minutes`, onSelect: () => setSleep(m) })),
      { label: 'End of section', checked: cur === 'section', onSelect: () => setSleep('section') },
    ],
  });
}

// ---- library actions ----------------------------------------------------------------------------
/**
 * "Save for later" from the share sheet: builds the item the way reading would, files it in the
 * library, and leaves the reader and playback alone. When nothing else was on screen, the app steps
 * back out of the way so Robert lands where he was.
 */
async function saveForLater(input) {
  if (!input.force && isPlayBooksShare(input)) return openPlayBooksNotice({ anywayLabel: 'Save the quote anyway', onAnyway: () => saveForLater({ ...input, force: true }) });
  const r = input.force && isPlayBooksShare(input) ? quoteOnly(input) : interpretShared(input);
  if (!r) return;
  const idle = view === 'library' && !(currentId && controller.doc);
  try {
    let entry;
    if (r.kind === 'text') {
      const blocks = blocksFromText(r.text);
      if (!blocks.length) throw new ArticleError('no-text');
      entry = { kind: 'text', title: r.title, source: '', blocks };
    } else {
      const a = await fetchArticle(r.url, CapacitorHttp);
      if (a.kind === 'pdf-bytes') {
        const d = await openFileBytes(a.bytes, { name: a.name, mime: 'application/pdf' });
        const label = d.pages ? `${typeLabel(d.kind)} · ${d.pages} ${d.pages === 1 ? 'page' : 'pages'}` : typeLabel(d.kind);
        entry = { kind: 'document', title: d.title, source: label, blocks: d.blocks };
        try {
          const key = await docCache.keyFor(a.bytes);
          if (d.kind === 'pdf' && (await fileStore.put(key, a.bytes))) entry.pdf = { key, pageSizes: d.pageSizes ?? null, outline: d.outline ?? null };
        } catch { /* saved without its pages */ }
      } else {
        const site = hostOf(r.url);
        entry = { kind: 'url', url: r.url, title: a.title || r.title || site, source: a.source || site, blocks: a.blocks };
      }
    }
    const doc = buildDocument(entry.blocks, { title: entry.title, source: entry.source });
    if (!doc.sentences.length) throw new ArticleError('no-text');
    await history.save({ ...entry, sentences: doc.sentences.length });
  } catch (e) {
    const code = e instanceof ArticleError || e instanceof DocumentError ? (DOC_ERROR_KEY[e.code] ?? e.code) : 'unknown';
    const [message] = code === 'http' ? [`That page didn't open (error ${e.detail || 'unknown'}).`] : ERRORS[code] ?? ['Something went wrong opening that page.'];
    toast(message);
    return;
  }
  await refreshLibrary();
  sound.play('saved');
  toast('Saved to your library.');
  if (idle) setTimeout(() => quiet(() => App.minimizeApp()), 1200);
}

function openAdd() {
  openAddSheet({
    onRead: (text) => openShared({ text }),
    onPickFile: () => pickFile(),
    onReadClipboard: () => readClipboardAndOpen(),
    readClipboard: readClipboardText,
    onGetBook: () => openExternal('https://play.google.com/books'),
    onConnect: () => connectBooks(),
    onShowBooks: () => library.setBooksConnected(true, { show: true }),
    booksConnected,
  });
}

async function readClipboardText() {
  try {
    const r = await Clipboard.read();
    return typeof r?.value === 'string' ? r.value.trim() : '';
  } catch {
    return '';
  }
}
async function readClipboardAndOpen() {
  const t = await readClipboardText();
  if (!t) return toast('Nothing copied yet.');
  openShared({ text: t });
}

async function removeItems(ids, { leave = false } = {}) {
  const gone = [];
  for (const id of ids) {
    const item = await history.get(id).catch(() => null);
    if (!item) continue;
    await history.remove(id).catch(() => {});
    gone.push(item);
  }
  if (!gone.length) return;
  if (currentId && ids.includes(currentId)) {
    keepAlive = false;
    controller.stop();
    clearSleep();
    currentId = null;
    if (leave || view === 'reader') {
      openToken++;
      showView('library');
    }
  }
  await refreshLibrary();
  const n = gone.length;
  sound.play('delete');
  toast(n === 1 ? 'Removed from your library.' : `Removed ${n} items.`, {
    label: 'Undo',
    onAction: async () => {
      sound.play('undo');
      for (const it of gone) await history.restore(it).catch(() => {});
      refreshLibrary();
    },
    onExpire: () => { for (const it of gone) { notes.removeAll(it.id).catch(() => {}); if (it.pdf?.key) fileStore.remove(it.pdf.key).catch(() => {}); } },
  });
}

function confirmClear() {
  history.list().then((items) => {
    if (!items.length) return settings.say('Your library is already empty.');
    openActionList({
      title: `Clear all ${items.length} ${items.length === 1 ? 'item' : 'items'}?`,
      intro: 'This cannot be undone.',
      items: [
        { icon: 'trash', label: 'Clear', danger: true, onSelect: async () => {
          if (currentId) { keepAlive = false; controller.stop(); currentId = null; reader.pages.close(); pagesFor = null; }
          await history.clear();
          fileStore.clear().catch(() => {});
          refreshLibrary();
          settings.say('Library cleared.');
        } },
        { label: 'Keep', onSelect: () => {} },
      ],
    });
  }).catch(() => {});
}

// ---- backup and restore -------------------------------------------------------------------------
async function backUp() {
  try {
    const blob = await exportBackup();
    const day = new Date().toISOString().slice(0, 10);
    const a = h('a', { attrs: { href: URL.createObjectURL(blob), download: `lector-backup-${day}.json` } });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    settings.say('Backup saved to your downloads.');
  } catch {
    settings.say("Couldn't make a backup just now.");
  }
}
async function restoreFrom(file) {
  try {
    const r = await importBackup(file);
    prefs = loadPrefs();
    history.setMaxAge(prefs.keepThirtyDays ? 30 : Infinity);
    applyAllPrefs();
    controller.setSpeed(prefs.speed);
    controller.setParagraphPause(prefs.paragraphPauseMs);
    reader.setSpeed(controller.speed);
    rebuildRules();
    await refreshLibrary();
    settings.open();
    const added = r?.history?.added ?? 0;
    settings.say(added ? `Restored. ${added} ${added === 1 ? 'item' : 'items'} added to your library.` : 'Restored. Your settings and notes are back.');
  } catch (e) {
    settings.say(e?.name === 'BackupError' && e.message ? e.message : "That file isn't a Lector backup.");
  }
}

// ---- settings ---------------------------------------------------------------------------------
function setSpeed(v) {
  controller.setSpeed(v);
  prefs = updatePrefs({ speed: v });
  reader.setSpeed(controller.speed);
  if (lastDetail) paintPosition(lastDetail);
}

function openSettings(from) {
  settingsReturn = from;
  settings.open();
  showView('settings');
  settings.focusBack();
}
function closeSettings() {
  engine.cancel?.();
  showView(settingsReturn === 'reader' && currentId ? 'reader' : 'library');
}

let previewing = false;
function previewVoice(uri) {
  const state = controller.state;
  if (state === STATES.PLAYING || state === STATES.PREPARING) controller.pause();
  if (controller.state === STATES.PAUSED) controller.jumpTo(controller.index); // so play starts the sentence again
  previewing = true;
  engine.speak('Hello. This is how I will read to you.', { voiceURI: uri, rate: controller.speed, onStart: () => {}, onBoundary: () => {} }).catch(() => {}).finally(() => { previewing = false; });
}
void previewing;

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
  if (payload.mode === 'save') return saveForLater({ text: payload.text, subject: payload.subject });
  openShared({ text: payload.text, subject: payload.subject });
}

// Launcher shortcuts and the Quick Settings tile: continue, open-item, read what was copied, open a document.
async function handleAction(payload) {
  const action = payload?.action;
  if (!action) return;
  if (action === 'continue') {
    const items = await history.list().catch(() => []);
    const last = [...items].sort((a, b) => b.openedAt - a.openedAt)[0];
    if (last) openRecent(last.id);
  } else if (action === 'open-item') {
    // A shortcut for a recent item: open it like a tap in the library, or just show the library.
    if (payload.item && (await history.get(payload.item).catch(() => null))) openRecent(payload.item);
    else {
      if (view !== 'library') showHome();
      else refreshLibrary();
    }
  } else if (action === 'read-clipboard') readClipboardAndOpen();
  else if (action === 'open-document') pickFile();
}

async function takeShared() {
  if (!native) return;
  try {
    handleShared(await ShareIn.take());
  } catch {
    /* nothing was shared */
  }
  try {
    await handleAction(await ShareIn.takeAction());
  } catch {
    /* no action was asked for */
  }
  takeFile();
}

/** Android back: sheets, then settings, focus mode, the reader, the Library's own states, then exit. */
function goBack() {
  if (closeTop()) return;
  if (view === 'settings') return closeSettings();
  if (view === 'reader') {
    if (reader.focus) return reader.setFocus(false);
    return showHome();
  }
  if (library.handleBack()) return;
  App.exitApp();
}

if (native) {
  quiet(() => ShareIn.addListener('shared', takeShared));
  quiet(() => ShareIn.addListener('action', takeShared));
  quiet(() => FileIn.addListener('file', (f) => handleFile(f)));
  quiet(() => App.addListener('resume', takeShared));
  quiet(() => App.addListener('backButton', goBack));
}
quiet(() => App.addListener('pause', () => flushPosition()));
window.addEventListener('pagehide', flushPosition);

showView('library');
refreshLibrary();
// Files whose library item has gone (aged out, or removed in another session) are let go at start-up.
quiet(async () => fileStore.keepOnly((await history.list()).map((i) => i.pdf?.key).filter(Boolean)));
books.isConnected().then((on) => {
  booksConnected = on;
  library.setBooksConnected(on);
  settings.refreshBooks();
}).catch(() => {});
takeShared();
let updateHeard = null;
updater.subscribe((st) => {
  library.setUpdate(st, updater.bannerVisible());
  const build = st.update?.build ?? null;
  if (build && build !== updateHeard) sound.play('update');
  updateHeard = build;
});
quiet(() => updater.checkOnStartup());

// A small hook for screenshots and manual testing in a desktop browser only.
if (!native) {
  window.__lector = {
    controller,
    surface,
    history,
    open: (text, o = {}) => startReading({ kind: 'text', title: o.title ?? text.split('\n')[0].slice(0, 60), source: o.source ?? '', blocks: blocksFromText(text), position: o.position ?? 0, autoplay: o.autoplay ?? false }),
    openBlocks: (blocks, o = {}) => startReading({ kind: o.kind ?? 'document', title: o.title ?? 'Untitled', source: o.source ?? '', blocks, notes: o.notes ?? null, position: o.position ?? 0, autoplay: false, cover: o.cover ?? '' }),
    openUrlResult: (o) => startReading({ kind: 'url', ...o, autoplay: false }),
    showHome,
    refreshHome: refreshLibrary,
    openSettings: () => openSettings('library'),
    fakeVoices: (list) => { engine.voices = async () => list; },
    setPrefs: (p) => applyPrefsPatch(p),
    shared: openShared,
    openFile: (bytes, name, mime = '') => openDocumentBytes({ bytes, name, mime }),
    /** For screenshots: a parsed PDF (blocks with rects, pageSizes, outline) plus its original bytes. */
    openParsed: async (d, bytes) => presentParsed(d, { bytes, key: await docCache.keyFor(bytes), token: ++openToken }),
    setReadMode,
    fileStore,
    action: handleAction,
    goBack,
    progressOf,
    setBooksConnected: (on) => { booksConnected = on; library.setBooksConnected(on); },
  };
}
