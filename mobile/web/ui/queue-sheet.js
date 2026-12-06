// SPDX-License-Identifier: GPL-3.0-or-later
// The Up next sheet: what is reading now, then the queue. Drag a row by its handle to reorder (pointer
// events, or the arrow keys on the handle), swipe a row left to remove it, tap a row to read it now.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { haptic } from './controls.js';
import { openSheet } from './sheet.js';
import { itemTile, kindLabel } from './tile.js';
import { formatListen, listenMinutes, totalMinutes } from '../lib/listen-time.js';

const SLOT_MS = 150;
const EDGE = 64; // px from the top or bottom of the list where dragging scrolls it

/** "Paper · 12 min", or just "Paper" when the length is not known. */
export function metaLine(it, rate) {
  const t = formatListen(listenMinutes(it.sentences, rate));
  return t ? `${kindLabel(it)} · ${t}` : kindLabel(it);
}

/** "7 items · about 1 h 40 min". */
export function summaryLine(items, rate) {
  const n = items.length;
  const t = formatListen(totalMinutes(items, rate));
  return `${n} ${n === 1 ? 'item' : 'items'}${t ? ` · about ${t}` : ''}`;
}

/** Three bars that rise and fall while reading; still when paused or when motion is reduced. */
export function levelBars(playing) {
  return h('span', { class: `eq${playing ? '' : ' is-paused'}`, attrs: { 'aria-hidden': 'true' } }, h('span'), h('span'), h('span'));
}

/**
 * @param {{snapshot: () => {rows: object[], now: object | null, playing: boolean, rate: number},
 *   onPlay: (id: string) => void, onShowNow: () => void, onReorder: (from: number, to: number) => void,
 *   onRemove: (id: string) => void, onClear: () => void, onClose?: () => void}} cb
 */
export function openQueueSheet(cb) {
  let sheet = null;
  let body = null;
  let dragging = false;
  let nowBlock = null;
  let eq = null;
  const live = h('div', { class: 'visually-hidden', attrs: { role: 'status', 'aria-live': 'polite' } });
  const clearBtn = h('button', { class: 'btn-text q-clear', attrs: { type: 'button' }, text: 'Clear', on: { click: () => { haptic(8); cb.onClear(); } } });

  function nowRow(it, playing) {
    eq = levelBars(playing);
    return h('div', { class: 'q-now' },
      h('p', { class: 'label q-label', text: 'Now reading' }),
      h('button', { class: 'q-row-main q-now-btn', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Now reading: ${it.title || 'Untitled'}. Open the reader.` }, on: { click: () => cb.onShowNow() } },
        itemTile(it, 'q-tile'),
        h('span', { class: 'q-text' }, h('span', { class: 'q-title', text: it.title || 'Untitled' }), h('span', { class: 'q-meta', text: metaLine(it, snap.rate) })),
        eq));
  }

  let snap = { rows: [], now: null, playing: false, rate: 1 };

  function render() {
    snap = cb.snapshot();
    const { rows, now } = snap;
    sheet.setSub(rows.length ? summaryLine(rows, snap.rate) : '');
    sheet.setHeadAction(rows.length ? clearBtn : null);
    const kids = [live];
    nowBlock = null;
    eq = null;
    if (now) {
      nowBlock = nowRow(now, snap.playing);
      kids.push(nowBlock);
    }
    if (!rows.length) {
      kids.push(h('div', { class: 'q-empty' },
        h('span', { class: 'q-empty-icon', attrs: { 'aria-hidden': 'true' } }, icon('queue', 28)),
        h('p', { class: 'q-empty-text', text: 'Nothing up next. Press and hold items in your library, or use the reader menu, to line them up.' })));
    } else {
      if (now) kids.push(h('p', { class: 'label q-label q-label-next', text: 'Next' }));
      const list = h('ol', { class: 'q-list' });
      const els = [];
      rows.forEach((it, i) => { const li = row(it, i, rows.length, els); els.push(li); list.append(li); });
      kids.push(list);
    }
    body.replaceChildren(...kids);
  }

  function row(it, index, total, els) {
    const title = it.title || 'Untitled';
    const main = h('button', { class: 'q-row-main q-open', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Read ${title} now. Number ${index + 1} of ${total}.` } },
      itemTile(it, 'q-tile'),
      h('span', { class: 'q-text' }, h('span', { class: 'q-title', text: title }), h('span', { class: 'q-meta', text: metaLine(it, snap.rate) })));
    const grip = h('button', { class: 'q-grip', data: { sound: 'none' }, attrs: { type: 'button', 'aria-label': `Move ${title}`, 'aria-description': 'Drag, or press the up and down arrow keys, to change its place.' } }, icon('grip', 22));
    const front = h('div', { class: 'q-front' }, main, grip);
    const bg = h('span', { class: 'swipe-bg q-swipe-bg', attrs: { 'aria-hidden': 'true' } }, icon('trash', 22), h('span', { text: 'Remove' }));
    const li = h('li', { class: 'q-row', data: { id: it.id } }, bg, front);
    wireSwipe(li, front, main, it);
    wireDrag(li, grip, index, total, els, it);
    return li;
  }

  // ---- swipe left to remove (the same feel as the library rows)
  function wireSwipe(li, front, main, it) {
    let sx = 0, sy = 0, dx = 0, mode = '', pid = -1;
    const reset = () => { front.style.transition = 'transform 160ms cubic-bezier(.2,.8,.2,1)'; front.style.transform = ''; li.classList.remove('swiping'); };
    main.addEventListener('pointerdown', (e) => { if (e.button > 0) return; sx = e.clientX; sy = e.clientY; dx = 0; mode = ''; pid = e.pointerId; });
    main.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pid) return;
      const mx = e.clientX - sx;
      const my = e.clientY - sy;
      if (!mode) {
        if (Math.abs(my) > 10) mode = 'scroll';
        else if (Math.abs(mx) > 10) {
          if (mx < 0) { mode = 'swipe'; main.setPointerCapture?.(e.pointerId); li.classList.add('swiping'); } else mode = 'scroll';
        }
      }
      if (mode === 'swipe') {
        dx = Math.min(0, mx);
        front.style.transition = 'none';
        front.style.transform = `translateX(${dx}px)`;
      }
    });
    const end = (e) => {
      if (e.pointerId !== pid) return;
      pid = -1;
      if (mode !== 'swipe') return;
      if (dx < -Math.min(110, li.offsetWidth * 0.3) && e.type === 'pointerup') {
        haptic(8);
        front.style.transition = 'transform 140ms cubic-bezier(.2,.8,.2,1)';
        front.style.transform = `translateX(-${li.offsetWidth}px)`;
        const hgt = li.offsetHeight;
        li.style.height = `${hgt}px`;
        setTimeout(() => {
          li.style.transition = `height ${SLOT_MS}ms cubic-bezier(.2,.8,.2,1)`;
          li.style.overflow = 'hidden';
          requestAnimationFrame(() => { li.style.height = '0px'; });
          setTimeout(() => { cb.onRemove(it.id); if (sheet) render(); }, SLOT_MS);
        }, 140);
      } else reset();
    };
    main.addEventListener('pointerup', end);
    main.addEventListener('pointercancel', end);
    main.addEventListener('contextmenu', (e) => e.preventDefault());
    main.addEventListener('click', (e) => {
      if (mode === 'swipe') { e.preventDefault(); mode = ''; return; }
      cb.onPlay(it.id);
    });
  }

  // ---- drag by the handle, or the arrow keys on it
  function wireDrag(li, grip, index, total, els, it) {
    let d = null;
    grip.addEventListener('contextmenu', (e) => e.preventDefault());
    grip.addEventListener('click', (e) => e.preventDefault());
    grip.addEventListener('keydown', (e) => {
      const delta = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      if (!delta) return;
      e.preventDefault();
      const to = index + delta;
      if (to < 0 || to >= total) return;
      haptic(6);
      cb.onReorder(index, to);
      render();
      body.querySelector(`.q-row[data-id="${CSS.escape(it.id)}"] .q-grip`)?.focus({ preventScroll: false });
      live.textContent = `${it.title || 'Untitled'}, number ${to + 1} of ${total}.`;
    });
    grip.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || d) return;
      e.preventDefault();
      grip.setPointerCapture?.(e.pointerId);
      const step = li.getBoundingClientRect().height;
      d = { pid: e.pointerId, from: index, to: index, startY: e.clientY, y: e.clientY, startScroll: body.scrollTop, step, raf: 0 };
      dragging = true;
      haptic(8);
      li.classList.add('is-lifted');
      for (const o of els) if (o !== li) o.classList.add('is-sliding');
      loop();
    });
    grip.addEventListener('pointermove', (e) => {
      if (!d || e.pointerId !== d.pid) return;
      d.y = e.clientY;
      place();
    });
    const finish = (e) => {
      if (!d || e.pointerId !== d.pid) return;
      cancelAnimationFrame(d.raf);
      const { from, to, step } = d;
      const commit = e.type === 'pointerup' && to !== from;
      li.classList.add('is-settling');
      li.style.transform = commit ? `translateY(${(to - from) * step}px)` : '';
      li.classList.remove('is-lifted');
      d = null;
      setTimeout(() => {
        dragging = false;
        if (commit) { haptic(10); cb.onReorder(from, to); }
        if (sheet) render();
      }, SLOT_MS);
    };
    grip.addEventListener('pointerup', finish);
    grip.addEventListener('pointercancel', finish);

    function place() {
      const dy = d.y - d.startY + (body.scrollTop - d.startScroll);
      const lo = -d.from * d.step;
      const hi = (total - 1 - d.from) * d.step;
      const y = Math.max(lo - 8, Math.min(hi + 8, dy));
      li.style.transform = `translateY(${y}px) scale(1.02)`;
      const to = Math.max(0, Math.min(total - 1, Math.round(d.from + dy / d.step)));
      if (to !== d.to) {
        d.to = to;
        haptic(6);
        els.forEach((o, k) => {
          if (o === li) return;
          const shift = d.from < k && k <= to ? -d.step : to <= k && k < d.from ? d.step : 0;
          o.style.transform = shift ? `translateY(${shift}px)` : '';
        });
      }
    }
    function loop() {
      if (!d) return;
      const r = body.getBoundingClientRect();
      const top = Math.max(r.top, nowBlock ? nowBlock.getBoundingClientRect().bottom : r.top);
      let v = 0;
      if (d.y < top + EDGE) v = -Math.min(1, (top + EDGE - d.y) / EDGE) * 14;
      else if (d.y > r.bottom - EDGE) v = Math.min(1, (d.y - (r.bottom - EDGE)) / EDGE) * 14;
      if (v) { body.scrollTop += v; place(); }
      d.raf = requestAnimationFrame(loop);
    }
  }

  const api = openSheet({
    title: 'Up next',
    build(b, a) {
      body = b;
      sheet = a;
      b.classList.add('q-body');
      render();
    },
    onClose() { sheet = null; cb.onClose?.(); },
  });
  return {
    /** Re-draws from the latest list (not while a row is being dragged). */
    refresh() { if (sheet && !dragging) render(); },
    /** Animates the bars on the pinned row. */
    setPlaying(on) { eq?.classList.toggle('is-paused', !on); },
    close: () => api.close(),
  };
}
