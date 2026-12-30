// SPDX-License-Identifier: GPL-3.0-or-later
// Library: the home screen. A Continue card, one filter row (type, shelves, reading state), sort, search, swipe to
// remove, a three-dot menu on every item, long-press to select several, a + button for the Add sheet.
import { h } from '../../../src/shared/dom.js';
import { filterItems, searchItems, sortItems } from '../lib/history.js';
import { icon } from './icons.js';
import { haptic } from './controls.js';
import { createMiniPlayer } from './mini-player.js';
import { openPopover } from './popover.js';
import { itemTile, kindLabel } from './tile.js';
import { totalMinutes, formatListen, formatListenLong } from '../lib/listen-time.js';
import { itemMeta, progressSpoken } from '../lib/item-meta.js';
import { FIRST_RUN_STEPS, SAMPLE_TITLE } from '../lib/first-run.js';
import {
  STATE_CHOICES, stateLabel, loadSelection, saveSelection, normalizeSelection, pickScope, pickState, applyScope, applySelection,
  stateCounts, stateOfItem, fanItems, shelfStats, shelfSummary, itemsText, playAllIds, countLine,
} from '../lib/library-filter.js';

const DAY = 86_400_000;
export function relativeDay(ts, now = Date.now()) {
  const start = (t) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(ts)) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

const KIND_ICON = { document: 'file', url: 'globe', text: 'text' };
const VIEW_KEY = 'lector-library-view';
const readView = () => { try { return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list'; } catch { return 'list'; } };
/** A shelf colour as attributes: a named colour is styled by the stylesheet, a custom hex by a variable. */
const colorAttrs = (c) => (String(c).startsWith('#') ? { attrs: { style: `--shelf:${c}` } } : { data: { color: c } });
const EMPTY_FILTER = {
  papers: 'No papers yet. Share a page from Chrome, paste a link, or add a PDF.',
  books: 'No books yet. Tap Add to open an EPUB or a long PDF.',
};

/**
 * @param {{onOpen: (id: string) => void, onRemove: (ids: string[]) => void, onAdd: () => void, onSettings: () => void,
 *   onSort: (sort: string) => void, onMini: {onToggle: () => void, onOpen: () => void, onClose: () => void},
 *   onShelve?: (ids: string[]) => void, onNewShelf?: () => void, onManageShelf?: (id: string) => void,
 *   onPlayShelf?: (ids: string[], name: string) => void, onSetState?: (ids: string[], state: string) => void,
 *   onQueue?: (ids: string[], where: 'next' | 'end') => void, onUnqueue?: (id: string) => void, onOpenQueue?: () => void,
 *   onSample?: () => void, onPaste?: () => void, onFile?: () => void, onVoices?: () => void }} cb
 *   The empty Library (first run) shows the sample, paste, file and natural voices buttons it is given.
 *   The shelf callbacks are optional: without them the shelf chips and the Shelves view are not shown. The
 *   Up next callbacks are optional too: onQueue adds items to Up next (at the front or the end); onOpenQueue opens its list.
 */
export function createLibrary(cb) {
  let items = [];
  let sel = loadSelection(); // what is shown: { scope, shelf, state }, remembered between visits
  let sort = 'recent';
  let query = '';
  const selected = new Set();
  let selecting = false;
  let searching = false;
  let layout = readView(); // 'list' or 'grid' (covers)
  let shelves = { collections: [], byKey: new Map() };
  let shelvesKnown = false; // a remembered shelf is trusted until the shelves have loaded
  let fromOverview = false; // the open shelf was picked from the Shelves view, so Back returns there
  let upNext = []; // ids, in reading order
  let rate = 1; // the speech rate, for the time estimates

  // ---- top bars
  const searchBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Search your library' }, on: { click: () => openSearch() } }, icon('search', 24));
  const settingsBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Settings' }, on: { click: () => cb.onSettings() } }, icon('sliders', 24));
  const topBar = h('header', { class: 'bar' }, h('h1', { class: 'wordmark', text: 'Lector' }), h('div', { class: 'bar-actions' }, searchBtn, settingsBtn));

  const selCount = h('span', { class: 'sel-count', attrs: { 'aria-live': 'polite' } });
  const selBar = h('header', { class: 'bar sel-bar', attrs: { hidden: true } },
    h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Cancel selection' }, on: { click: () => endSelect() } }, icon('x', 24)),
    selCount,
    cb.onQueue ? h('button', { class: 'btn-text sel-shelve', attrs: { type: 'button', 'aria-haspopup': 'menu' }, on: { click: (e) => openQueueMenu(e.currentTarget) } }, icon('queue', 20), h('span', { text: 'Up next' })) : null,
    cb.onShelve ? h('button', { class: 'btn-text sel-shelve', attrs: { type: 'button' }, on: { click: () => cb.onShelve([...selected]) } }, icon('shelf', 20), h('span', { text: 'Shelves' })) : null,
    h('button', { class: 'btn-text sel-remove', attrs: { type: 'button' }, on: { click: () => removeSelected() } }, icon('trash', 20), h('span', { text: 'Remove' })),
  );

  const field = h('input', { class: 'search-field', attrs: { type: 'search', placeholder: 'Search titles and sources', 'aria-label': 'Search your library', enterkeyhint: 'search', autocomplete: 'off' } });
  field.addEventListener('input', () => { query = field.value; paintList(); });
  const searchBar = h('div', { class: 'searchbar', attrs: { hidden: true } },
    h('span', { class: 'search-icon' }, icon('search', 20)),
    field,
    h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Close search' }, on: { click: () => closeSearch() } }, icon('x', 20)),
  );

  // ---- body
  const cont = h('div', { class: 'continue-slot' });
  const updateBar = h('div', { class: 'update-banner', attrs: { role: 'status', hidden: true } });
  // The one filter row: a listbox of what to show, a "new shelf" button after it, and the reading-state button.
  const optBox = h('div', { class: 'fbar-options', attrs: { role: 'listbox', 'aria-label': 'Show', 'aria-orientation': 'horizontal' } });
  const newChip = h('button', { class: 'tab fchip fchip-new', attrs: { type: 'button', 'aria-label': 'New shelf' }, on: { click: () => cb.onNewShelf?.() } }, icon('plus', 20));
  const fscroll = h('div', { class: 'fbar-scroll' }, optBox, newChip);
  const filterDot = h('span', { class: 'fbar-dot', attrs: { 'aria-hidden': 'true', hidden: true } });
  const filterBtn = h('button', { class: 'fbar-filter', attrs: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, on: { click: () => openStateMenu() } }, icon('filter', 22), filterDot);
  const fbar = h('div', { class: 'fbar' }, fscroll, filterBtn);

  const count = h('span', { class: 'tools-count' });
  const clearState = h('button', { class: 'count-clear', attrs: { type: 'button', hidden: true }, on: { click: () => choose(pickState(sel, '')) } }, h('span', { class: 'count-clear-x' }, icon('x', 14)));
  const live = h('p', { class: 'visually-hidden', attrs: { role: 'status', 'aria-live': 'polite' } });
  const viewBtn = h('button', { class: 'sort-btn view-btn', attrs: { type: 'button' }, on: { click: () => { layout = layout === 'grid' ? 'list' : 'grid'; try { localStorage.setItem(VIEW_KEY, layout); } catch { /* not remembered */ } paintView(); paintList(); } } });
  const sortBtn = h('button', { class: 'sort-btn', attrs: { type: 'button' }, on: { click: () => { cb.onSort(sort === 'recent' ? 'title' : 'recent'); } } });
  const toolsRight = h('span', { class: 'tools-right' }, viewBtn, sortBtn);
  const tools = h('div', { class: 'tools' }, h('span', { class: 'tools-left' }, count, clearState), toolsRight);
  const shelfHead = h('section', { class: 'shelf-head', attrs: { hidden: true } });
  const shelfGrid = h('ul', { class: 'shelf-grid', attrs: { 'aria-label': 'Shelves', hidden: true } });
  const list = h('ul', { class: 'lib-list' });
  const empty = h('div', { class: 'empty', attrs: { hidden: true } });
  const fine = h('p', { class: 'fine', attrs: { hidden: true } });
  const scroll = h('main', { class: 'lib-scroll' }, h('div', { class: 'column' }, updateBar, cont, fbar, shelfHead, tools, list, empty, shelfGrid, fine, live));

  const fab = h('button', { class: 'fab', attrs: { type: 'button' }, on: { click: () => { haptic(6); cb.onAdd(); } } }, icon('plus', 24), h('span', { text: 'Add' }));
  const mini = createMiniPlayer({ ...cb.onMini, onQueue: () => cb.onOpenQueue?.() });

  const el = h('section', { class: 'screen screen-library', attrs: { 'aria-label': 'Library' } }, topBar, selBar, searchBar, scroll, mini.el, fab);

  // pull down to search
  let pullY = null;
  scroll.addEventListener('touchstart', (e) => { pullY = scroll.scrollTop <= 0 && !selecting ? e.touches[0].clientY : null; }, { passive: true });
  scroll.addEventListener('touchmove', (e) => {
    if (pullY === null) return;
    if (e.touches[0].clientY - pullY > 90) { pullY = null; openSearch(); }
  }, { passive: true });
  scroll.addEventListener('touchend', () => { pullY = null; }, { passive: true });

  // ---- search and select
  function openSearch() {
    if (selecting) return;
    searching = true;
    searchBar.hidden = false;
    field.focus();
  }
  function closeSearch() {
    searching = false;
    searchBar.hidden = true;
    field.value = '';
    query = '';
    paintList();
  }
  function beginSelect(id) {
    selecting = true;
    selected.clear();
    selected.add(id);
    haptic(10);
    paintSelect();
    paintList();
  }
  function endSelect() {
    selecting = false;
    selected.clear();
    paintSelect();
    paintList();
  }
  function toggleSelect(id) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    if (!selected.size) return endSelect();
    paintSelect();
    paintList();
  }
  function paintSelect() {
    topBar.hidden = selecting;
    selBar.hidden = !selecting;
    fab.hidden = selecting;
    selCount.replaceChildren(String(selected.size), h('span', { class: 'visually-hidden', text: ' selected' }));
  }
  function removeSelected() {
    const ids = [...selected];
    endSelect();
    if (ids.length) cb.onRemove(ids);
  }

  // ---- filter, sort
  const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const recOf = (it) => shelves.byKey.get(it.id) ?? null;
  const stateOf = (it) => stateOfItem(it, recOf);
  const shelfById = (id) => shelves.collections.find((c) => c.id === id) ?? null;
  const keyOf = () => (sel.scope === 'shelf' ? `shelf:${sel.shelf}` : sel.scope);

  /** Changes what is shown, remembers it, and repaints. */
  function choose(next, { overview = false } = {}) {
    sel = normalizeSelection(next, shelvesKnown ? shelves.collections.map((c) => c.id) : null);
    fromOverview = overview && sel.scope === 'shelf';
    saveSelection(sel);
    if (selecting) endSelect();
    scroll.scrollTop = 0;
    paintList();
  }
  function paintSort() {
    sortBtn.replaceChildren(icon('sort', 18), h('span', { text: sort === 'recent' ? 'Recent' : 'Title' }));
    sortBtn.setAttribute('aria-label', `Sorted by ${sort === 'recent' ? 'most recent' : 'title'}. Tap to change.`);
  }

  function paintView() {
    viewBtn.replaceChildren(icon(layout === 'grid' ? 'list' : 'grid', 22));
    viewBtn.setAttribute('aria-label', layout === 'grid' ? 'Show as a list' : 'Show as covers');
    list.className = layout === 'grid' ? 'lib-grid' : 'lib-list';
  }

  // ---- the filter row
  let optSig = '';
  function optionsNow() {
    const out = [{ key: 'all', label: 'All', pick: () => pickScope(sel, 'all') }, { key: 'papers', label: 'Papers', pick: () => pickScope(sel, 'papers') }, { key: 'books', label: 'Books', pick: () => pickScope(sel, 'books') }];
    if (cb.onShelve) {
      out.push({ key: 'shelves', label: 'Shelves', glyph: 'shelf', pick: () => pickScope(sel, 'shelves') });
      for (const c of shelves.collections) out.push({ key: `shelf:${c.id}`, label: c.name, color: c.color, pick: () => pickScope(sel, 'shelf', c.id) });
    }
    return out;
  }
  function paintFilterBar() {
    const show = items.length > 0;
    fbar.hidden = !show;
    if (!show) return;
    const opts = optionsNow();
    const cur = keyOf();
    const sig = JSON.stringify(opts.map((o) => [o.key, o.label, o.color ?? '']));
    if (sig !== optSig) {
      optSig = sig;
      const hadFocus = optBox.contains(document.activeElement);
      optBox.replaceChildren(...opts.map((o) => h('button', {
        class: 'tab fchip', data: { key: o.key },
        attrs: { type: 'button', role: 'option', 'aria-selected': 'false', tabindex: '-1' },
        on: { click: () => choose(o.pick(), { overview: false }) },
      },
      o.color ? h('span', { class: 'chip-dot', attrs: { 'aria-hidden': 'true' }, ...colorAttrs(o.color) }) : null,
      o.glyph ? icon(o.glyph, 18) : null,
      h('span', { class: 'fchip-text', text: o.label }))));
      if (hadFocus) requestAnimationFrame(() => optBox.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true }));
    }
    let on = null;
    for (const b of optBox.children) {
      const isOn = b.dataset.key === cur;
      b.setAttribute('aria-selected', String(isOn));
      b.tabIndex = isOn ? 0 : -1;
      b.classList.toggle('on', isOn);
      if (isOn) on = b;
    }
    if (!on) optBox.firstElementChild?.setAttribute('tabindex', '0');
    newChip.hidden = !cb.onShelve;
    // The reading-state button: a filled dot says a state is narrowing the list.
    const overview = sel.scope === 'shelves';
    filterBtn.hidden = overview;
    filterDot.hidden = !sel.state;
    filterBtn.classList.toggle('is-active', Boolean(sel.state));
    filterBtn.setAttribute('aria-label', sel.state ? `Reading state: ${stateLabel(sel.state)}. Change.` : 'Filter by reading state');
    if (on) bringIntoView(on);
    requestAnimationFrame(updateFade);
  }
  function bringIntoView(el) {
    const l = el.offsetLeft;
    const r = l + el.offsetWidth;
    const view = fscroll.clientWidth;
    let to = fscroll.scrollLeft;
    if (l < to + 24) to = Math.max(0, l - 24);
    else if (r > to + view - 32) to = r - view + 32;
    if (Math.abs(to - fscroll.scrollLeft) > 1) fscroll.scrollTo?.({ left: to, behavior: reduced() ? 'auto' : 'smooth' });
  }
  /** Fades the row's edges where more chips are hidden. */
  function updateFade() {
    const max = fscroll.scrollWidth - fscroll.clientWidth;
    fscroll.classList.toggle('fade-l', fscroll.scrollLeft > 2);
    fscroll.classList.toggle('fade-r', fscroll.scrollLeft < max - 2);
  }
  fscroll.addEventListener('scroll', updateFade, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => updateFade()).observe(fscroll);
  optBox.addEventListener('keydown', (e) => {
    const bs = [...optBox.children];
    const i = bs.indexOf(document.activeElement);
    if (i < 0) return;
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: bs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = bs[Math.max(0, Math.min(bs.length - 1, to))];
    for (const b of bs) b.tabIndex = b === next ? 0 : -1;
    next.focus();
  });

  /** The reading-state menu on the filter button. */
  function openStateMenu() {
    const counts = stateCounts(applyScope(items, { ...sel, state: '' }, recOf), recOf);
    filterBtn.setAttribute('aria-expanded', 'true');
    const pop = openPopover({
      anchor: filterBtn,
      label: 'Reading state',
      items: STATE_CHOICES.map((c) => ({ label: c.label, detail: itemsText(counts[c.value] ?? 0), checked: sel.state === c.value, onSelect: () => choose(pickState(sel, c.value)) })),
    });
    const done = new MutationObserver(() => { if (!document.querySelector('.popover')) { filterBtn.setAttribute('aria-expanded', 'false'); done.disconnect(); } });
    done.observe(document.getElementById('sheet-root') ?? document.body, { childList: true, subtree: true });
    return pop;
  }

  // ---- rendering
  function paintList() {
    const overview = sel.scope === 'shelves' && Boolean(cb.onShelve);
    const shelf = sel.scope === 'shelf' ? shelfById(sel.shelf) : null;
    const scoped = searchItems(applyScope(items, { ...sel, scope: overview ? 'all' : sel.scope }, recOf), query);
    const shown = sortItems(sel.state ? scoped.filter((it) => stateOf(it) === sel.state) : scoped, sort);
    paintFilterBar();
    paintShelfHead(shelf);
    paintCount(shown.length, overview, shelf);
    list.replaceChildren(...(overview ? [] : shown.map(layout === 'grid' ? card : row)));
    paintContinue();
    paintOverview(overview);
    empty.hidden = overview || shown.length > 0;
    if (empty.hidden) empty.replaceChildren(); // the first-run steps go once there is something to read
    tools.hidden = !items.length;
    list.hidden = overview || !shown.length;
    toolsRight.hidden = overview || !shown.length;
    if (!shown.length && !overview) paintEmpty(shelf);
    fine.hidden = !items.length || overview || !shown.length;
    fine.textContent = 'Swipe an item left to remove it, or press and hold to select several.';
  }

  function paintCount(n, overview, shelf) {
    const text = overview ? `${shelves.collections.length} ${shelves.collections.length === 1 ? 'shelf' : 'shelves'}` : countLine(n, sel.state);
    count.textContent = text;
    count.hidden = !overview && Boolean(shelf) && !sel.state && !query; // the shelf header already says how many
    clearState.hidden = overview || !sel.state;
    clearState.setAttribute('aria-label', sel.state ? `Clear the ${stateLabel(sel.state).toLowerCase()} filter` : 'Clear filter');
    const where = overview ? 'Shelves' : shelf ? shelf.name : { all: 'Library', papers: 'Papers', books: 'Books' }[sel.scope] ?? 'Library';
    const say = `${where}: ${text}`;
    if (live.textContent !== say) live.textContent = say;
  }

  function paintEmpty(shelf) {
    empty.replaceChildren();
    empty.classList.toggle('is-first', !items.length);
    if (!items.length) {
      empty.append(...firstRun());
    } else if (query) {
      empty.append(h('p', { class: 'empty-title', text: 'No matches.' }), h('p', { class: 'empty-sub', text: `Nothing in your library matches "${query.trim()}".` }));
    } else if (sel.state) {
      empty.append(
        h('p', { class: 'empty-title', text: 'No matches.' }),
        h('p', { class: 'empty-sub', text: `Nothing here is marked ${stateLabel(sel.state).toLowerCase()}.` }),
        h('button', { class: 'btn-text', attrs: { type: 'button' }, text: 'Show everything', on: { click: () => choose(pickState(sel, '')) } }));
    } else if (shelf) {
      empty.append(
        h('span', { class: 'empty-art', ...colorAttrs(shelf.color) }, icon('shelf', 28)),
        h('p', { class: 'empty-title', text: 'Nothing on this shelf yet.' }),
        h('p', { class: 'empty-sub' }, 'Use the ', h('span', { class: 'inline-ic' }, icon('more', 18), h('span', { class: 'visually-hidden', text: 'three-dot' })), ' menu on any item to add it.'));
    } else {
      empty.append(h('p', { class: 'empty-sub', text: EMPTY_FILTER[sel.scope] ?? '' }));
    }
  }

  /**
   * The empty Library teaches the one loop: get something in, press play. Three ways in, one sample to hear at once,
   * and a pointer to natural voices. It goes by itself as soon as the Library has an item.
   */
  function firstRun() {
    const steps = FIRST_RUN_STEPS.map((st) => {
      const fn = st.action ? cb[st.action] : null;
      const body = [
        h('span', { class: 'fr-ic', attrs: { 'aria-hidden': 'true' } }, icon(st.icon, 22)),
        h('span', { class: 'fr-text' }, h('span', { class: 'fr-title', text: st.title }), h('span', { class: 'fr-sub', text: st.text })),
        fn ? h('span', { class: 'fr-go', attrs: { 'aria-hidden': 'true' } }, icon('chevron', 20)) : null,
      ].filter(Boolean);
      return fn
        ? h('li', {}, h('button', { class: 'fr-step', attrs: { type: 'button' }, on: { click: () => { haptic(6); fn(); } } }, ...body))
        : h('li', {}, h('div', { class: 'fr-step is-info' }, ...body));
    });
    return [
      h('span', { class: 'fr-art', attrs: { 'aria-hidden': 'true' } }, icon('headphones', 34)),
      h('h2', { class: 'empty-title', text: 'Listen to anything you can read' }),
      h('p', { class: 'empty-sub', text: 'Get a page, a PDF or some text into Lector, then press play.' }),
      cb.onSample ? h('button', { class: 'btn btn-primary fr-sample', attrs: { type: 'button' }, on: { click: () => { haptic(6); cb.onSample(); } } }, icon('play', 20), h('span', { text: SAMPLE_TITLE })) : null,
      h('ol', { class: 'fr-steps', attrs: { 'aria-label': 'Ways to add something' } }, ...steps),
      cb.onVoices ? h('button', { class: 'fr-voices', attrs: { type: 'button' }, on: { click: () => cb.onVoices() } },
        h('span', { class: 'fr-ic', attrs: { 'aria-hidden': 'true' } }, icon('speaker', 22)),
        h('span', { class: 'fr-text' }, h('span', { class: 'fr-title', text: 'Try a natural voice' }), h('span', { class: 'fr-sub', text: 'Sounds more like a person. Downloads once, then works offline. Wi-Fi is best.' })),
        h('span', { class: 'fr-go', attrs: { 'aria-hidden': 'true' } }, icon('chevron', 20))) : null,
    ].filter(Boolean);
  }

  /** The strip above a shelf's items: its colour, name and count, an edit button and Play all. */
  function paintShelfHead(shelf) {
    shelfHead.hidden = !shelf;
    if (!shelf) return shelfHead.replaceChildren();
    const mine = sortItems(applyScope(items, { scope: 'shelf', shelf: shelf.id, state: '' }, recOf), sort);
    const stats = shelfStats(items, [shelf], recOf).get(shelf.id);
    const ids = playAllIds(mine, recOf);
    shelfHead.replaceChildren(
      h('div', { class: 'shelf-head-top' },
        h('span', { class: 'chip-dot big', attrs: { 'aria-hidden': 'true' }, ...colorAttrs(shelf.color) }),
        h('h2', { class: 'shelf-head-name', text: shelf.name }),
        h('button', { class: 'icon-btn shelf-edit', attrs: { type: 'button', 'aria-label': `Edit shelf ${shelf.name}` }, on: { click: () => cb.onManageShelf?.(shelf.id) } }, icon('pencil', 22))),
      h('div', { class: 'shelf-head-foot' },
        h('p', { class: 'shelf-head-meta', text: shelfSummary(stats) }),
        ids.length && cb.onPlayShelf
          ? h('button', { class: 'shelf-play', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Play all in ${shelf.name}, ${itemsText(ids.length)} to read` }, on: { click: () => { haptic(6); cb.onPlayShelf(ids, shelf.name); } } }, icon('play', 18), h('span', { text: 'Play all' }))
          : null));
    shelfHead.className = 'shelf-head';
    shelfHead.removeAttribute('data-color');
    shelfHead.style.removeProperty('--shelf');
    if (String(shelf.color).startsWith('#')) shelfHead.style.setProperty('--shelf', shelf.color);
    else shelfHead.dataset.color = shelf.color;
  }

  /** The Shelves view: a card for each shelf, a fan of what is on it, and a last card for a new one. */
  function paintOverview(on) {
    shelfGrid.hidden = !on;
    if (!on) return shelfGrid.replaceChildren();
    const stats = shelfStats(items, shelves.collections, recOf);
    const cards = shelves.collections.map((c) => {
      const st = stats.get(c.id);
      const summary = shelfSummary(st);
      const [line1, line2] = summary.split(' · ');
      const fan = st.total
        ? h('span', { class: 'fan fan-lg', attrs: { 'aria-hidden': 'true' } }, ...fanItems(sortItems(st.items, sort), 3).map((it, k) => itemTile(it, `fan-tile fan-${k}`, 20)).reverse())
        : h('span', { class: 'fan fan-lg is-empty', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'fan-blank' }, icon('shelf', 20)));
      const b = h('button', { class: 'shelf-card', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `${c.name}, ${summary}` }, ...colorAttrs(c.color), on: { click: () => { haptic(6); choose(pickScope(sel, 'shelf', c.id), { overview: true }); } } },
        h('span', { class: 'shelf-stage' }, fan),
        h('span', { class: 'shelf-name', text: c.name }),
        h('span', { class: 'shelf-meta' }, h('span', { text: line1 }), line2 ? h('span', { text: line2 }) : null));
      return h('li', {}, b);
    });
    cards.push(h('li', {}, h('button', { class: 'shelf-card shelf-new', attrs: { type: 'button' }, on: { click: () => cb.onNewShelf?.() } },
      h('span', { class: 'shelf-new-plus', attrs: { 'aria-hidden': 'true' } }, icon('plus', 22)),
      h('span', { class: 'shelf-name', text: 'New shelf' }),
      h('span', { class: 'shelf-meta' }, h('span', { text: 'Group papers and books' })))));
    shelfGrid.replaceChildren(...cards);
  }

  function tile(it) {
    if (it.cover) {
      const img = h('img', { class: 'tile-cover', attrs: { src: it.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' } });
      const t = h('span', { class: 'tile has-cover' }, img);
      img.addEventListener('error', () => t.replaceChildren(icon('book', 22)));
      return t;
    }
    return h('span', { class: 'tile' }, icon(it.book ? 'book' : (KIND_ICON[it.kind] ?? 'text'), 22));
  }
  function ring(p) {
    const r = 11;
    const c = 2 * Math.PI * r;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 28 28');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '28');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('ring');
    const mk = (cls) => {
      const n = document.createElementNS(NS, 'circle');
      n.setAttribute('cx', '14'); n.setAttribute('cy', '14'); n.setAttribute('r', String(r));
      n.setAttribute('fill', 'none'); n.setAttribute('stroke-width', '3');
      n.setAttribute('class', cls);
      return n;
    };
    const arc = mk('ring-fill');
    arc.setAttribute('stroke-dasharray', `${(c * p).toFixed(1)} ${c.toFixed(1)}`);
    arc.setAttribute('transform', 'rotate(-90 14 14)');
    arc.setAttribute('stroke-linecap', 'round');
    svg.append(mk('ring-bg'), arc);
    return svg;
  }
  const metaOf = (it) => itemMeta(it, stateOf(it), rate);
  const pctOf = (it) => Math.round((it.progress ?? 0) * 100);

  function continueCard(it, queued = []) {
    const pct = pctOf(it);
    return h('div', { class: 'continue' },
      h('div', { class: 'continue-main' },
        h('button', { class: 'continue-open', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Continue reading ${it.title || 'Untitled'}, ${progressSpoken(it, stateOf(it), rate)}` }, on: { click: () => cb.onOpen(it.id) } },
          h('span', { class: 'label', text: 'Continue' }),
          h('span', { class: 'continue-title', text: it.title || 'Untitled' }),
          h('span', { class: 'continue-meta', text: metaOf(it) }),
          h('span', { class: 'bar-track', attrs: { 'aria-hidden': 'true' } }, h('span', { attrs: { style: `width:${pct}%` } })),
        ),
        h('button', { class: 'play-btn continue-play', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Play ${it.title || 'Untitled'}` }, on: { click: () => { haptic(6); cb.onOpen(it.id); } } }, icon('play', 26)),
      ),
      queued.length ? upNextFoot(queued) : null,
    );
  }

  /** The Continue card (the last item opened) with the Up next footer inside it, when nothing narrows the list. */
  function paintContinue() {
    cont.replaceChildren();
    if (sel.scope !== 'all' || query || selecting) return;
    const byId = new Map(items.map((i) => [i.id, i]));
    const queued = upNext.map((id) => byId.get(id)).filter(Boolean);
    const last = sortItems(items, 'recent')[0];
    if (last) cont.append(continueCard(last, queued));
    else if (queued.length) cont.append(h('div', { class: 'continue is-solo' }, upNextFoot(queued)));
  }

  /** One button along the foot of the card: a fanned stack of tiles, the next title, how many and how long. */
  function upNextFoot(queued) {
    const n = queued.length;
    const mins = totalMinutes(queued, rate);
    const time = formatListen(mins);
    const meta = [n > 1 ? `+${n - 1} more` : '', time ? `about ${time}` : ''].filter(Boolean).join(' \u00b7 ') || kindLabel(queued[0]);
    const aria = `Up next, ${n} ${n === 1 ? 'item' : 'items'}${time ? `, about ${formatListenLong(mins)}` : ''}. Open the list.`;
    const fan = h('span', { class: 'fan', attrs: { 'aria-hidden': 'true' } },
      ...queued.slice(0, 3).map((it, k) => itemTile(it, `fan-tile fan-${k}`, 16)).reverse());
    return h('button', { class: 'up-foot', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': aria }, on: { click: () => { haptic(6); cb.onOpenQueue?.(); } } },
      fan,
      h('span', { class: 'up-foot-text' },
        h('span', { class: 'label up-foot-label', text: 'Up next' }),
        h('span', { class: 'up-foot-title', text: queued[0].title || 'Untitled' }),
        h('span', { class: 'up-foot-meta', text: meta })),
      h('span', { class: 'up-foot-chev', attrs: { 'aria-hidden': 'true' } }, icon('chevron', 20)));
  }

  /** The selection bar's Up next button: play next, or add to the end. */
  function openQueueMenu(anchor) {
    const ids = [...selected];
    openPopover({
      anchor,
      label: 'Add to Up next',
      align: 'start',
      items: [
        { icon: 'playNext', label: 'Play next', detail: 'Before everything else', onSelect: () => { endSelect(); cb.onQueue(ids, 'next'); } },
        { icon: 'listEnd', label: 'Add to end', detail: 'After what is already there', onSelect: () => { endSelect(); cb.onQueue(ids, 'end'); } },
      ],
    });
  }

  function row(it) {
    const title = it.title || 'Untitled';
    const pct = pctOf(it);
    const isSel = selected.has(it.id);
    const main = h('button', {
      class: 'lib-open',
      attrs: { type: 'button', ...(selecting ? { role: 'checkbox', 'aria-checked': String(isSel) } : {}) },
      data: selecting ? {} : { sound: 'none' }, // opening a document has its own sound
    },
    selecting ? h('span', { class: `check${isSel ? ' on' : ''}`, attrs: { 'aria-hidden': 'true' } }, isSel ? icon('check', 18) : null) : null,
    tile(it),
    h('span', { class: 'lib-text' },
      h('span', { class: 'lib-title', text: title }),
      h('span', { class: 'lib-meta', text: metaOf(it) }),
      h('span', { class: 'visually-hidden', text: `. ${progressSpoken(it, stateOf(it), rate)}` })),
    pct > 0 ? ring(it.progress) : null);
    const bg = h('span', { class: 'swipe-bg', attrs: { 'aria-hidden': 'true' } }, icon('trash', 22), h('span', { text: 'Remove' }));
    const line = h('div', { class: 'lib-line' }, main, selecting ? null : moreButton(it, 'row-more'));
    const li = h('li', { class: `lib-row${isSel ? ' is-selected' : ''}` }, bg, line);
    wireRow(li, main, it, { move: line });
    return li;
  }

  /** The three-dot button on a row or card: the same actions as press and hold, in plain sight. */
  function moreButton(it, cls) {
    const title = it.title || 'Untitled';
    const b = h('button', { class: `more-btn ${cls}`, data: { sound: 'none' }, attrs: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': `Actions for ${title}` }, on: { click: (e) => { e.stopPropagation(); openRowMenu(it, b); } } }, icon('more', 22));
    return b;
  }

  /** What can be done to one item: Up next, shelves, reading state, remove. */
  function openRowMenu(it, anchor) {
    const finished = stateOf(it) === 'finished';
    const queued = upNext.includes(it.id);
    openPopover({
      anchor,
      label: `Actions for ${it.title || 'Untitled'}`,
      items: [
        cb.onQueue ? { icon: 'playNext', label: 'Play next', onSelect: () => cb.onQueue([it.id], 'next') } : null,
        cb.onQueue ? (queued
          ? { icon: 'x', label: 'Remove from Up next', onSelect: () => cb.onUnqueue?.(it.id) }
          : { icon: 'listEnd', label: 'Add to end of Up next', onSelect: () => cb.onQueue([it.id], 'end') }) : null,
        cb.onShelve ? { icon: 'shelf', label: 'Add to shelf', onSelect: () => cb.onShelve([it.id]) } : null,
        cb.onSetState ? (finished
          ? { icon: 'replay', label: 'Mark as not started', onSelect: () => cb.onSetState([it.id], 'unread') }
          : { icon: 'check', label: 'Mark as finished', onSelect: () => cb.onSetState([it.id], 'finished') }) : null,
        { icon: 'trash', label: 'Remove', danger: true, separate: true, onSelect: () => cb.onRemove([it.id]) },
      ].filter(Boolean),
    });
  }

  /** A cover card for the grid view. */
  function card(it) {
    const title = it.title || 'Untitled';
    const pct = pctOf(it);
    const isSel = selected.has(it.id);
    const st = stateOf(it);
    const art = it.cover
      ? h('img', { class: 'card-cover', attrs: { src: it.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' } })
      : h('span', { class: 'card-blank' }, icon(it.book ? 'book' : (KIND_ICON[it.kind] ?? 'text'), 28), h('span', { class: 'card-blank-title', text: title }));
    if (it.cover) art.addEventListener('error', () => art.replaceWith(h('span', { class: 'card-blank' }, icon('book', 28))));
    const main = h('button', {
      class: 'card-open',
      attrs: { type: 'button', 'aria-label': `${title}${pct ? `, ${pct} percent read` : ''}${st === 'finished' ? ', finished' : ''}`, ...(selecting ? { role: 'checkbox', 'aria-checked': String(isSel) } : {}) },
      data: selecting ? {} : { sound: 'none' },
    },
    h('span', { class: 'card-art' }, art,
      selecting ? h('span', { class: `check card-check${isSel ? ' on' : ''}`, attrs: { 'aria-hidden': 'true' } }, isSel ? icon('check', 18) : null) : null,
      st === 'finished' ? h('span', { class: 'card-badge', text: 'Finished' }) : null),
    h('span', { class: 'card-title', text: title }),
    h('span', { class: 'bar-track', attrs: { 'aria-hidden': 'true' } }, h('span', { attrs: { style: `width:${pct}%` } })));
    const li = h('li', { class: `lib-card${isSel ? ' is-selected' : ''}` }, main, selecting ? null : moreButton(it, 'card-more'));
    wireRow(li, main, it, { swipe: false });
    return li;
  }

  function wireRow(li, main, it, { swipe = true, move = main } = {}) {
    let sx = 0, sy = 0, dx = 0, mode = '', timer = 0, longed = false, id = -1;
    const reset = (animate) => {
      move.style.transition = animate ? 'transform 160ms cubic-bezier(.2,.8,.2,1)' : 'none';
      move.style.transform = '';
      li.classList.remove('swiping');
    };
    main.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      sx = e.clientX; sy = e.clientY; dx = 0; mode = ''; longed = false; id = e.pointerId;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (mode) return;
        longed = true;
        mode = 'long';
        if (!selecting) beginSelect(it.id);
      }, 480);
    });
    main.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id || mode === 'long') return;
      const mx = e.clientX - sx;
      const my = e.clientY - sy;
      if (!mode) {
        if (Math.abs(my) > 10) { mode = 'scroll'; clearTimeout(timer); return; }
        if (Math.abs(mx) > 10 && !selecting) {
          clearTimeout(timer);
          if (mx < 0 && swipe) { mode = 'swipe'; main.setPointerCapture?.(e.pointerId); li.classList.add('swiping'); }
          else mode = 'scroll';
        }
      }
      if (mode === 'swipe') {
        dx = Math.min(0, mx);
        move.style.transition = 'none';
        move.style.transform = `translateX(${dx}px)`;
      }
    });
    const end = (e) => {
      clearTimeout(timer);
      if (e.pointerId !== id) return;
      id = -1;
      if (mode === 'swipe') {
        if (dx < -Math.min(110, li.offsetWidth * 0.3) && e.type === 'pointerup') {
          move.style.transition = 'transform 140ms cubic-bezier(.2,.8,.2,1)';
          move.style.transform = `translateX(-${li.offsetWidth}px)`;
          haptic(8);
          setTimeout(() => cb.onRemove([it.id]), 140);
        } else reset(true);
      }
    };
    main.addEventListener('pointerup', end);
    main.addEventListener('pointercancel', end);
    main.addEventListener('contextmenu', (e) => e.preventDefault());
    main.addEventListener('click', (e) => {
      if (mode === 'swipe' || longed) { e.preventDefault(); mode = ''; longed = false; return; }
      if (selecting) toggleSelect(it.id);
      else cb.onOpen(it.id);
    });
  }

  paintSort();
  paintView();
  paintList();

  return {
    el,
    refresh(next, o = {}) {
      items = next;
      if (o.sort) { sort = o.sort; paintSort(); }
      const gone = [...selected].filter((id) => !items.some((i) => i.id === id));
      gone.forEach((id) => selected.delete(id));
      if (selecting && !selected.size) endSelect();
      else paintList();
    },
    /** Shows or hides the "new version" banner. `u` is the updater's state, `visible` whether it is not dismissed. */
    setUpdate(u, visible) {
      const show = Boolean(u?.update) && visible;
      updateBar.hidden = !show;
      if (!show) return updateBar.replaceChildren();
      const installing = u.busy === 'installing';
      const text = installing ? (typeof u.progress === 'number' ? `Downloading ${u.progress}%` : 'Downloading…') : (u.error || 'A new version of Lector is ready.');
      updateBar.replaceChildren(
        h('span', { class: 'update-text', text }),
        h('button', { class: 'btn-text', attrs: { type: 'button', disabled: installing }, text: 'Install', on: { click: () => cb.onInstallUpdate?.() } }),
        h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Dismiss', disabled: installing }, on: { click: () => cb.onDismissUpdate?.() } }, icon('x', 20)));
    },
    setSort(s) { sort = s; paintSort(); paintList(); },
    /** Shelves for the chips and the reading state of each item: collections [{id, name, color}], records [{itemKey, collections, state}]. */
    setShelves({ collections = [], records = [] } = {}) {
      shelves = { collections, byKey: new Map(records.map((r) => [r.itemKey, r])) };
      shelvesKnown = true;
      const next = normalizeSelection(sel, collections.map((c) => c.id)); // a shelf that is gone drops out
      if (next.scope !== sel.scope || next.shelf !== sel.shelf) { sel = next; fromOverview = false; saveSelection(sel); }
      paintList();
    },
    /** The Up next ids, in order, and the speech rate the time estimates use. */
    setUpNext(ids, speechRate = 1) {
      upNext = Array.isArray(ids) ? ids : [];
      rate = Number(speechRate) > 0 ? Number(speechRate) : 1;
      mini.setQueue(upNext.length);
      paintContinue();
    },
    clearSelection() { if (selecting) endSelect(); },
    setMini(s) {
      mini.set(s);
      el.classList.toggle('has-mini', Boolean(s));
    },
    /** Back button: leaves select mode, then search. Returns true when it did something. */
    handleBack() {
      if (selecting) { endSelect(); return true; }
      if (searching) { closeSearch(); return true; }
      if (sel.scope === 'shelf' && fromOverview) { choose(pickScope(sel, 'shelves')); return true; }
      if (sel.scope !== 'all') { choose(pickScope(sel, 'all')); return true; }
      if (sel.state) { choose(pickState(sel, '')); return true; }
      return false;
    },
    /** What is shown now: { scope: 'all' | 'papers' | 'books' | 'shelves' | 'shelf', shelf, state }. */
    get selection() { return { ...sel }; },
    get filter() { return sel.scope; },
  };
}
