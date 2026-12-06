// SPDX-License-Identifier: GPL-3.0-or-later
// Library: the home screen. A Continue card, filter tabs, sort, search, swipe to remove, long-press
// to select several, a + button for the Add sheet, and the Play Books tab once connected.
import { h } from '../../../src/shared/dom.js';
import { filterItems, searchItems, sortItems } from '../lib/history.js';
import { icon } from './icons.js';
import { haptic } from './controls.js';
import { createMiniPlayer } from './mini-player.js';

const DAY = 86_400_000;
export function relativeDay(ts, now = Date.now()) {
  const start = (t) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(ts)) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

const TABS = [
  { id: 'all', label: 'All' },
  { id: 'document', label: 'Documents' },
  { id: 'url', label: 'Web' },
  { id: 'text', label: 'Text' },
  { id: 'books', label: 'Play Books' },
];
const KIND_ICON = { document: 'file', url: 'globe', text: 'text' };
const STATE_LABEL = { unread: 'Unread', reading: 'Reading', finished: 'Finished' };
const VIEW_KEY = 'lector-library-view';
const readView = () => { try { return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list'; } catch { return 'list'; } };
const EMPTY_FILTER = {
  document: 'No documents yet. Tap Add to open a PDF, EPUB or Word file.',
  url: 'No web pages yet. Share a page from Chrome, or paste a link.',
  text: 'No pasted text yet.',
};

/**
 * @param {{onOpen: (id: string) => void, onRemove: (ids: string[]) => void, onAdd: () => void, onSettings: () => void,
 *   onSort: (sort: string) => void, onMini: {onToggle: () => void, onOpen: () => void, onClose: () => void},
 *   onGetBook: () => void, onConnect: () => void,
 *   loadBooks: () => Promise<Array<{shelf: {id: string, title: string}, volumes: object[]}>>,
 *   onBookRead: (volume: object) => void, onBookOpenInPlay: (volume: object) => void,
 *   bookError: (e: unknown) => string,
 *   onShelve?: (ids: string[]) => void, onNewShelf?: () => void, onManageShelf?: (id: string) => void, onFindBooks?: () => void}} cb
 *   The shelf callbacks are optional: without them the shelf chips are not shown.
 */
export function createLibrary(cb) {
  let items = [];
  let filter = 'all';
  let sort = 'recent';
  let query = '';
  let booksOn = false;
  const selected = new Set();
  let selecting = false;
  let searching = false;
  let layout = readView(); // 'list' or 'grid' (covers)
  let shelves = { collections: [], byKey: new Map() };
  let shelfFilter = ''; // a collection id, or '' for all
  let stateFilter = ''; // 'unread' | 'reading' | 'finished' | ''

  // ---- top bars
  const searchBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Search your library' }, on: { click: () => openSearch() } }, icon('search', 24));
  const settingsBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Settings' }, on: { click: () => cb.onSettings() } }, icon('sliders', 24));
  const topBar = h('header', { class: 'bar' }, h('h1', { class: 'wordmark', text: 'Lector' }), h('div', { class: 'bar-actions' }, searchBtn, settingsBtn));

  const selCount = h('span', { class: 'sel-count', attrs: { 'aria-live': 'polite' } });
  const selBar = h('header', { class: 'bar sel-bar', attrs: { hidden: true } },
    h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Cancel selection' }, on: { click: () => endSelect() } }, icon('x', 24)),
    selCount,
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
  const tabEls = new Map();
  const tabs = h('div', { class: 'tabs', attrs: { role: 'tablist', 'aria-label': 'Filter the library' } });
  for (const t of TABS) {
    const b = h('button', { class: 'tab', attrs: { type: 'button', role: 'tab', 'aria-selected': 'false' }, data: { id: t.id }, text: t.label, on: { click: () => setFilter(t.id) } });
    tabEls.set(t.id, b);
    tabs.append(b);
  }
  const shelfRow = h('div', { class: 'tabs chips', attrs: { role: 'group', 'aria-label': 'Shelves' } });
  const stateRow = h('div', { class: 'tabs chips chips-state', attrs: { role: 'group', 'aria-label': 'Reading state' } });
  const count = h('span', { class: 'tools-count' });
  const viewBtn = h('button', { class: 'sort-btn view-btn', attrs: { type: 'button' }, on: { click: () => { layout = layout === 'grid' ? 'list' : 'grid'; try { localStorage.setItem(VIEW_KEY, layout); } catch { /* not remembered */ } paintView(); paintList(); } } });
  const sortBtn = h('button', { class: 'sort-btn', attrs: { type: 'button' }, on: { click: () => { cb.onSort(sort === 'recent' ? 'title' : 'recent'); } } });
  const tools = h('div', { class: 'tools' }, count, h('span', { class: 'tools-right' }, viewBtn, sortBtn));
  const list = h('ul', { class: 'lib-list' });
  const empty = h('div', { class: 'empty', attrs: { hidden: true } });
  const booksPanel = h('div', { class: 'books', attrs: { hidden: true } });
  const fine = h('p', { class: 'fine', attrs: { hidden: true } });
  const scroll = h('main', { class: 'lib-scroll' }, h('div', { class: 'column' }, updateBar, cont, tabs, shelfRow, stateRow, tools, list, empty, booksPanel, fine));

  const fab = h('button', { class: 'fab', attrs: { type: 'button' }, on: { click: () => { haptic(6); cb.onAdd(); } } }, icon('plus', 24), h('span', { text: 'Add' }));
  const mini = createMiniPlayer(cb.onMini);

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
    selCount.textContent = `${selected.size} selected`;
  }
  function removeSelected() {
    const ids = [...selected];
    endSelect();
    if (ids.length) cb.onRemove(ids);
  }

  // ---- filter, sort
  function setFilter(id) {
    filter = id;
    for (const [k, b] of tabEls) {
      b.setAttribute('aria-selected', String(k === id));
      b.tabIndex = k === id ? 0 : -1;
      b.classList.toggle('on', k === id);
    }
    if (selecting) endSelect();
    paintList();
    if (id === 'books') loadBooks();
  }
  function paintSort() {
    sortBtn.replaceChildren(icon('sort', 18), h('span', { text: sort === 'recent' ? 'Recent' : 'Title' }));
    sortBtn.setAttribute('aria-label', `Sorted by ${sort === 'recent' ? 'most recent' : 'title'}. Tap to change.`);
  }

  function paintView() {
    viewBtn.replaceChildren(icon(layout === 'grid' ? 'list' : 'grid', 18), h('span', { text: layout === 'grid' ? 'List' : 'Covers' }));
    viewBtn.setAttribute('aria-label', layout === 'grid' ? 'Show as a list' : 'Show as covers');
    list.className = layout === 'grid' ? 'lib-grid' : 'lib-list';
  }

  // ---- shelves and reading state
  const recOf = (it) => shelves.byKey.get(it.id) ?? null;
  const stateOf = (it) => recOf(it)?.state ?? 'unread';
  function chip(label, on, fn, { color = '', long } = {}) {
    const b = h('button', { class: `tab chip-s${on ? ' on' : ''}`, attrs: { type: 'button', 'aria-pressed': String(on) }, on: { click: fn } },
      color ? h('span', { class: 'chip-dot', attrs: { 'data-color': color, 'aria-hidden': 'true' } }) : null, h('span', { text: label }));
    if (long) {
      let t = 0;
      let fired = false;
      b.addEventListener('pointerdown', () => { fired = false; clearTimeout(t); t = setTimeout(() => { fired = true; haptic(10); long(); }, 520); });
      for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, () => clearTimeout(t));
      b.addEventListener('click', (e) => { if (fired) { e.stopImmediatePropagation(); e.preventDefault(); fired = false; } }, true);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    return b;
  }
  function paintChips() {
    const show = Boolean(cb.onShelve) && filter !== 'books' && items.length > 0;
    shelfRow.hidden = !show;
    stateRow.hidden = !show;
    if (!show) return;
    const live = shelves.collections.filter((c) => c.id === shelfFilter).length ? shelfFilter : '';
    if (live !== shelfFilter) shelfFilter = live;
    shelfRow.replaceChildren(
      chip('All', !shelfFilter, () => { shelfFilter = ''; paintList(); }),
      ...shelves.collections.map((c) => chip(c.name, shelfFilter === c.id, () => { shelfFilter = shelfFilter === c.id ? '' : c.id; paintList(); }, { color: c.color, long: () => cb.onManageShelf?.(c.id) })),
      h('button', { class: 'tab chip-s chip-new', attrs: { type: 'button', 'aria-label': 'New shelf' }, on: { click: () => cb.onNewShelf?.() } }, icon('plus', 16), h('span', { text: 'New shelf' })),
    );
    stateRow.replaceChildren(...['', 'unread', 'reading', 'finished'].map((s) => chip(s ? STATE_LABEL[s] : 'Any state', stateFilter === s, () => { stateFilter = s; paintList(); })));
  }

  // ---- rendering
  function paintList() {
    const isBooks = filter === 'books';
    list.hidden = isBooks;
    booksPanel.hidden = !isBooks;
    tools.hidden = isBooks;
    fine.hidden = isBooks || !items.length;
    if (isBooks) {
      empty.hidden = true;
      cont.replaceChildren();
      return;
    }
    let base = searchItems(filterItems(items, filter), query);
    if (shelfFilter) base = base.filter((it) => recOf(it)?.collections.includes(shelfFilter));
    if (stateFilter) base = base.filter((it) => stateOf(it) === stateFilter);
    const shown = sortItems(base, sort);
    paintChips();
    count.textContent = `${shown.length} ${shown.length === 1 ? 'item' : 'items'}`;
    list.replaceChildren(...shown.map(layout === 'grid' ? card : row));
    // Continue card: the last item opened, when nothing narrows the list.
    cont.replaceChildren();
    const last = sortItems(items, 'recent')[0];
    if (last && filter === 'all' && !query && !selecting) cont.append(continueCard(last));
    empty.hidden = shown.length > 0;
    tools.hidden = !items.length || isBooks;
    tabs.hidden = !items.length && filter !== 'books';
    list.hidden = !shown.length;
    if (!shown.length) {
      empty.replaceChildren();
      if (!items.length) {
        empty.append(
          h('p', { class: 'empty-title', text: 'Nothing here yet.' }),
          h('p', { class: 'empty-sub', text: 'Pages, documents and text will wait here.' }),
          h('p', { class: 'empty-sub', text: 'Tap Add, or share a page from Chrome.' }),
          cb.onFindBooks ? h('button', { class: 'btn btn-secondary empty-find', attrs: { type: 'button' }, on: { click: () => cb.onFindBooks() } }, icon('book', 20), h('span', { text: 'Find free books' })) : null,
        );
      } else if (query || shelfFilter || stateFilter) {
        empty.append(h('p', { class: 'empty-title', text: 'No matches.' }), h('p', { class: 'empty-sub', text: query ? `Nothing in your library matches "${query.trim()}".` : 'Nothing is on that shelf with that reading state yet.' }));
      } else {
        empty.append(h('p', { class: 'empty-sub', text: EMPTY_FILTER[filter] ?? '' }));
      }
    }
    fine.textContent = 'Swipe an item left to remove it, or press and hold to select several.';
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
  const metaOf = (it) => [it.kind === 'text' ? 'Pasted text' : it.source, stateOf(it) === 'finished' ? 'Finished' : relativeDay(it.openedAt)].filter(Boolean).join(' · ');
  const pctOf = (it) => Math.round((it.progress ?? 0) * 100);

  function continueCard(it) {
    const pct = pctOf(it);
    return h('div', { class: 'continue' },
      h('button', { class: 'continue-open', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Continue reading ${it.title || 'Untitled'}, ${pct} percent read` }, on: { click: () => cb.onOpen(it.id) } },
        h('span', { class: 'label', text: 'Continue' }),
        h('span', { class: 'continue-title', text: it.title || 'Untitled' }),
        h('span', { class: 'continue-meta', text: metaOf(it) }),
        h('span', { class: 'bar-track', attrs: { 'aria-hidden': 'true' } }, h('span', { attrs: { style: `width:${pct}%` } })),
      ),
      h('button', { class: 'play-btn continue-play', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Play ${it.title || 'Untitled'}` }, on: { click: () => { haptic(6); cb.onOpen(it.id); } } }, icon('play', 26)),
    );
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
      pct > 0 ? h('span', { class: 'visually-hidden', text: `${pct} percent read` }) : null),
    pct > 0 ? ring(it.progress) : null);
    const bg = h('span', { class: 'swipe-bg', attrs: { 'aria-hidden': 'true' } }, icon('trash', 22), h('span', { text: 'Remove' }));
    const li = h('li', { class: `lib-row${isSel ? ' is-selected' : ''}` }, bg, main);
    wireRow(li, main, it);
    return li;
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
    const li = h('li', { class: `lib-card${isSel ? ' is-selected' : ''}` }, main);
    wireRow(li, main, it, { swipe: false });
    return li;
  }

  function wireRow(li, main, it, { swipe = true } = {}) {
    let sx = 0, sy = 0, dx = 0, mode = '', timer = 0, longed = false, id = -1;
    const reset = (animate) => {
      main.style.transition = animate ? 'transform 160ms cubic-bezier(.2,.8,.2,1)' : 'none';
      main.style.transform = '';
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
        main.style.transition = 'none';
        main.style.transform = `translateX(${dx}px)`;
      }
    });
    const end = (e) => {
      clearTimeout(timer);
      if (e.pointerId !== id) return;
      id = -1;
      if (mode === 'swipe') {
        if (dx < -Math.min(110, li.offsetWidth * 0.3) && e.type === 'pointerup') {
          main.style.transition = 'transform 140ms cubic-bezier(.2,.8,.2,1)';
          main.style.transform = `translateX(-${li.offsetWidth}px)`;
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

  // ---- Play Books
  function getBookRow() {
    return h('button', { class: 'row-card', attrs: { type: 'button' }, on: { click: () => cb.onGetBook() } },
      h('span', { class: 'action-icon' }, icon('external', 22)),
      h('span', { class: 'action-text' },
        h('span', { class: 'action-label', text: 'Bring in a book from Play Books' }),
        h('span', { class: 'action-detail', text: 'On a computer, open play.google.com/books, choose a book\u2019s \u22EE menu, then Export as EPUB. Save it to Google Drive, then open it in Lector from Drive. Only books without copy protection can be exported.' })));
  }
  function paintDisconnected() {
    booksPanel.replaceChildren(
      getBookRow(),
      h('button', { class: 'row-card', attrs: { type: 'button' }, on: { click: () => cb.onConnect() } },
        h('span', { class: 'action-icon' }, icon('book', 22)),
        h('span', { class: 'action-text' },
          h('span', { class: 'action-label', text: 'Connect Google Play Books' }),
          h('span', { class: 'action-detail', text: 'Shows your whole library here, but needs one-time setup.' }))),
    );
  }
  async function loadBooks() {
    if (!booksOn) return paintDisconnected();
    booksPanel.replaceChildren(h('div', { class: 'books-state' }, h('div', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('p', { class: 'muted', text: 'Getting your books…' })));
    try {
      const groups = await cb.loadBooks();
      paintBooks(groups);
    } catch (e) {
      booksPanel.replaceChildren(h('div', { class: 'books-state', attrs: { role: 'alert' } },
        h('p', { class: 'state-title', text: cb.bookError(e) }),
        h('button', { class: 'btn btn-secondary', attrs: { type: 'button' }, text: 'Try again', on: { click: () => loadBooks() } })));
    }
  }
  function paintBooks(groups) {
    booksPanel.replaceChildren(getBookRow(), h('p', { class: 'books-note', text: 'Books bought from Google are locked by the publisher. Lector can read free and uploaded books.' }));
    const any = groups.some((g) => g.volumes.length);
    if (!any) booksPanel.append(h('p', { class: 'empty-sub center', text: 'No books on your shelves yet.' }));
    for (const g of groups) {
      if (!g.volumes.length) continue;
      booksPanel.append(
        h('h2', { class: 'label shelf-label', text: g.shelf.title }),
        h('ul', { class: 'lib-list book-list' }, g.volumes.map(bookRow)),
      );
    }
  }
  function bookRow(v) {
    const readable = !v.locked && v.format;
    const img = h('span', { class: 'cover' });
    if (v.cover) {
      const i = h('img', { attrs: { src: v.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' } });
      i.addEventListener('error', () => img.replaceChildren(icon('book', 22)));
      img.append(i);
    } else img.append(icon('book', 22));
    const action = readable
      ? h('button', { class: 'btn btn-secondary book-btn', attrs: { type: 'button', 'aria-label': `Read ${v.title}` }, on: { click: () => cb.onBookRead(v) } }, 'Read')
      : h('button', { class: 'btn btn-secondary book-btn is-locked', attrs: { type: 'button', 'aria-label': `Open ${v.title} in Play Books` }, on: { click: () => cb.onBookOpenInPlay(v) } }, icon('lock', 16), h('span', { text: 'Open in Play Books' }));
    return h('li', { class: 'lib-row book-row' },
      img,
      h('span', { class: 'lib-text' }, h('span', { class: 'lib-title', text: v.title }), h('span', { class: 'lib-meta', text: v.authors?.join(', ') || (readable ? v.format.toUpperCase() : 'Locked by the publisher') })),
      action);
  }

  paintSort();
  paintView();
  setFilter('all');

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
    setBooksConnected(on, { show = false } = {}) {
      booksOn = on;
      if (show) setFilter('books');
      else if (filter === 'books') loadBooks();
      paintList();
    },
    reloadBooks() { if (filter === 'books') loadBooks(); },
    /** Shelves for the chips and the reading state of each item: collections [{id, name, color}], records [{itemKey, collections, state}]. */
    setShelves({ collections = [], records = [] } = {}) {
      shelves = { collections, byKey: new Map(records.map((r) => [r.itemKey, r])) };
      paintList();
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
      if (filter !== 'all') { setFilter('all'); return true; }
      return false;
    },
    get filter() { return filter; },
  };
}
