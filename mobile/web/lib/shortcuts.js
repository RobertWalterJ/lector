// SPDX-License-Identifier: GPL-3.0-or-later
// Home-screen shortcuts for the two items opened most recently. Pure helpers; main.js hands the
// result to the native ShareIn plugin.

export const SHORTCUT_COUNT = 2;
export const SHORT_LABEL_MAX = 24;
export const LONG_LABEL_MAX = 45;

/** Cuts a title to `max` characters at a word where that is sensible, with an ellipsis. */
export function trimLabel(title, max) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

/** The two most recently opened items, shaped for the native plugin: [{key, title, kind}]. */
export function recentShortcuts(items, count = SHORTCUT_COUNT) {
  return [...(items ?? [])]
    .filter((i) => i && i.id && (i.title || '').trim())
    .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))
    .slice(0, count)
    .map((i) => ({ key: i.id, title: String(i.title).trim(), kind: ['document', 'url', 'text'].includes(i.kind) ? i.kind : 'text' }));
}
