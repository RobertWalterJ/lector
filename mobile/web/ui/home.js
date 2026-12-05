// SPDX-License-Identifier: GPL-3.0-or-later
// Home: the paste box is the hero, with the recent items below it.
import { h } from '../../../src/shared/dom.js';
import { HISTORY } from '../lib/history.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

const DAY = 86_400_000;

export function relativeDay(ts, now = Date.now()) {
  const start = (t) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(ts)) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/**
 * @param {{onRead: (text: string) => void, onFile: (file: File) => void, onOpen: (id: string) => void, onRemove: (id: string) => void,
 *          onClear: () => void, onSettings: () => void}} cb
 */
export function createHome(cb) {
  const field = h('textarea', {
    class: 'paste',
    attrs: { id: 'paste', rows: 6, placeholder: 'Paste text or a web link', 'aria-label': 'Paste text or a web link', autocapitalize: 'sentences', spellcheck: 'false' },
  });
  const readBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button', disabled: true } }, 'Read aloud');
  const sync = () => {
    readBtn.disabled = !field.value.trim();
  };
  field.addEventListener('input', sync);
  readBtn.addEventListener('click', () => {
    const text = field.value.trim();
    if (!text) return;
    cb.onRead(text);
  });

  // A hidden file input behind a tactile button: PDF, EPUB, Word and text files.
  const picker = h('input', {
    class: 'visually-hidden',
    attrs: {
      type: 'file', id: 'doc-input', tabindex: '-1', 'aria-hidden': 'true',
      accept: '.pdf,.epub,.docx,.txt,.md,application/pdf,application/epub+zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain',
    },
  });
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (file) cb.onFile(file);
  });
  const docBtn = h('button', { class: 'btn btn-secondary btn-doc', attrs: { type: 'button' }, on: { click: () => picker.click() } }, icon('file', 22), h('span', { text: 'Open a document' }));

  const settingsBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Voice and look' }, on: { click: () => cb.onSettings() } }, icon('sliders', 24));
  const list = h('ul', { class: 'recent-list' });
  const recent = h('section', { class: 'recent', attrs: { 'aria-labelledby': 'recent-label' } });

  const el = h('section', { class: 'screen screen-home', attrs: { 'aria-label': 'Home' } },
    h('header', { class: 'bar' }, h('h1', { class: 'wordmark', text: 'Lector' }), settingsBtn),
    h('main', { class: 'home-scroll' },
      h('div', { class: 'column' },
        h('label', { class: 'visually-hidden', attrs: { for: 'paste' }, text: 'Paste text or a web link' }),
        field,
        h('div', { class: 'paste-actions' }, readBtn),
        docBtn,
        picker,
        h('p', { class: 'hint', text: 'Or share a page or a document from another app: Share, then Lector.' }),
        recent,
      ),
    ),
  );

  function refresh(items) {
    recent.replaceChildren();
    recent.append(h('h2', { class: 'label', attrs: { id: 'recent-label' }, text: 'Recent' }));
    if (!items.length) {
      recent.append(h('div', { class: 'empty' }, h('p', { class: 'empty-title', text: 'Nothing here yet.' }), h('p', { class: 'empty-sub', text: 'Pages, documents and text will wait here.' })));
      return;
    }
    list.replaceChildren(...items.map(row));
    recent.append(
      list,
      h('p', { class: 'fine', text: `Kept on this phone for ${HISTORY.MAX_AGE_DAYS} days.` }),
      h('div', { class: 'center' }, h('button', { class: 'btn-text', attrs: { type: 'button' }, text: 'Clear recent items', on: { click: () => confirmClear(items.length) } })),
    );
  }

  function row(it) {
    const total = it.sentences || 0;
    const at = Math.min(total, (it.position ?? 0) + 1);
    const pct = total > 1 ? Math.round(((it.position ?? 0) / (total - 1)) * 100) : 0;
    const where = !total ? '' : (it.position ?? 0) === 0 ? 'Not started' : `Sentence ${at} of ${total}`;
    const title = it.title || 'Untitled';
    const progress = h('div', { class: 'progress', attrs: { role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct } }, h('span', { attrs: { style: `width:${pct}%` } }));
    return h('li', { class: 'recent-row' },
      h('button', { class: 'recent-open', attrs: { type: 'button' }, on: { click: () => cb.onOpen(it.id) } },
        h('span', { class: 'recent-title', text: title }),
        h('span', { class: 'recent-meta', text: [it.kind === 'url' || it.kind === 'document' ? it.source : 'Pasted text', relativeDay(it.openedAt)].filter(Boolean).join(' · ') }),
        where ? h('span', { class: 'recent-where' }, progress, h('span', { text: where })) : null,
      ),
      h('button', { class: 'icon-btn recent-remove', attrs: { type: 'button', 'aria-label': `Remove ${title}` }, on: { click: () => cb.onRemove(it.id) } }, icon('x', 20)),
    );
  }

  function confirmClear(n) {
    openSheet({
      title: `Clear all ${n} recent ${n === 1 ? 'item' : 'items'}?`,
      small: true,
      build(body, api) {
        body.append(
          h('p', { class: 'sheet-text', text: 'This cannot be undone.' }),
          h('div', { class: 'sheet-actions' },
            h('button', { class: 'btn btn-secondary', attrs: { type: 'button' }, text: 'Keep', on: { click: api.close } }),
            h('button', { class: 'btn btn-danger', attrs: { type: 'button' }, text: 'Clear', on: { click: () => { api.close(); cb.onClear(); } } }),
          ),
        );
      },
    });
  }

  return {
    el,
    refresh,
    clearField() {
      field.value = '';
      sync();
    },
  };
}
