// SPDX-License-Identifier: GPL-3.0-or-later
// The reader's More menu: what is in it, in which groups, in which order. Kept apart from main.js so the shape is tested:
// a few essentials in labelled groups, one icon per row, and the one destructive row last and set apart.
// Speed, Voice, Sleep timer and Up next live in the expanded player (ui/playback-options.js), not here.

/**
 * @param {{
 *   hasContents?: boolean, goTo?: 'page'|'location'|null, canAudiobook?: boolean, canShareWhole?: boolean,
 *   canShelve?: boolean, queued?: boolean, canQueue?: boolean, academic: boolean, hasSetAside?: boolean, canRemove?: boolean,
 *   on: Record<string, Function>
 * }} c  `on` holds one handler per row id: contents, goTo, notes, search, bookmark, sharePassage, shareWhole,
 *   audiobook, shelf, queue, hideBars, academic (receives the new value), setAside, remove
 * @returns {Array<{heading: string} | {icon: string, label: string, detail?: string, danger?: boolean, separated?: boolean,
 *   onSelect?: Function, switch?: {value: boolean, onChange: Function}, id: string}>}
 */
export function moreMenuItems(c) {
  const on = c.on ?? {};
  const row = (id, icon, label, extra = {}) => ({ id, icon, label, onSelect: on[id], ...extra });
  const out = [];
  const group = (heading, rows) => { const list = rows.filter(Boolean); if (list.length) out.push({ heading }, ...list); };

  group('In this document', [
    c.hasContents !== false ? row('contents', 'list', 'Contents') : null,
    c.goTo ? row('goTo', 'file', c.goTo === 'location' ? 'Go to location' : 'Go to page') : null,
    row('search', 'search', 'Search in text'),
    row('notes', 'bookmark', 'Bookmarks and highlights'),
    row('bookmark', 'bookmarkPlus', 'Add bookmark'),
  ]);
  group('Share', [
    row('sharePassage', 'share', 'Share a passage'),
    c.canShareWhole ? row('shareWhole', 'external', 'Share this') : null,
    c.canAudiobook ? row('audiobook', 'headphones', 'Export as audiobook') : null,
  ]);
  group('Library', [
    c.canShelve ? row('shelf', 'shelf', 'Add to shelf') : null,
    c.canQueue ? row('queue', c.queued ? 'x' : 'listEnd', c.queued ? 'Remove from Up next' : 'Add to Up next') : null,
  ]);
  group('Reading', [
    row('hideBars', 'focus', 'Hide the bars'),
    { id: 'academic', icon: 'graduation', label: 'Academic mode', detail: 'Skips citations, bracketed numbers and web addresses.', switch: { value: Boolean(c.academic), onChange: on.academic } },
    c.hasSetAside ? row('setAside', 'aside', 'What was set aside') : null,
  ]);
  if (c.canRemove !== false) out.push(row('remove', 'trash', 'Remove from library', { danger: true, separated: true }));
  return out;
}
