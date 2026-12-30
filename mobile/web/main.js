// SPDX-License-Identifier: GPL-3.0-or-later
// Lector for Android: the phone screens. This file owns the state and wires the platform
// (share-in, back button, keep awake, native voice) to the shared reading engine.
// State flow: prefs (localStorage), recent items and shelves (IndexedDB) are the only stored state. The
// reading controller (the native Reader service on the phone, the per-sentence PlaybackController in a
// browser) owns the sentence position and playback state; its events drive the reading
// surface (lamp and word), the transport bar and the saved position. The UI never holds a second
// copy of the position.
import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { App } from '@capacitor/app';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { h } from '../../src/shared/dom.js';
import { PACING, READER, SPEED } from '../../src/constants.js';
import { PlaybackController, STATES } from '../../src/playback/controller.js';
import { buildDocument, charsRemaining, formatTimeLeft, sentenceAt } from '../../src/playback/document-model.js';
import { ReadingSurface } from '../../src/reader/reading-surface.js';
import { applyPronunciations, compileRules } from '../../src/pronunciation/dictionary.js';
import { blocksFromText, textBlocks } from '../../src/extractor/blocks.js';
import general from '../../src/pronunciation/packs/general.json';
import { NativeTtsEngine } from './lib/native-tts-engine.js';
import { buildQueue, fromVoiceId, isNeuralVoice, pickController, toVoiceId } from './lib/native-reader.js';
import { MAX_CLIP_MS, buildSpec, createExporter, estimateSpeechMs, exportErrorCopy, normalizeChapters, sentencesWithinLimit } from './lib/exporter.js';
import { createShelves } from './lib/collections.js';
import { createUpNext } from './lib/up-next.js';
import { blobToCoverDataUrl, pdfCoverDataUrl } from './lib/covers.js';
import { joinScans } from './lib/ocr.js';
import { ocrBookPages } from './lib/comic-ocr.js';
import { ArticleError, fetchArticle, hostOf } from './lib/article.js';
import { interpretShared, isPlayBooksShare, firstWords } from './lib/shared-input.js';
import { openFileBytes, DocumentError, typeLabel } from './lib/documents.js';
import { createHistory, progressOf } from './lib/history.js';
import { tidy, forgetItem } from './lib/tidy.js';
import { recentShortcuts, trimLabel } from './lib/shortcuts.js';
import { effectivePrefs, loadPrefs, updatePrefs } from './lib/prefs.js';
import { createDocCache } from './lib/doc-cache.js';
import { createFileStore } from './lib/file-store.js';
import { LAYOUT_VERSION } from '../../src/documents/layout-version.js';
import { buildPageMap, sectionJump, sectionStarts } from './lib/page-map.js';
import { createNotes } from './lib/notes.js';
import { exportBackup, importBackup } from './lib/backup.js';
import { guardNavigation, setExternalOpener } from './lib/links.js';
import { academicRules } from './lib/academic.js';
import { findInDocument } from './lib/search.js';
import { Clipboard } from '@capacitor/clipboard';
import { createUpdater } from './lib/updates.js';
import { createLibrary } from './ui/library.js';
import { createReader } from './ui/reader.js';
import { closeTop, hasSheet } from './ui/sheet.js';
import { closePopover } from './ui/popover.js';
import { openQueueSheet } from './ui/queue-sheet.js';
import { createHandoff, HANDOFF_SECONDS } from './ui/handoff.js';
import { createSettings, openTextView } from './ui/settings.js';
import { openAddSheet, openPlayBooksNotice, ACCEPT, BOOK_EXTENSIONS } from './ui/add-sheet.js';
import { openActionList } from './ui/action-list.js';
import { openContents, openBookContents, currentHeading } from './ui/contents.js';
import { openGoToPage } from './ui/goto-sheet.js';
import { openSearchSheet } from './ui/search-sheet.js';
import { openNotesSheet, openNoteEditor } from './ui/notes-sheet.js';
import { openQuickSheet } from './ui/quick-sheet.js';
import { buildPlaybackOptions } from './ui/playback-options.js';
import { createScreenKeeper, keepScreenWanted } from './lib/keep-screen.js';
import { toast } from './ui/toast.js';
import { slowVoiceMessage, supertonicDefault } from './lib/now-playing.js';
import { openVoicesSheet, SAMPLE_TEXT } from './ui/voices-sheet.js';
import { openProgressSheet } from './ui/progress-sheet.js';
import { openShareSheet, durationLabel, textWithSource } from './ui/share-sheet.js';
import { openShelfEditor, openShelfPicker, nextShelfColor } from './ui/shelf-sheets.js';
import { haptic } from './ui/controls.js';
import { pageChanged, skipsIn } from './lib/sound-cues.js';
import { skipLabel, skipTarget } from './lib/skip.js';
import { sound } from './lib/sound.js';
import { installFaultHandlers } from './lib/faults.js';
import { withTimeout } from './lib/timeout.js';
import { clearJournal, replayJournal, writeJournal } from './lib/position-journal.js';

// An error nobody caught gets one plain toast and the app carries on (lib/faults.js).
installFaultHandlers({ onFault: () => toast('Something went wrong, but Lector carried on.') });

const ShareIn = registerPlugin('ShareIn');
const FileIn = registerPlugin('FileIn'); // native only: a file shared from another app
const Updater = registerPlugin('Updater'); // native only: self-update from GitHub releases
const Reader = registerPlugin('Reader'); // native only: the reading service (natural voices, lock screen, screen off)
setExternalOpener((url) => ShareIn.openLink({ url })); // the one way a link leaves the app (http and https only)
guardNavigation();
const Exporter = registerPlugin('Exporter'); // native only: audio files, quote cards, quote videos, the share sheet
const native = Capacitor.isNativePlatform();
// The screen stays on while reading when the setting is on (the window flag lives in the Reader plugin).
const screenKeeper = createScreenKeeper((on) => Reader.keepScreenOn({ on }));
function syncScreen() {
  screenKeeper.set(keepScreenWanted({
    pref: prefs.keepScreenOn,
    native: controller.kind === 'native',
    reading: controller.state === STATES.PLAYING || controller.state === STATES.PREPARING,
    view,
    visible: document.visibilityState === 'visible',
  }));
}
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
const notes = createNotes();
const docCache = createDocCache();
const fileStore = createFileStore(); // the original PDFs, for Pages view
const shelves = createShelves(); // collections, tags and reading state
const upNext = createUpNext(); // the ordered reading list (ids), kept in localStorage
let exporter = createExporter(native ? Exporter : null);
const engine = new NativeTtsEngine(TextToSpeech); // lists the phone's voices, and reads in a browser preview
// The native reader on the phone; the per-sentence controller in a browser or if the plugin is missing.
const controller = pickController({ plugin: Reader, capacitor: Capacitor, fallback: () => new PlaybackController(engine) });
controller.setSpeed(prefs.speed);
controller.setParagraphPause(prefs.paragraphPauseMs);

let view = 'library';
let settingsReturn = 'library';
let currentId = null;
let currentItem = null; // {title, source, kind, url, notes, cover}
let currentVoice = '';
let finished = false;
let openToken = 0;
let recentPending = 0; // the token of a recent item that is still being opened (0 when none)
// A newer open ends the PDF parse an older one has running (its worker is killed), instead of letting it finish unseen.
let openAbort = null;
const newOpenSignal = () => { openAbort?.abort(); openAbort = new AbortController(); return openAbort.signal; };
const abortOpen = () => { openAbort?.abort(); openAbort = null; };
let retryFn = null;
let academic = false;
let keepAlive = false; // reading continues behind the Library (mini player)
let pageMap = buildPageMap(null); // which page each sentence is on (PDFs only)
let pagesFor = null; // the library item whose PDF or book the page view holds
let bookOpened = null; // lib/book.js openBook() result for the open book, while its pages are wanted
let bookWhere = null; // {fraction, label, current, total} from the book's pages
let libraryItems = []; // the last list the library showed

let activeRules = null; // the compiled rules the controller reads with, to spot what academic mode skips
const rebuildRules = () => loadRules(prefs, academic).then((r) => { activeRules = r; controller.setRules(r); });
rebuildRules();

if (controller.kind === 'native' && isNeuralVoice(prefs.voiceURI)) {
  currentVoice = prefs.voiceURI;
  controller.setVoice(currentVoice);
} else {
  engine.pickVoice(prefs.voiceURI).then((v) => {
    if (v) {
      currentVoice = v.uri;
      controller.setVoice(v.uri);
    }
  }).catch(() => {});
}
// Once, after the update that made Supertonic the default: move to it if it is already on the phone.
try {
  if (localStorage.getItem('lector-supertonic-default') !== '1') {
    localStorage.setItem('lector-supertonic-default', '1');
    preferSupertonic({ announce: true });
  }
} catch { /* no storage: leave the voice alone */ }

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
  onShelve: (ids) => openShelves(ids),
  onQueue: (ids, where) => queueItems(ids, where),
  onUnqueue: (id) => removeQueued(id),
  onSetState: (ids, state) => setItemsState(ids, state),
  onPlayShelf: (ids, name) => playShelf(ids, name),
  onOpenQueue: () => openQueue(),
  onNewShelf: () => newShelf(),
  onManageShelf: (id) => manageShelf(id),
});

const reader = createReader({
  onBack: () => showHome(),
  onQuick: () => openQuick(),
  onBuildOptions: (into, collapse) => buildOptions(into, collapse),
  onCover: (px) => surface.setCover(px),
  onMore: () => openOverflow(),
  onPlay: () => {
    if (finished) finished = false;
    // Pages turned away from the band: read from the top of the page on screen.
    if (reader.mode === 'book' && reader.book.away && !isActive()) {
      const at = reader.book.visibleSentence();
      if (at >= 0) { reader.book.resetAway(); reader.setAway(false); goTo(at); }
    }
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
  onSkip: (dir) => skipBy(dir),
  onReturn: () => (reader.mode === 'pages' ? reader.pages.returnToCurrent() : reader.mode === 'book' ? reader.book.returnToCurrent() : surface.returnToCurrent()),
  onRetry: () => retryFn?.(),
  onSeek: (i) => seekFromBar(i),
  previewFor: (i) => whereIs(i),
  loadBook: () => loadBookLib(),
  onBookTap: (i) => {
    controller.jumpTo(i);
    if (!isActive()) controller.play({ fromGesture: true });
  },
  onBookPress: (i) => { haptic(10); openSentenceActions(i); },
  onBookBlank: () => reader.setFocus(!reader.focus),
  onBookAway: (a) => reader.setAway(a),
  onBookWhere: (w) => { bookWhere = w; if (lastDetail) paintPosition(lastDetail); },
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
  openVoices: controller.kind === 'native' ? () => openVoices() : null,
  voiceLabel: () => voiceLabel(),
  onBack: () => closeSettings(),
  onClearRecent: () => confirmClear(),
  onBackup: () => backUp(),
  onRestore: (file) => restoreFrom(file),
  onLicences: () => openTextView('Licences', loadLicences),
});

const app = document.getElementById('app');
app.append(library.el, reader.el, settings.el);
// The card shown when an item ends and another is queued. It sits in the screen showing now, above its player bar.
const handoff = createHandoff({
  host: () => (view === 'reader' ? reader.el : library.el),
  anchor: () => (view === 'reader'
    ? reader.el.querySelector('.transport')
    : (library.el.querySelector('.mini:not([hidden])') ?? library.el.querySelector('.fab'))),
});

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
  // Library, Settings, sheets and the player follow the page colour: dark chrome whenever it is Night (chosen, or the phone is dark and "Follow the phone's dark mode" is on).
  const theme = p.background === 'night' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme);
  surface.applyPrefs(p);
  reader.applyPrefs(p);
  reader.pages.setNight(p.background === 'night');
  const look = READER.BACKGROUNDS[p.background] ?? {};
  reader.book.applyPrefs(p, p.background === 'night', { bg: look.bg, ink: look.ink });
  // The shared surface sets spacing from its multiplier; the phone's own letter spacing (em) wins.
  for (const k of ['--read-ls', '--read-ws']) reader.reading.style.setProperty(k, reader.el.style.getPropertyValue(k));
}
applyAllPrefs();
reader.setSkip(prefs.skipBy);
reader.setSpeed(controller.speed);
phoneDark.addEventListener?.('change', () => { if (prefs.followDark) applyAllPrefs(); });

function applyPrefsPatch(patch) {
  const before = prefs;
  prefs = updatePrefs(patch);
  applyAllPrefs();
  if ('skipBy' in patch) reader.setSkip(prefs.skipBy);
  if ('keepScreenOn' in patch) syncScreen();
  if ('paragraphPauseMs' in patch) controller.setParagraphPause(prefs.paragraphPauseMs);
  if ('keepThirtyDays' in patch) {
    tidyLibrary();
  }
  if (before.packs !== prefs.packs) rebuildRules();
  if (controller.doc && view === 'reader') requestAnimationFrame(() => surface.setSentence(controller.doc.sentences[controller.index]));
  return prefs;
}

function showView(next) {
  view = next;
  if (next !== 'reader') reader.collapsePanel({ instant: true });
  app.dataset.view = next;
  library.el.hidden = next !== 'library';
  reader.el.hidden = next !== 'reader';
  settings.el.hidden = next !== 'settings';
  paintMini();
  handoff.attach();
  syncScreen();
}

/** The only automatic removal: finished, unshelved, not in Up next, no notes, not opened for 30 days (lib/tidy.js). */
async function tidyLibrary() {
  try {
    const gone = await tidy({ history, notes, shelves, upNext, fileStore, docCache, days: prefs.keepThirtyDays ? 30 : Infinity });
    if (gone.length) refreshShelves();
  } catch { /* nothing is removed if it cannot be checked */ }
  return refreshLibrary();
}

async function refreshLibrary() {
  let items = [];
  try {
    items = await history.list();
    libraryItems = items;
    upNext.prune(new Set(items.map((i) => i.id))); // an item that is gone leaves Up next too
    library.refresh(items, { sort: prefs.librarySort });
  } catch {
    libraryItems = [];
    library.refresh([]);
  }
  refreshShelves();
  paintUpNext();
  paintMini();
  syncShortcuts(items);
}

// ---- Up next ------------------------------------------------------------------------------------
/** Shows the list in the Library, and tells the native reader whether something follows the open item. */
function paintUpNext() {
  library.setUpNext(upNext.list(), controller.speed);
  queueUi?.refresh();
  syncChain();
}
function syncChain() {
  controller.setChain?.(Boolean(currentId && upNext.nextAfter(currentId)));
}
/** Adds items to the front ("Play next") or the end of Up next. Returns how many were added. */
function queueItems(ids, where = 'end') {
  const fresh = ids.filter((id) => !upNext.has(id));
  const moved = where === 'next' ? ids.filter((id) => upNext.has(id)) : [];
  const list = [...fresh, ...moved];
  if (!list.length) return toast('Already in Up next.');
  if (where === 'next') upNext.insertManyNext(list);
  else for (const id of fresh) upNext.addEnd(id);
  paintUpNext();
  toast(list.length === 1 ? 'Added to Up next.' : `Added ${list.length} items to Up next.`, { label: 'View', onAction: () => openQueue() });
}
function toggleQueued(id) {
  if (upNext.has(id)) removeQueued(id);
  else queueItems([id], 'end');
}
/** Takes one item out of Up next. Undo puts it back in its place. */
function removeQueued(id) {
  const at = upNext.list().indexOf(id);
  if (at < 0) return;
  upNext.remove(id);
  paintUpNext();
  toast('Removed from Up next.', { label: 'Undo', onAction: () => { upNext.insertAt(id, at); paintUpNext(); } });
}
function clearQueue() {
  const before = upNext.list();
  if (!before.length) return;
  upNext.set([]);
  paintUpNext();
  toast('Up next cleared.', { label: 'Undo', onAction: () => { upNext.set(before); paintUpNext(); } });
}

let queueUi = null;
/** The Up next sheet: what is reading now, then the list to drag, swipe and tap. */
function openQueue() {
  if (queueUi) return;
  const byId = () => new Map(libraryItems.map((i) => [i.id, i]));
  const ui = openQueueSheet({
    snapshot: () => {
      const m = byId();
      const now = currentId ? m.get(currentId) ?? (currentItem ? { id: currentId, ...currentItem } : null) : null;
      return {
        rows: upNext.list().map((id) => m.get(id)).filter(Boolean),
        now: now && controller.doc ? now : null,
        playing: controller.state === STATES.PLAYING || controller.state === STATES.PREPARING,
        rate: controller.speed,
      };
    },
    onPlay: (id) => { ui.close(); playQueued(id); },
    onShowNow: () => { ui.close(); showReader(); },
    onReorder: (from, to) => { upNext.reorder(from, to); library.setUpNext(upNext.list(), controller.speed); },
    onRemove: (id) => removeQueued(id),
    onClear: () => clearQueue(),
    onClose: () => { queueUi = null; },
  });
  queueUi = ui;
}
/** Reads an item now. It leaves the list; whatever was playing is not added back. */
function playQueued(id) {
  handoff.hide(true);
  const item = libraryItems.find((i) => i.id === id);
  upNext.remove(id);
  paintUpNext();
  // The open item queued again is read once more, from the top.
  openRecent(id, { fromStart: id === currentId || (item?.progress ?? 0) >= 0.99 });
}

/**
 * A document has finished: read the next item in Up next, if there is one. The finished item leaves the
 * list. A card slides up with the next title and a play button in a five second ring; Cancel keeps the
 * list. It starts at once when the screen is off (nobody is looking, and timers there are slow). With
 * "Play Up next automatically" off, the card has no ring and waits for a tap.
 */
function advanceUpNext(finishedId) {
  handoff.hide(true);
  if (!finishedId) return;
  const nextId = upNext.nextAfter(finishedId);
  upNext.remove(finishedId);
  paintUpNext();
  if (!nextId) return;
  const nextItem = libraryItems.find((i) => i.id === nextId) ?? { id: nextId, title: 'Next item' };
  const go = () => { if (currentId === finishedId) playQueued(nextId); };
  if (document.hidden && prefs.upNextAuto !== false) return go();
  handoff.show({ item: nextItem, seconds: prefs.upNextAuto === false ? 0 : HANDOFF_SECONDS, onStart: go });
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
    abortOpen();
  }
  retryFn = null;
  reader.setStatus(null);
  closePages(); // page images go back to the phone while the Library is showing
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
  } else if (reader.mode === 'book' && !reader.book.isOpen) {
    setReadMode('book', { persist: false }).then((ok) => { if (!ok) setReadMode('text', { persist: false }); });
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
async function startReadingCore({ id, kind, url = '', title, source, blocks, notes: docNotes = null, position = 0, autoplay = true, cover = '', origin = '', academic: wantAcademic, pdf = null, view, author = '', book = null, opened = null, token = ++openToken }) {
  const doc = buildDocument(blocks, { title, source });
  if (!doc.sentences.length) return showError('no-text', null, token);
  const startAt = position >= doc.sentences.length - 1 ? 0 : position;
  try {
    id ??= await history.save({ kind, url, title, source, blocks, notes: docNotes, sentences: doc.sentences.length, cover, origin, pdf, author, book });
  } catch {
    id = null; // the page still reads if the recent list cannot be written
  }
  if (id) syncShortcuts();
  if (token !== openToken) return;
  clearSleep();
  keepAlive = false;
  currentId = id;
  handoff.hide(true);
  if (id && upNext.has(id)) { upNext.remove(id); paintUpNext(); } // an item leaves Up next when it starts
  syncChain();
  currentItem = { kind, url, title, source, notes: docNotes, cover, pdf, author, book };
  bookWhere = null;
  if (id) markReading(id, { title, author });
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
  closePages();
  bookOpened = opened;
  reader.setMode('text');
  reader.setAway(false);
  reader.setTicks(sectionStarts(doc));
  reader.setFocus(false);
  reader.setHeader(source || 'Pasted text', title);
  reader.setStatus(null);
  reader.setNotice(noticeFor(docNotes), scanAction(docNotes, pdf));
  // The lock screen shows the title, the author or site, and the cover when there is one.
  controller.setMeta?.({ title, subtitle: author || (kind === 'url' ? source : ''), artworkPath: cover });
  controller.setDocument(doc, startAt);
  reader.collapsePanel({ instant: true });
  showView('reader');
  reader.showPullHint();
  await surface.render(doc);
  if (token !== openToken) return;
  surface.setSentence(doc.sentences[controller.index]);
  paintMarks();
  if (pdf && (view ?? prefs.pdfView) === 'pages') {
    const ok = await setReadMode('pages', { persist: false });
    if (!ok && token === openToken) toast('Open the file again to see its pages.');
    if (token !== openToken) return;
  } else if (book?.sectionOf?.length && (view === 'book' || (view === undefined && prefs.pdfView === 'pages'))) {
    const ok = await setReadMode('book', { persist: false });
    if (!ok && token === openToken) toast('Open the book again to see its pages.');
    if (token !== openToken) return;
  }
  if (autoplay) controller.play({ fromGesture: false });
}

/**
 * Starts reading, and whatever goes wrong ends on a screen that works: a plain sentence and a way back, never a blank or
 * half-built reader. `token` names this open; a newer open makes it step aside quietly.
 */
async function startReading(o) {
  const token = o.token ?? ++openToken;
  try {
    return await startReadingCore({ ...o, token });
  } catch (e) {
    console.warn('[lector] could not start reading', e);
    showError('unreadable', null, token);
  }
}

/**
 * A saved PDF read by an older version of the reading engine is read again from its kept bytes, so
 * a better reading reaches documents already in the Library. The place is kept by finding the same
 * sentence in the new reading. Returns the updated item, or null to carry on with the saved one.
 */
async function rereadStalePdf(id, item, { fromStart = false, token = openToken } = {}) {
  const meta = item.pdf;
  if (item.kind !== 'document' || !meta?.key || meta.layout === LAYOUT_VERSION) return null;
  const bytes = await fileStore.get(meta.key).catch(() => null);
  if (!bytes) return null;
  let d;
  try {
    controller.stop();
    surface.clear();
    reader.setHeader(item.source || 'PDF', item.title);
    reader.setStatus({ kind: 'loading', title: 'Reading this PDF again with the improved reader…' });
    reader.setNotice('');
    showView('reader');
    watchOpen(token);
    d = await openFileBytes(bytes, { name: `${item.title || 'document'}.pdf`, mime: 'application/pdf', onProgress: () => watchOpen(token), signal: newOpenSignal() });
  } catch {
    return null;
  }
  if (token !== openToken) return null; // another open took over while this one was reading
  if (d?.kind !== 'pdf' || !d.blocks?.length) return null;
  d.layoutVersion = LAYOUT_VERSION;
  docCache.put(meta.key, d).catch(() => {});
  const was = buildDocument(item.blocks, { title: item.title, source: item.source }).sentences[item.position ?? 0]?.text;
  const next = buildDocument(d.blocks, { title: item.title, source: item.source });
  const found = was ? next.sentences.findIndex((x) => x.text === was) : -1;
  const position = fromStart ? 0 : found >= 0 ? found : Math.min(next.sentences.length - 1, Math.round(((item.position ?? 0) / Math.max(1, item.sentences ?? next.sentences.length)) * next.sentences.length));
  const hasNotes = (d.setAside && Object.values(d.setAside).some((x) => x > 0)) || d.scanPages?.length || d.ocrPages?.length || d.truncated;
  const notes = hasNotes ? { setAside: d.setAside, scanPages: d.scanPages, truncated: d.truncated, ...(d.ocrPages?.length ? { ocrPages: d.ocrPages } : {}) } : null;
  const pdf = { ...meta, pageSizes: d.pageSizes ?? meta.pageSizes ?? null, outline: d.outline ?? meta.outline ?? null, layout: LAYOUT_VERSION };
  const patch = { blocks: d.blocks, notes, sentences: next.sentences.length, position: Math.max(0, position), pdf };
  await history.patch(id, patch).catch(() => {});
  return { ...item, ...patch };
}

async function openRecent(id, { fromStart = false } = {}) {
  // The item that is already open (reading behind the Library) just comes back.
  // Not while another recent item is still on its way in: A then B (B being what was open before A) must end on B.
  if (id === currentId && controller.doc && !fromStart && recentPending !== openToken) return showReader();
  // Every open takes a number first. Two quick taps (A, then B) are settled by it: only the newest goes on.
  const token = ++openToken;
  recentPending = token;
  abortOpen();
  try {
    return await openRecentCore(id, { fromStart, token });
  } finally {
    if (recentPending === token) recentPending = 0;
  }
}

async function openRecentCore(id, { fromStart, token }) {
  let item = await history.get(id).catch(() => null);
  if (token !== openToken) return;
  if (!item) return refreshLibrary(); // gone (removed elsewhere, or aged out)
  if (!Array.isArray(item.blocks) || !item.blocks.length) {
    toast("Lector couldn't open that item. It may be damaged. You can remove it from the library.");
    return refreshLibrary();
  }
  item = (await rereadStalePdf(id, item, { fromStart, token })) ?? item;
  if (token !== openToken) return;
  startReading({ id, kind: item.kind, url: item.url, title: item.title, source: item.kind === 'text' ? '' : item.source, blocks: item.blocks, notes: item.notes, position: fromStart ? 0 : (item.position ?? 0), cover: item.cover, origin: item.origin, academic: typeof item.academic === 'boolean' ? item.academic : undefined, pdf: item.pdf ?? null, view: item.view, author: item.author ?? '', book: item.book ?? null, token });
  history.save({ kind: item.kind, url: item.url, title: item.title, source: item.source, blocks: item.blocks, notes: item.notes, sentences: item.sentences, cover: item.cover, origin: item.origin, pdf: item.pdf, author: item.author, book: item.book }).then(() => syncShortcuts()).catch(() => {});
}

const ERRORS = {
  'bad-url': ["That doesn't look like a web address Lector can open.", false],
  offline: ["Couldn't reach that page. Check your connection, or copy the text and paste it into Lector.", true],
  'not-html': ["That link isn't a web page Lector can read yet.", false],
  'too-big': ['That page is too big for Lector to read.', false],
  'no-text': ["Lector couldn't find any text on that page.", false],
  // documents
  scanned: ["This PDF is pictures of pages, not text. Reading scanned pages is part of the Android app.", false],
  drm: ["This book is protected by its publisher, so Lector can't read it. Nothing has changed: it still opens in the app you bought it from.", false],
  unsupported: ['Lector can read PDF, books (EPUB, Kindle, FB2, CBZ), Word (.docx) and text files.', false],
  'doc-too-big': ['That file is too big for Lector to read. The limit is 60 MB.', false],
  'doc-empty': ["Lector couldn't find any text in that file.", false],
  'no-words': ["Lector couldn't find any words in those pages.", false],
  unreadable: ["Lector couldn't open that file. It may be damaged.", false],
  password: ["This PDF is password-protected, so Lector can't open it.", false],
  slow: ['That is taking too long, so Lector stopped. Try again, or open a smaller file.', true],
};
const DOC_ERROR_KEY = { 'too-big': 'doc-too-big', 'no-text': 'doc-empty' };
function showError(code, detail, token) {
  if (token !== openToken) return;
  controller.stop();
  surface.clear();
  keepAlive = false;
  const [message, retry] = code === 'http' ? [`That page didn't open (error ${detail || 'unknown'}).`, true] : ERRORS[code] ?? ['Something went wrong opening that page.', true];
  // "Try again" only when there is something to try again with (a page address); a file is opened again from the Add sheet.
  reader.setStatus({ kind: 'error', message, retry: Boolean(retry && retryFn) });
  showView('reader');
}

// ---- a ceiling on every open ------------------------------------------------------------------------
// An open that goes quiet (no progress for this long) ends in a plain sentence. Progress re-arms it.
const OPEN_QUIET_MS = 90_000;
let openWatch = 0;
function watchOpen(token) {
  clearTimeout(openWatch);
  openWatch = setTimeout(() => {
    if (token === openToken && reader.loading) showError('slow', null, token);
  }, OPEN_QUIET_MS);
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
    const { blocks, truncated } = textBlocks(r.text);
    if (!blocks.length) return toast('There is no text to read there.');
    return startReading({ kind: 'text', title: r.title, source: '', blocks, ...(truncated ? { notes: { truncated: true } } : {}) });
  }
  const token = ++openToken;
  abortOpen();
  const site = hostOf(r.url);
  retryFn = () => openShared(input);
  controller.stop();
  keepAlive = false;
  surface.clear();
  reader.setHeader(site, r.title);
  reader.setStatus({ kind: 'loading', site });
  showView('reader');
  watchOpen(token);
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
    parts.push(`${scans.length === 1 ? 'Page' : 'Pages'} ${shown} ${scans.length === 1 ? 'is a scanned picture' : 'are scanned pictures'}${native ? ' and not read aloud yet.' : ' and can\u2019t be read here.'}`);
  }
  const ocr = n.ocrPages ?? [];
  if (ocr.length) parts.push(`${ocr.length === 1 ? 'One page was' : `${ocr.length} pages were`} read from a picture, so a few words may be off.`);
  if (n.truncated) parts.push('This document is very long, so only the first part is here.');
  return parts.join(' ');
}

/** Reads a file's bytes with the document reader (or the cache), then starts reading it. */
async function openDocumentBytes({ bytes, name, mime, cover = '', origin = '', token = ++openToken, legacy = false }) {
  if (!legacy && looksLikeBook(bytes, name, mime)) return openBookBytes({ bytes, name, mime, cover, origin, token });
  retryFn = null;
  controller.stop();
  keepAlive = false;
  surface.clear();
  reader.setHeader('Opening', name);
  reader.setStatus({ kind: 'loading', title: /\.pdf$/i.test(name) || /pdf/i.test(mime) ? 'Opening the PDF…' : 'Opening the document…' });
  reader.setNotice('');
  showView('reader');
  watchOpen(token);
  const signal = newOpenSignal();
  let last = 0;
  try {
    let key = null;
    let d = null;
    try {
      key = await docCache.keyFor(bytes);
      d = await docCache.get(key);
      // A PDF read before Pages view existed has no page shapes: read it again so it can show them.
      if (d?.kind === 'pdf' && !d.pageSizes) d = null;
      // A PDF read by an older reading engine is read again, so improvements reach files already opened.
      if (d?.kind === 'pdf' && d.layoutVersion !== LAYOUT_VERSION) d = null;
    } catch {
      /* the cache is a convenience; reading goes on without it */
    }
    if (token !== openToken) return;
    if (!d) {
      d = await openFileBytes(bytes, {
        name,
        mime,
        signal,
        onProgress: (page, total) => {
          const now = Date.now();
          if (token !== openToken || (page < total && now - last < 400)) return;
          last = now;
          watchOpen(token);
          reader.setLoadingTitle(`Reading page ${page} of ${total}…`);
        },
      });
      if (d?.kind === 'pdf') d.layoutVersion = LAYOUT_VERSION;
      if (key) docCache.put(key, d).catch(() => {});
    }
    if (token !== openToken) return;
    await presentParsed(d, { bytes, key, cover, origin, token });
  } catch (e) {
    if (isDocError(e) && e.code === 'scanned' && native && (/\.pdf$/i.test(name || '') || /pdf/i.test(mime || ''))) return offerScannedPdf({ bytes, name, token });
    if (isDocError(e)) showError(DOC_ERROR_KEY[e.code] ?? e.code, e.detail, token);
    else showError('unreadable', null, token);
  }
}

/** Both copies of DocumentError (the app's and the book loader's own build) look the same from outside. */
const isDocError = (e) => e instanceof DocumentError || e?.name === 'DocumentError';

/** A parsed document in hand: keep a PDF's bytes for Pages view, then start reading. */
async function presentParsed(d, { bytes, key, cover = '', origin = '', token }) {
  const label = d.pages ? `${typeLabel(d.kind)} · ${d.pages} ${d.pages === 1 ? 'page' : 'pages'}` : typeLabel(d.kind);
  const n = { setAside: d.setAside, scanPages: d.scanPages, truncated: d.truncated, ...(d.ocrPages?.length ? { ocrPages: d.ocrPages } : {}) };
  const hasNotes = (d.setAside && Object.values(d.setAside).some((x) => x > 0)) || d.scanPages?.length || d.ocrPages?.length || d.truncated;
  let pdf = null;
  if (d.kind === 'pdf' && key) {
    pdf = { key, pageSizes: d.pageSizes ?? null, outline: d.outline ?? null, layout: LAYOUT_VERSION };
    try {
      if (!(await fileStore.has(key))) await fileStore.put(key, bytes);
    } catch {
      /* without the bytes, Pages explains that the file needs opening again */
    }
    if (token !== openToken) return;
  }
  await startReading({ kind: 'document', title: d.title, source: label, blocks: d.blocks, notes: hasNotes ? n : null, cover, origin, pdf, token });
  // A PDF's first page becomes its cover, made in the background once it is open.
  if (pdf && !cover && token === openToken && currentId) makePdfCover(bytes, currentId);
}

async function makePdfCover(bytes, id) {
  try {
    const { loadPdf } = await importPdfPages();
    const c = await pdfCoverDataUrl(bytes, loadPdf);
    if (!c) return;
    await history.patch(id, { cover: c });
    if (currentId === id && currentItem) currentItem.cover = c;
    refreshLibrary();
  } catch { /* no cover is not an error */ }
}
/** The Pages view's renderer chunk (its own file in the build, so it is named by a variable). */
const importPdfPages = () => { const url = './pdf-pages.js'; return import(/* @vite-ignore */ url); };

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

// ---- books: EPUB, Kindle (DRM-free), FB2, comics -------------------------------------------------
// lib/book.js (foliate-js) is its own file in the build, loaded the first time a book is opened.
let bookLibP = null;
const loadBookLib = () => (bookLibP ??= (() => { const url = './book.js'; return import(/* @vite-ignore */ url); })().catch((e) => { bookLibP = null; throw e; }));

const BOOK_MIME = /epub|mobipocket|vnd\.amazon\.(ebook|mobi8)|fictionbook|comicbook|x-cbz/i;
const BOOK_LABEL = { epub: 'EPUB', mobi: 'Kindle book', fb2: 'FB2 book', cbz: 'Comic' };
/** A book Lector's foliate reader handles, by name or type. Word, PDF and text go the older way. */
function looksLikeBook(bytes, name = '', mime = '') {
  const ext = /\.(fb2\.zip|[a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (BOOK_EXTENSIONS.includes(ext) || ext === 'fb2.zip') return true;
  if (BOOK_MIME.test(mime || '')) return true;
  return false;
}
const titleFromName = (name) => String(name || 'Book').replace(/\.(fb2\.zip|[a-z0-9]{2,5})$/i, '').replace(/[_]+/g, ' ').trim() || 'Book';

/** Opens a book's bytes, reads it for the voice and makes its cover. Nothing is shown yet. */
async function prepareBook(bytes, name, mime, onProgress) {
  const lib = await loadBookLib();
  const opened = await lib.openBook(bytes, { name, mime });
  try {
    const { blocks, sectionOf, truncated } = await lib.bookBlocks(opened, { onProgress });
    const cover = await blobToCoverDataUrl(opened.cover);
    const key = await docCache.keyFor(bytes);
    return { opened, blocks, sectionOf, truncated, cover, key, bytes, kind: opened.kind, title: opened.title || titleFromName(name), author: opened.author || '', hasText: opened.hasText };
  } catch (e) {
    opened.destroy?.();
    throw e;
  }
}

/** The library item for a prepared book (not opened). Returns the item's id. */
async function saveBook(p, { origin = '' } = {}) {
  const doc = buildDocument(p.blocks, { title: p.title });
  const notes = p.truncated ? { truncated: true } : null;
  const book = { key: p.key, format: p.kind, sectionOf: p.sectionOf };
  try { await fileStore.put(p.key, p.bytes); } catch { /* without the file, Pages explains that it needs opening again */ }
  return history.save({ kind: 'document', title: p.title, source: BOOK_LABEL[p.kind] ?? 'Book', blocks: p.blocks, notes, sentences: doc.sentences.length, cover: p.cover, origin, author: p.author, book });
}

async function openBookBytes({ bytes, name, mime, cover = '', origin = '', token = ++openToken }) {
  retryFn = null;
  controller.stop();
  keepAlive = false;
  surface.clear();
  reader.setHeader('Opening', name);
  reader.setStatus({ kind: 'loading', title: 'Opening the book…' });
  reader.setNotice('');
  showView('reader');
  watchOpen(token);
  let last = 0;
  try {
    let p = await prepareBook(bytes, name, mime, (done, total) => {
      const now = Date.now();
      if (token !== openToken || (done < total && now - last < 400)) return;
      last = now;
      watchOpen(token);
      reader.setLoadingTitle(`Reading chapter ${Math.min(done + 1, total)} of ${total}…`);
    });
    if (token !== openToken) { p.opened.destroy?.(); return; }
    if (!p.blocks.length) {
      // A comic: pictures, no text. On the phone Lector can read the words in the pictures.
      if (!native) { p.opened.destroy?.(); return showError('no-words', null, token); }
      const r = await readComicWords(p, token);
      if (token !== openToken) { p.opened.destroy?.(); return; }
      if (!r) { p.opened.destroy?.(); return showHome(); }
      if (!r.blocks.length) { p.opened.destroy?.(); return showError('no-words', null, token); }
      p = { ...p, blocks: r.blocks, sectionOf: [], truncated: r.truncated, ocr: true };
    }
    const label = BOOK_LABEL[p.kind] ?? 'Book';
    const notes = p.truncated ? { truncated: true } : p.ocr ? { ocrPages: [1] } : null;
    try { await fileStore.put(p.key, bytes); } catch { /* Pages needs the file */ }
    await startReading({ kind: 'document', title: p.title, source: label, blocks: p.blocks, notes, cover: cover || p.cover, origin, author: p.author, book: { key: p.key, format: p.kind, sectionOf: p.sectionOf }, opened: p.opened, token });
  } catch (e) {
    // A book that foliate cannot make sense of may still open as a plain EPUB document.
    if (isDocError(e) && (e.code === 'unreadable' || e.code === 'unsupported') && /epub/i.test(`${name} ${mime}`)) return openDocumentBytes({ bytes, name, mime, cover, origin, token, legacy: true });
    if (isDocError(e)) showError(DOC_ERROR_KEY[e.code] ?? e.code, e.detail, token);
    else showError('unreadable', null, token);
  }
}

/** The Pages view of a book: needs the file (kept on the phone) and the map from sentences to chapters. */
async function openBookPages() {
  const doc = controller.doc;
  const meta = currentItem?.book;
  if (!doc || !meta?.key || !meta.sectionOf?.length) return false;
  if (reader.book.isOpen && pagesFor === currentId) return true;
  const id = currentId;
  const token = openToken;
  try {
    if (!bookOpened) {
      const bytes = await fileStore.get(meta.key).catch(() => null);
      if (!bytes) return false;
      const lib = await loadBookLib();
      bookOpened = await withTimeout(lib.openBook(bytes, { name: `book.${meta.format === 'mobi' ? 'mobi' : meta.format}` }), 30_000, 'The book', (late) => { try { late?.destroy?.(); } catch { /* gone */ } });
    }
    const p = shownPrefs();
    await withTimeout(reader.book.open({ opened: bookOpened, doc, sectionOf: meta.sectionOf, prefs: p, night: p.background === 'night', lamp: getComputedStyle(reader.el).getPropertyValue('--lamp').trim() || undefined }), 30_000, 'The book pages');
  } catch {
    reader.book.close();
    return false;
  }
  if (token !== openToken || id !== currentId) {
    reader.book.close();
    return false;
  }
  pagesFor = id;
  return true;
}

/** Gives back the page images and the book file the Pages views hold. */
function closePages() {
  reader.pages.close();
  reader.book.close();
  try { bookOpened?.destroy?.(); } catch { /* already gone */ }
  bookOpened = null;
  pagesFor = null;
}

/** A comic has no text. Asks, then reads the words in its pictures on the phone. Resolves {blocks, truncated} or null. */
async function readComicWords(p, token) {
  const pages = p.opened.sections.length;
  const go = await new Promise((resolve) => {
    let chosen = false;
    openActionList({
      title: 'Read the words in this comic',
      intro: `${p.title} is ${pages} ${pages === 1 ? 'picture' : 'pictures'}, so there is no text to read. Lector can find the words in the pictures on this phone and read them aloud. Nothing is sent anywhere. It can take a few minutes.`,
      items: [
        { label: `Read ${pages} ${pages === 1 ? 'page' : 'pages'}`, icon: 'camera', onSelect: () => { chosen = true; resolve(true); } },
        { label: 'Not now', onSelect: () => { chosen = true; resolve(false); } },
      ],
    });
    // Closing the sheet any other way means no.
    const watch = setInterval(() => { if (!hasSheet() && !chosen) { clearInterval(watch); resolve(false); } else if (chosen) clearInterval(watch); }, 300);
  });
  if (!go || token !== openToken) return null;
  const { recognize } = await import('./lib/ocr-native.js');
  const signal = { aborted: false };
  const prog = openProgressSheet({ title: 'Reading the comic', intro: 'Keep Lector open while this runs.', label: 'Getting the first page…', onCancel: () => { signal.aborted = true; } });
  try {
    const r = await ocrBookPages({
      sections: p.opened.sections,
      recognize,
      toBase64: imageToBase64,
      signal,
      onProgress: (done, total) => prog.set(total ? done / total : null, done < total ? `Page ${done + 1} of ${total}` : 'Finishing up…'),
    });
    if (r.cancelled) { prog.close(); toast('Cancelled.'); return null; }
    prog.close();
    if (r.failed.length && r.blocks.length) toast(`${r.failed.length} ${r.failed.length === 1 ? 'page' : 'pages'} could not be read.`);
    return r;
  } catch {
    prog.fail("Couldn't read those pages. Try again.");
    return null;
  }
}

/** A page picture (a blob address from the book reader) as base64 JPEG for the Ocr plugin, at most about 2400 px on a side. */
async function imageToBase64(src) {
  const blob = await (await fetch(src)).blob();
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const url = c.toDataURL('image/jpeg', 0.9);
  c.width = c.height = 1;
  return url.slice(url.indexOf(',') + 1);
}

// ---- scanned pages (PDF) and "Scan a page" -----------------------------------------------------------
/** The "Read scanned pages" button in the note above the text, for a PDF with picture pages. */
function scanAction(n, pdf) {
  if (!native || !pdf?.key || !n?.scanPages?.length) return null;
  return { label: 'Read scanned pages', onClick: () => promptScannedPages() };
}

function promptScannedPages() {
  const n = currentItem?.notes?.scanPages?.length ?? 0;
  if (!n) return;
  openActionList({
    title: 'Read scanned pages',
    intro: `${n} ${n === 1 ? 'page is' : 'pages are'} pictures of text. Lector can find the words on this phone and add them to what it reads. Nothing is sent anywhere. Each page takes a few seconds.`,
    items: [
      { icon: 'camera', label: `Read ${n} ${n === 1 ? 'page' : 'pages'}`, onSelect: () => readScannedInOpenPdf() },
      { label: 'Not now', onSelect: () => {} },
    ],
  });
}

async function readScannedInOpenPdf() {
  const meta = currentItem?.pdf;
  const doc = controller.doc;
  const id = currentId;
  if (!meta?.key || !doc || !id) return;
  const bytes = await fileStore.get(meta.key).catch(() => null);
  if (!bytes) return toast('Open the file again first, then try this.');
  const r = await runScanOcr({ bytes, doc: { blocks: doc.blocks, scanPages: currentItem.notes.scanPages ?? [], ocrPages: currentItem.notes.ocrPages ?? [] } });
  if (!r || id !== currentId) return;
  const merged = r.doc;
  if (!merged.ocrPages.length || merged.ocrPages.length === (currentItem.notes.ocrPages ?? []).length) return toast("Lector couldn't find words on those pages.");
  const notes = { ...(currentItem.notes ?? {}), scanPages: merged.scanPages, ocrPages: merged.ocrPages };
  if (!notes.scanPages.length) delete notes.scanPages;
  const next = buildDocument(merged.blocks, { title: currentItem.title, source: currentItem.source });
  // Carry on from the same words: the sentence that was current is found again in the longer text.
  const was = doc.sentences[controller.index]?.text;
  const at = Math.max(0, next.sentences.findIndex((x) => x.text === was));
  await history.patch(id, { blocks: merged.blocks, notes, sentences: next.sentences.length, position: at });
  const wasPages = reader.mode === 'pages';
  await startReading({ id, kind: currentItem.kind, url: currentItem.url, title: currentItem.title, source: currentItem.source, blocks: merged.blocks, notes, position: at, autoplay: false, cover: currentItem.cover, pdf: currentItem.pdf, view: wasPages ? 'pages' : 'text', author: currentItem.author ?? '' });
  sound.play('saved');
  toast(r.failed.length ? `Read ${merged.ocrPages.length} pages. ${r.failed.length} could not be read.` : 'Scanned pages are ready to read.');
}

/** Runs the recognizer over a PDF's picture pages with a progress sheet. Resolves {doc, failed} or null (cancelled or failed). */
async function runScanOcr({ bytes, doc }) {
  const signal = { aborted: false };
  const prog = openProgressSheet({ title: 'Reading scanned pages', intro: 'Keep Lector open while this runs. The words are found on this phone.', label: 'Getting the first page…', onCancel: () => { signal.aborted = true; } });
  try {
    const [{ readScannedPages }, { loadPdf }] = await Promise.all([import('./lib/ocr-native.js'), importPdfPages()]);
    const r = await readScannedPages({ bytes, doc, loadPdf, signal, onProgress: (done, total, page) => prog.set(total ? done / total : null, done < total ? `Page ${page || done + 1}, ${done + 1} of ${total}` : 'Finishing up…') });
    if (r.cancelled) { prog.close(); toast('Cancelled.'); return null; }
    prog.close();
    return r;
  } catch {
    prog.fail("Couldn't read those pages. Try again.");
    return null;
  }
}

/** A PDF that is only pictures: offer to read it, instead of an error. */
async function offerScannedPdf({ bytes, name, token }) {
  const go = await new Promise((resolve) => {
    let chosen = false;
    openActionList({
      title: 'This PDF is pictures',
      intro: 'There is no text in it, only photographs or scans of pages. Lector can find the words on this phone and read them aloud. Nothing is sent anywhere. It takes a few seconds a page.',
      items: [
        { icon: 'camera', label: 'Read the scanned pages', onSelect: () => { chosen = true; resolve(true); } },
        { label: 'Not now', onSelect: () => { chosen = true; resolve(false); } },
      ],
    });
    const watch = setInterval(() => { if (!hasSheet() && !chosen) { clearInterval(watch); resolve(false); } else if (chosen) clearInterval(watch); }, 300);
  });
  if (token !== openToken) return;
  if (!go) return showHome();
  let sizes = [];
  let pages = 0;
  try {
    const { loadPdf } = await importPdfPages();
    const pdf = await loadPdf(bytes);
    pages = pdf.numPages;
    for (let n = 1; n <= pages; n++) sizes.push(await pdf.size(n));
    await pdf.destroy();
  } catch {
    return showError('unreadable', null, token);
  }
  const all = Array.from({ length: pages }, (_, i) => i + 1);
  const r = await runScanOcr({ bytes, doc: { blocks: [], scanPages: all } });
  if (token !== openToken) return;
  if (!r) return showHome();
  if (!r.doc.blocks.length) return showError('no-words', null, token);
  const key = await docCache.keyFor(bytes).catch(() => null);
  await presentParsed({ kind: 'pdf', title: titleFromName(name), blocks: r.doc.blocks, pages, pageSizes: sizes, outline: null, scanPages: r.doc.scanPages, ocrPages: r.doc.ocrPages, truncated: r.doc.truncated }, { bytes, key, token });
  sound.play('saved');
}

/** "Scan a page": photograph pages one after another, then read them. */
async function scanPages() {
  if (!native) return;
  const { scanAPage } = await import('./lib/ocr-native.js');
  const scans = [];
  const again = async () => {
    let one;
    try {
      one = await scanAPage();
    } catch {
      toast("Couldn't use the camera. Check that Lector may use it, in Android settings.");
      return;
    }
    if (!one) { if (scans.length) return choose(); return; } // cancelled
    if (!one.blocks.length) {
      toast("Lector couldn't find any words in that photo. Try again with more light, flat and square.");
      return scans.length ? choose() : again();
    }
    scans.push(one);
    choose();
  };
  const choose = () => openActionList({
    title: `${scans.length} ${scans.length === 1 ? 'page' : 'pages'} scanned`,
    intro: 'Scan the next page, or start reading what you have.',
    items: [
      { icon: 'play', label: 'Read aloud', onSelect: () => finishScans(scans) },
      { icon: 'camera', label: 'Scan another page', onSelect: () => again() },
      { label: 'Throw these away', danger: true, onSelect: () => { scans.length = 0; } },
    ],
  });
  again();
}

async function finishScans(scans) {
  const fin = joinScans(scans);
  if (!fin.blocks.length) return toast("Lector couldn't find any words.");
  const day = new Date().toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
  await startReading({ kind: 'text', title: `Scanned ${scans.length === 1 ? 'page' : 'pages'}, ${day}`, source: '', blocks: fin.blocks });
}

// ---- shelves and reading state ------------------------------------------------------------------
async function refreshShelves() {
  try {
    const [collections, records] = await Promise.all([shelves.collections(), shelves.list()]);
    library.setShelves({ collections, records });
  } catch { /* the library still shows without shelves */ }
}

/** Opening something for the first time moves it from Unread to Reading. Finished and Reading stay as they are. */
async function markReading(id, meta) {
  try {
    const r = await shelves.get(id);
    if (r.state !== 'unread') return;
    await shelves.setState(id, 'reading', meta);
    refreshShelves();
  } catch { /* a state that cannot be saved is not worth a message */ }
}

const metaOf = (id) => {
  const it = libraryItems.find((i) => i.id === id) ?? (id === currentId ? currentItem : null);
  return { title: it?.title ?? '', author: it?.author ?? '' };
};

async function openShelves(ids) {
  if (!ids?.length) return;
  const collections = await shelves.collections().catch(() => []);
  const recs = new Map();
  for (const id of ids) recs.set(id, await shelves.get(id).catch(() => ({ collections: [], state: 'unread' })));
  const states = new Set([...recs.values()].map((r) => r.state));
  // How many library items are on each shelf, shown beside its name.
  const counts = {};
  const recount = async () => {
    for (const k of Object.keys(counts)) delete counts[k];
    const live = new Set(libraryItems.map((i) => i.id));
    for (const r of await shelves.list().catch(() => [])) if (live.has(r.itemKey)) for (const c of r.collections) counts[c] = (counts[c] ?? 0) + 1;
  };
  await recount();
  openShelfPicker({
    count: ids.length,
    collections,
    countOf: (cid) => counts[cid] ?? 0,
    membership: (cid) => {
      const n = ids.filter((id) => recs.get(id).collections.includes(cid)).length;
      return n === ids.length ? 'all' : n ? 'some' : 'none';
    },
    state: states.size === 1 ? [...states][0] : null,
    onToggle: async (cid, on) => {
      for (const id of ids) recs.set(id, await (on ? shelves.addToCollection : shelves.removeFromCollection)(id, cid, metaOf(id)));
      await recount();
      refreshShelves();
    },
    onState: async (st) => {
      for (const id of ids) recs.set(id, await shelves.setState(id, st, metaOf(id)));
      refreshShelves();
    },
    // A new shelf made here is ticked for these items at once.
    onCreate: async (name) => {
      try {
        const c = await shelves.createCollection({ name, color: nextShelfColor(collections) });
        if (!collections.some((x) => x.id === c.id)) collections.push(c);
        for (const id of ids) recs.set(id, await shelves.addToCollection(id, c.id, metaOf(id)));
        await recount();
        refreshShelves();
        return c;
      } catch (e) {
        toast(e?.message || "Couldn't make that shelf.");
        return null;
      }
    },
  });
  library.clearSelection();
}

/** "Play all" on a shelf: its unfinished items go to the front of Up next in order, and the first one starts. */
function playShelf(ids, name) {
  const first = ids[0];
  if (!first) return;
  const before = upNext.list().filter((id) => id !== first);
  upNext.insertManyNext(ids);
  paintUpNext();
  playQueued(first);
  const more = ids.length - 1;
  toast(more ? `Playing ${name}. ${more} more in Up next.` : `Playing ${name}.`, {
    label: 'Undo',
    onAction: () => { upNext.set(before); paintUpNext(); },
  });
}

/** Marks items finished or not started. Undo puts each back to the state it had. */
async function setItemsState(ids, state) {
  const prev = new Map();
  for (const id of ids) prev.set(id, (await shelves.get(id).catch(() => null))?.state ?? 'unread');
  for (const id of ids) await shelves.setState(id, state, metaOf(id)).catch(() => {});
  refreshShelves();
  toast(state === 'finished' ? 'Marked as finished.' : 'Marked as not started.', {
    label: 'Undo',
    onAction: async () => {
      for (const [id, st] of prev) await shelves.setState(id, st, metaOf(id)).catch(() => {});
      refreshShelves();
    },
  });
}

function newShelf(after) {
  openShelfEditor({
    title: 'New shelf',
    confirm: 'Make shelf',
    onSave: async (name, color) => {
      try {
        await shelves.createCollection({ name, color });
        await refreshShelves();
        after?.();
      } catch (e) {
        toast(e?.message || "Couldn't make that shelf.");
      }
    },
  });
}

async function manageShelf(id) {
  const c = (await shelves.collections().catch(() => [])).find((x) => x.id === id);
  if (!c) return;
  openShelfEditor({
    title: 'Edit shelf',
    name: c.name,
    color: c.color,
    onSave: async (name, color) => { await shelves.updateCollection(id, { name, color }).catch(() => {}); refreshShelves(); },
    onDelete: async () => { await shelves.deleteCollection(id).catch(() => {}); refreshShelves(); toast('Shelf deleted. The books are still in your library.'); },
  });
}

// ---- voices ---------------------------------------------------------------------------------------
/** Switches the voice (live, if reading) and remembers it. `id` is a native voice id such as "neural:..." or "system:default". */
/**
 * Supertonic is the default natural voice: switches to it when it is on the phone and the current voice is
 * the phone default or a slow one (see supertonicDefault). `announce` says so in a toast.
 */
async function preferSupertonic({ announce = false } = {}) {
  if (controller.kind !== 'native') return;
  const list = await Promise.resolve(controller.voices?.()).catch(() => []);
  const id = supertonicDefault(list, controller.voiceId);
  if (!id) return;
  chooseVoice(id);
  const name = String(list.find((v) => v.id === id)?.name ?? 'Ava').replace(/\s*\(.*\)\s*$/, '');
  if (announce) toast(`Reading with ${name}, a Supertonic voice. You can change it in Voices.`);
}

function chooseVoice(id) {
  const uri = fromVoiceId(id);
  currentVoice = uri;
  prefs = updatePrefs({ voiceURI: uri });
  controller.setVoice(uri);
  settings.refreshVoice();
}

function openVoices() {
  if (controller.kind !== 'native') return;
  openVoicesSheet({
    controller,
    getVoiceId: () => controller.voiceId,
    onSelect: (id) => chooseVoice(id),
    onSample: (id) => controller.sample(SAMPLE_TEXT, id),
    onChanged: () => { settings.refreshVoice(); preferSupertonic({ announce: true }); },
    say: () => {},
  });
}

async function voiceLabel() {
  if (controller.kind !== 'native') return '';
  const id = controller.voiceId;
  if (!id || id === 'system:default') return 'Phone default';
  try {
    const v = (await controller.voices()).find((x) => x.id === id);
    return v?.name || (isNeuralVoice(id) ? 'Natural voice' : 'Phone voice');
  } catch {
    return '';
  }
}

// ---- sharing a passage, and the audiobook --------------------------------------------------------------
/** Runs a long export behind a progress sheet with Cancel. Resolves the job's result, or null if it was cancelled or failed. */
async function runExport({ title, intro, label }, job) {
  let cancelled = false;
  const prog = openProgressSheet({ title, intro, label, onCancel: () => { cancelled = true; quiet(() => exporter.cancel()); } });
  try {
    const r = await job(prog);
    if (cancelled) { prog.close(); toast('Cancelled.'); return null; }
    prog.close();
    return r;
  } catch (e) {
    if (cancelled || e?.code === 'cancelled') { prog.close(); toast('Cancelled.'); return null; }
    sound.play('error');
    prog.fail(exportErrorCopy(e));
    return null;
  }
}

const spokenOf = (sentences) => sentences.map((s) => ({ text: applyPronunciations(s.text, activeRules).text }));
const exportVoice = () => controller.voiceId ?? toVoiceId(currentVoice || prefs.voiceURI);
const pageLabel = (i) => (pageMap.pageOfSentence[i] ? String(pageMap.pageOfSentence[i]) : '');

function openShare(start, end = start) {
  const doc = controller.doc;
  if (!doc) return;
  openShareSheet({
    sentences: doc.sentences,
    start,
    end,
    title: currentItem?.title ?? '',
    author: currentItem?.author ?? '',
    source: currentItem?.kind === 'url' ? currentItem.source ?? '' : '',
    pageOf: pageLabel,
    exportsOn: exporter.supported,
    rate: controller.speed,
    onMake: (kind, o) => makeShare(kind, o),
  });
}

async function makeShare(kind, { start, end, template, aspect }) {
  const doc = controller.doc;
  if (!doc) return;
  const chosen = doc.sentences.slice(start, end + 1);
  const meta = { title: currentItem?.title ?? '', author: currentItem?.author ?? '', source: currentItem?.kind === 'url' ? currentItem.source ?? '' : '', page: pageLabel(start) };
  const quote = chosen.map((x) => x.text).join(' ');
  if (kind === 'text') {
    const text = textWithSource(quote, meta);
    try {
      if (exporter.supported) await exporter.share({ text, title: meta.title });
      else if (navigator.share) await navigator.share({ text, title: meta.title });
      else await copyText(text);
      sound.play('saved');
    } catch (e) {
      if (e?.name !== 'AbortError') toast("Couldn't share that.");
    }
    return;
  }
  if (!exporter.supported) return toast('Cards, audio and video are made on the phone. They work in the Android app.');
  if (kind === 'card') {
    const r = await runExport({ title: 'Making the card', intro: '', label: 'Drawing…' }, async () => {
      const spec = { template, aspect, quote, ...meta };
      const c = await exporter.card(spec);
      return c;
    });
    if (!r) return;
    sound.play('saved');
    await exporter.share({ paths: [r.path], title: meta.title }).catch(() => {});
    return;
  }
  const keep = sentencesWithinLimit(chosen, { rate: controller.speed });
  const used = chosen.slice(0, Math.max(1, keep));
  if (used.length < chosen.length) toast(`Trimmed to ${used.length} ${used.length === 1 ? 'sentence' : 'sentences'}, about 90 seconds.`);
  const r = await runExport(
    { title: kind === 'audio' ? 'Making the audio clip' : 'Making the video', intro: 'Keep Lector open while this runs.', label: 'Reading the passage aloud…' },
    async (prog) => {
      const a = await exporter.audio({
        sentences: spokenOf(used),
        voiceId: exportVoice(),
        rate: controller.speed,
        title: meta.title || 'Lector clip',
        onProgress: (f) => prog.set(kind === 'video' ? f * 0.4 : f, kind === 'video' ? 'Reading the passage aloud…' : 'Reading aloud…'),
      });
      if (kind === 'audio') return { path: a.path, mime: 'audio/mp4' };
      const built = buildSpec({ sentences: used, timings: a.timings, template, aspect, ...meta });
      if (!built.ok) throw Object.assign(new Error(built.errors[0]), { code: 'bad-spec' });
      prog.set(0.4, 'Drawing the video…');
      const v = await exporter.video({ spec: built.spec, audioPath: a.path, timings: a.timings, onProgress: (f) => prog.set(0.4 + f * 0.6, 'Drawing the video…') });
      return { path: v.path, mime: 'video/mp4' };
    },
  );
  if (!r) return;
  sound.play('saved');
  await exporter.share({ paths: [r.path], mime: r.mime, title: meta.title }).catch(() => {});
}

/** The whole open document as one audio file, with a chapter for each heading. */
function exportAudiobook() {
  const doc = controller.doc;
  if (!doc || !exporter.supported) return;
  const ms = estimateSpeechMs(doc.sentences.map((x) => x.text).join(' '), controller.speed);
  openActionList({
    title: 'Export as audiobook',
    intro: `${currentItem?.title ?? 'This text'} will be read aloud into one audio file, about ${durationLabel(ms)} long. It uses the voice and speed you have now. Keep Lector open while it runs. This can take a while.`,
    items: [
      { icon: 'voice', label: 'Make the audiobook', onSelect: () => runAudiobook(doc) },
      { label: 'Not now', onSelect: () => {} },
    ],
  });
}

async function runAudiobook(doc) {
  const queue = buildQueue(doc, activeRules).sentences;
  const chapters = (doc.headings ?? []).map((x) => ({ sentence: x.sentenceIndex, title: x.text }));
  const title = currentItem?.title || 'Lector audiobook';
  const r = await runExport(
    { title: 'Making the audiobook', intro: 'Keep Lector open while this runs. You can cancel any time.', label: 'Starting…' },
    (prog) => exporter.audio({
      sentences: queue,
      voiceId: exportVoice(),
      rate: controller.speed,
      title,
      chapters,
      onProgress: (f) => prog.set(f, `${Math.round(f * 100)}% read aloud`),
    }),
  );
  if (!r) return;
  sound.play('saved');
  toast('The audiobook is ready.');
  await exporter.share({ paths: [r.path], mime: 'audio/mp4', title }).catch(() => {});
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
  const n = controller.doc?.sentences.length ?? 0;
  if (currentItem?.book && !pageMap.known) return [n > 1 ? `${Math.round((i / (n - 1)) * 100)}%` : '', head].filter(Boolean).join(' \u00b7 ');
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
  const { index, total } = lastDetail;
  const id = currentId;
  writeJournal(id, index, total); // the place is on disk at once, whatever happens to the Library write
  history.setPosition(id, index, total).then(() => clearJournal(id, index)).catch(() => {});
}
function savePositionSoon() {
  if (saveTimer) return;
  const wait = Math.max(0, 2000 - (Date.now() - lastSaved));
  saveTimer = setTimeout(flushPosition, wait);
}

controller.on('position', (d) => {
  lastDetail = d;
  if (currentId && d.total) writeJournal(currentId, d.index, d.total);
  finished = false;
  paintTransport();
  paintPosition(d);
  surface.setSentence(d.sentence);
  if (reader.mode === 'pages') reader.pages.setSentence(d.sentence, d.index);
  else if (reader.mode === 'book') reader.book.setSentence(d.sentence, d.index);
  if (currentId) savePositionSoon();
  if (sleep?.section !== undefined && d.index >= sleep.section) {
    pauseSoftly();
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
/** The sleep timer: the voice fades out over a few seconds where the reader can do that. */
const pauseSoftly = () => (typeof controller.fadeOutAndPause === 'function' ? controller.fadeOutAndPause(4000) : controller.pause());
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
  // The native reader is a foreground service that keeps the phone reading with the screen off.
  if (controller.kind !== 'native') quiet(() => (on ? KeepAwake.keepAwake() : KeepAwake.allowSleep()));
  syncScreen();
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
  if (currentId) shelves.setState(currentId, 'finished', { title: currentItem?.title, author: currentItem?.author }).then(refreshShelves).catch(() => {});
  reader.announce('Finished reading.');
  paintMini();
  advanceUpNext(currentId);
});
controller.on('needs-gesture', () => toast('Tap play to start.'));
// A natural voice that cannot keep up gets one toast per voice per app session.
const slowToasted = new Set();
controller.on('voice-status', (e) => {
  if (!e?.slow || !e.voiceId || slowToasted.has(e.voiceId)) return;
  slowToasted.add(e.voiceId);
  Promise.resolve(controller.voices?.()).catch(() => []).then((list) => toast(slowVoiceMessage(list, e.voiceId)));
});
controller.on('sample-error', () => toast("Couldn't play a sample. Check that the voice is downloaded."));
controller.on('error', ({ code }) => {
  sound.play('error');
  if (code === 'not-installed') {
    // The voice's files are gone (removed, or the phone was cleaned). The phone's own voice takes over.
    currentVoice = '';
    prefs = updatePrefs({ voiceURI: '' });
    controller.setVoice('');
    settings.refreshVoice();
    return toast("That voice isn't on this phone any more. Lector switched to the phone's voice.");
  }
  if (code === 'synthesis-failed') return toast("The voice couldn't read that sentence. Try another voice.");
  if (code === 'focus') return toast('Another app is playing sound. Tap play to carry on.');
  if (code === 'empty') return toast('There is nothing to read here.');
  if (code === 'stalled') return toast('The voice stopped answering. Tap play to start it again.');
  toast(code === 'voice-unavailable' ? 'No voice is available. Install one in Android Settings, then come back.' : "Couldn't read aloud just now. Try again.");
});

// ---- skip back and forward ------------------------------------------------------------------------
// How long the current sentence has been heard, so "back" can restart a long sentence you are well into.
let heardMs = 0;
let heardSince = 0;
const heardNow = () => heardMs + (heardSince ? Date.now() - heardSince : 0);
controller.on('position', () => { heardMs = 0; heardSince = controller.state === STATES.PLAYING ? Date.now() : 0; });
controller.on('state', (s) => {
  if (s === STATES.PLAYING) { if (!heardSince) heardSince = Date.now(); } else if (heardSince) { heardMs += Date.now() - heardSince; heardSince = 0; }
});

/** Skips by the setting in Settings (5 or 10 seconds, or 2 sentences). direction is -1 or 1. */
function skipBy(direction) {
  const doc = controller.doc;
  if (!doc?.sentences.length) return;
  const to = skipTarget(doc.sentences, controller.index, direction, prefs.skipBy, { rate: controller.speed, elapsedMs: heardNow() });
  goTo(to);
  announceSkip(direction);
}
function announceSkip(direction) {
  try { reader.announce(`${skipLabel(prefs.skipBy, direction)}. Now at sentence ${controller.index + 1}.`); } catch { /* announcing never breaks reading */ }
}
// Lock screen, headphones and car controls: the phone reader asks, and the same helper answers.
controller.on('skip', ({ direction }) => skipBy(direction));

/** Moves to a sentence and brings it into view, whether or not it is playing. */
/** A move made on the progress bar. A big jump can be undone, so a slip of the finger never loses the place. */
function seekFromBar(i) {
  const from = controller.index ?? 0;
  goTo(i);
  const n = controller.doc?.sentences.length ?? 0;
  if (Math.abs(i - from) >= Math.max(5, Math.round(n * 0.01))) {
    toast(`Moved to ${whereIs(i) || `sentence ${i + 1}`}.`, { label: 'Undo', onAction: () => goTo(from), ms: 8000 });
  }
}

function goTo(i) {
  const doc = controller.doc;
  if (!doc) return;
  const at = Math.min(doc.sentences.length - 1, Math.max(0, i));
  controller.jumpTo(at);
  surface.setSentence(doc.sentences[at]);
  if (reader.mode === 'pages') {
    reader.pages.setSentence(doc.sentences[at], at, { autoscroll: false });
    reader.pages.returnToCurrent();
  } else if (reader.mode === 'book') {
    reader.book.setSentence(doc.sentences[at], at, { autoscroll: false });
    reader.book.returnToCurrent();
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
/** A book whose own pages can be shown (it has the file and the sentence to chapter map). */
const isBookItem = () => Boolean(currentItem?.book?.sectionOf?.length);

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
    reader.pages.close(); // a half-open page view would otherwise count as open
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
  } else if (mode === 'book') {
    if (!(await openBookPages())) return false;
    reader.book.resetAway();
    reader.setAway(false);
    reader.setMode('book');
    // Foliate shows nothing until it is sent somewhere: go to the page the voice is on.
    reader.book.setSentence(doc.sentences[controller.index], controller.index, { autoscroll: false });
    await reader.book.returnToCurrent();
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
      { icon: 'share', label: 'Share as card, audio or video', onSelect: () => openShare(i) },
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
      reader.mode === 'book' && reader.book.toc.length
        ? { icon: 'list', label: 'Contents', onSelect: () => openBookContents({ toc: reader.book.toc, now: '', onGo: async (href) => { const i = await reader.book.goToHref(href); if (i >= 0) goTo(i); } }) }
        : { icon: 'list', label: 'Contents', onSelect: () => openContents({ doc, index: controller.index, pageMap, onJump: (i) => goTo(i) }) },
      pageMap.maxPage > 1 && pageMap.known ? { icon: 'file', label: 'Go to page', onSelect: () => openGoToPage({ pages: pageMap.maxPage, page: pageMap.pageOfSentence[controller.index] || 1, onGo: goToPage }) } : null,
      reader.mode === 'book' ? { icon: 'file', label: 'Go to location', onSelect: () => {
        const total = bookWhere?.total > 1 ? bookWhere.total : 100;
        openGoToPage({ title: 'Go to location', noun: 'place', pages: total, page: Math.max(1, Math.round((bookWhere?.fraction ?? 0) * total)) || 1, onGo: async (n) => { const i = await reader.book.goToFraction((n - 1) / Math.max(1, total - 1)); if (i >= 0) goTo(i); } });
      } } : null,
      { icon: 'bookmark', label: 'Bookmarks and highlights', onSelect: () => openNotes() },
      { icon: 'search', label: 'Search in text', onSelect: () => openSearchSheet({ find: (q) => findInDocument(doc, q), onJump: goTo }) },
      { icon: 'bookmark', label: 'Add bookmark', onSelect: () => addBookmark() },
      { icon: 'share', label: 'Share a passage', detail: 'A card, an audio clip, a video, or the text with its source.', onSelect: () => openShare(controller.index) },
      currentId ? { icon: 'shelf', label: 'Add to shelf', onSelect: () => openShelves([currentId]) } : null,
      ...(currentId ? [
        { icon: 'playNext', label: 'Play next', detail: 'Reads this again right after it ends.', onSelect: () => queueItems([currentId], 'next') },
        upNext.has(currentId)
          ? { icon: 'x', label: 'Remove from Up next', onSelect: () => removeQueued(currentId) }
          : { icon: 'listEnd', label: 'Add to end of Up next', onSelect: () => queueItems([currentId], 'end') },
      ] : []),
      { icon: 'queue', label: 'Show Up next', onSelect: () => openQueue() },
      exporter.supported ? { icon: 'voice', label: 'Export as audiobook', detail: 'One audio file, with chapters.', onSelect: () => exportAudiobook() } : null,
      controller.kind === 'native' ? { icon: 'voice', label: 'Voice', onSelect: () => openVoices() } : null,
      { icon: 'timer', label: 'Sleep timer', detail: sleep ? (sleep.section !== undefined ? 'Pauses at the end of the section.' : 'Running.') : 'Off', onSelect: () => openSleep() },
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
    onShare: (sentence) => openShare(sentence),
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
    view: isPdfItem() ? reader.mode : isBookItem() ? (reader.mode === 'book' ? 'pages' : 'text') : null,
    onView: (v) => setReadMode(!isPdfItem() && v === 'pages' ? 'book' : v),
  });
}

/** The playback options under the player bar: speed and voice, changed while reading. Null when nothing is open. */
let optionsOverride = null; // a test stands in for the phone's voices
function buildOptions(into, collapse) {
  if (!currentId || !controller.doc) return null;
  const native = controller.kind === 'native';
  return buildPlaybackOptions(into, {
    speed: controller.speed,
    collapse,
    onSpeed: (v) => setSpeed(v),
    voices: native ? () => controller.voices() : null,
    getVoiceId: () => controller.voiceId,
    onVoice: (id) => chooseVoice(id),
    onMoreVoices: () => openVoices(),
    isPlaying: () => controller.state === STATES.PLAYING || controller.state === STATES.PREPARING,
    onVoiceStatus: native ? (fn) => controller.on('voice-status', fn) : null,
    keepScreenOn: prefs.keepScreenOn,
    onKeepScreenOn: native ? (on) => applyPrefsPatch({ keepScreenOn: on }) : null,
    sleepLabel: sleep ? (sleep.section !== undefined ? 'End of section' : 'Running') : 'Off',
    onSleep: () => openSleep(),
    ...optionsOverride,
  });
}

// ---- sleep timer --------------------------------------------------------------------------------
let sleep = null; // {until} or {section}
let sleepTimer = 0;
let sleepTick = 0;
let sleepDue = () => {}; // fires a timed sleep that is overdue: timers can be held while the screen is off, the clock is not
function clearSleep() {
  sleep = null;
  sleepDue = () => {};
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
  const finish = () => {
    pauseSoftly();
    clearSleep();
    sound.play('sleep');
    toast('Sleep timer finished.');
  };
  sleepDue = () => { if (sleep?.until === until && Date.now() >= until) finish(); };
  sleepTick = setInterval(() => { if (Date.now() >= until) sleepDue(); else reader.setSleep(label()); }, 20_000);
  sleepTimer = setTimeout(finish, minutes * 60_000);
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
 * back out of the way so the user lands where they were.
 */
async function saveForLater(input) {
  if (!input.force && isPlayBooksShare(input)) return openPlayBooksNotice({ anywayLabel: 'Save the quote anyway', onAnyway: () => saveForLater({ ...input, force: true }) });
  const r = input.force && isPlayBooksShare(input) ? quoteOnly(input) : interpretShared(input);
  if (!r) return;
  const idle = view === 'library' && !(currentId && controller.doc);
  try {
    let entry;
    if (r.kind === 'text') {
      const { blocks, truncated } = textBlocks(r.text);
      if (!blocks.length) throw new ArticleError('no-text');
      entry = { kind: 'text', title: r.title, source: '', blocks, ...(truncated ? { notes: { truncated: true } } : {}) };
    } else {
      const a = await fetchArticle(r.url, CapacitorHttp);
      if (a.kind === 'pdf-bytes') {
        const d = await openFileBytes(a.bytes, { name: a.name, mime: 'application/pdf' });
        const label = d.pages ? `${typeLabel(d.kind)} · ${d.pages} ${d.pages === 1 ? 'page' : 'pages'}` : typeLabel(d.kind);
        entry = { kind: 'document', title: d.title, source: label, blocks: d.blocks };
        try {
          const key = await docCache.keyFor(a.bytes);
          if (d.kind === 'pdf' && (await fileStore.put(key, a.bytes))) entry.pdf = { key, pageSizes: d.pageSizes ?? null, outline: d.outline ?? null, layout: LAYOUT_VERSION };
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
    onScan: native ? () => scanPages() : null,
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
      abortOpen();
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
    onExpire: () => {
      for (const it of gone) forgetItem(it, { notes, shelves, upNext, fileStore, docCache }).catch(() => {});
      refreshShelves();
    },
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
          const all = items.map((i) => i.id);
          if (currentId) { keepAlive = false; controller.stop(); currentId = null; closePages(); }
          const full = await Promise.all(all.map((id) => history.get(id).catch(() => null)));
          await history.clear();
          for (const it of full) if (it) await forgetItem(it, { notes, shelves, upNext, fileStore, docCache }).catch(() => {});
          fileStore.clear().catch(() => {});
          docCache.clear().catch(() => {});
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
    const name = `lector-backup-${new Date().toISOString().slice(0, 10)}.json`;
    if (native && exporter.supported) {
      // The phone's web view ignores <a download>, so the file is written natively (Downloads, or the share sheet on older Android).
      const r = await exporter.saveFile({ name, text: await blob.text() });
      settings.say(r.where === 'downloads' ? `Backup saved to Downloads as ${r.name}.` : 'Choose where to save your backup.');
      return;
    }
    const a = h('a', { attrs: { href: URL.createObjectURL(blob), download: name } });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    settings.say('Backup saved to your downloads.');
  } catch {
    settings.say("Couldn't save the backup. Nothing was changed.");
  }
}
async function restoreFrom(file) {
  try {
    const r = await importBackup(file);
    prefs = loadPrefs();
    applyAllPrefs();
    controller.setSpeed(prefs.speed);
    controller.setParagraphPause(prefs.paragraphPauseMs);
    reader.setSpeed(controller.speed);
    rebuildRules();
    await refreshLibrary();
    settings.open();
    const added = r?.history?.added ?? 0;
    const skipped = r?.history?.skipped ?? 0;
    const left = skipped ? ` ${skipped} ${skipped === 1 ? 'item' : 'items'} could not be read and ${skipped === 1 ? 'was' : 'were'} left out.` : '';
    settings.say((added ? `Restored. ${added} ${added === 1 ? 'item' : 'items'} added to your library.` : 'Restored. Your settings and notes are back.') + left);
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
  controller.stopSample?.();
  showView(settingsReturn === 'reader' && currentId ? 'reader' : 'library');
}

let previewing = false;
function previewVoice(uri) {
  if (controller.kind === 'native' && typeof controller.sample === 'function') {
    controller.sample(SAMPLE_TEXT, uri || currentVoice).catch(() => toast("Couldn't play a sample."));
    return;
  }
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
  if (closePopover()) return;
  if (closeTop()) return;
  if (view === 'reader' && reader.collapsePanel({ restoreFocus: true })) return;
  if (view === 'settings') return closeSettings();
  if (view === 'reader') {
    if (reader.focus) return reader.setFocus(false);
    return showHome();
  }
  if (library.handleBack()) return;
  quiet(() => App.exitApp()); // a browser preview has no app to close
}

/**
 * Escape (a keyboard on a tablet or in a browser) does what Back does for the top layer: a menu, a sheet, the open
 * player panel, then Settings. It never leaves the reader or closes the app. Sheets and menus that have focus
 * handle their own Escape first; this catches the case where focus is somewhere else.
 */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
  if (closePopover() || closeTop() || (view === 'reader' && reader.collapsePanel({ restoreFocus: true }))) {
    e.preventDefault();
  } else if (view === 'settings') {
    e.preventDefault();
    closeSettings();
  }
});

if (native) {
  quiet(() => ShareIn.addListener('shared', takeShared));
  quiet(() => ShareIn.addListener('action', takeShared));
  quiet(() => FileIn.addListener('file', (f) => handleFile(f)));
  quiet(() => App.addListener('resume', () => { sleepDue(); takeShared(); screenKeeper.reset(); syncScreen(); quiet(() => controller.resync?.()); }));
  quiet(() => App.addListener('backButton', goBack));
}
quiet(() => App.addListener('pause', () => { flushPosition(); syncScreen(); }));
document.addEventListener('visibilitychange', () => { sleepDue(); syncScreen(); });
window.addEventListener('pagehide', flushPosition);

showView('library');
// A place that was journalled but never reached the Library (the app was killed in between) is finished first.
tidyLibrary();
replayJournal(history).then((replayed) => replayed && refreshLibrary()).catch(() => {});
// Files whose library item has gone (aged out, or removed in another session) are let go at start-up.
quiet(async () => fileStore.keepOnly((await history.list()).flatMap((i) => [i.pdf?.key, i.book?.key]).filter(Boolean)));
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
    setSleep,
    openFile: (bytes, name, mime = '') => openDocumentBytes({ bytes, name, mime }),
    /** For screenshots: a parsed PDF (blocks with rects, pageSizes, outline) plus its original bytes. */
    openRecent,
    openParsed: async (d, bytes) => presentParsed(d, { bytes, key: await docCache.keyFor(bytes), token: ++openToken }),
    setReadMode,
    fileStore,
    action: handleAction,
    goBack,
    progressOf,
    /** Lets a test stand in for the phone's Exporter plugin (or pass null for none). */
    setExporter: (plugin) => { exporter = createExporter(plugin); },
    openShare,
    openVoicesWith: (c) => openVoicesSheet({ controller: c, getVoiceId: () => 'system:default', onSelect: () => {}, onSample: async () => {}, onChanged: () => {}, say: () => {} }),
    openShelves,
    newShelf,
    /** Lets a test stand in for the phone's voices and switches (or pass null). */
    setOptionsOverride: (o) => { optionsOverride = o; },
    reader,
    exportAudiobook,
    shelves,
    libraryItems: () => libraryItems,
    openBookPages,
  };
}
