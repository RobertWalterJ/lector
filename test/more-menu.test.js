// The reader's More menu: a few essentials in labelled groups, one icon per row, the destructive row last and apart.
import { describe, it, expect, vi } from 'vitest';
import { moreMenuItems } from '../mobile/web/lib/more-menu.js';

const base = (o = {}) => ({ hasContents: true, goTo: null, canAudiobook: false, canShareWhole: false, canShelve: true, canQueue: true, queued: false, academic: false, hasSetAside: false, canRemove: true, on: {}, ...o });
const rows = (items) => items.filter((i) => !i.heading);
const everything = base({ goTo: 'page', canAudiobook: true, canShareWhole: true, hasSetAside: true });

describe('the More menu', () => {
  it('is trimmed: a typical article has about ten rows, the fullest case at most fourteen (it was fifteen plus conditionals)', () => {
    expect(rows(moreMenuItems(base())).length).toBeLessThanOrEqual(10);
    expect(rows(moreMenuItems(everything)).length).toBeLessThanOrEqual(14);
  });
  it('groups the rows under headings', () => {
    const items = moreMenuItems(everything);
    expect(items.filter((i) => i.heading).map((i) => i.heading)).toEqual(['In this document', 'Share', 'Library', 'Reading']);
    expect(items[0].heading).toBe('In this document');
  });
  it('gives every row its own icon (the two bookmark rows and the two queue rows used to match)', () => {
    const icons = rows(moreMenuItems(everything)).map((r) => r.icon);
    expect(new Set(icons).size).toBe(icons.length);
  });
  it('puts Remove last, apart, and marks it destructive', () => {
    const items = moreMenuItems(everything);
    const last = items.at(-1);
    expect(last).toMatchObject({ id: 'remove', danger: true, separated: true, label: 'Remove from library' });
    expect(rows(items).filter((r) => r.danger)).toHaveLength(1);
  });
  it('leaves out what has a home in the player: Voice, Sleep timer, Show Up next, Play next', () => {
    const labels = rows(moreMenuItems(everything)).map((r) => r.label).join('|');
    expect(labels).not.toMatch(/Voice|Sleep|Show Up next|Play next/);
  });
  it('toggles Up next in one row', () => {
    expect(rows(moreMenuItems(base())).find((r) => r.id === 'queue').label).toBe('Add to Up next');
    expect(rows(moreMenuItems(base({ queued: true }))).find((r) => r.id === 'queue').label).toBe('Remove from Up next');
  });
  it('folds Go to page and Go to location into one row', () => {
    expect(rows(moreMenuItems(base({ goTo: 'page' }))).filter((r) => r.id === 'goTo').map((r) => r.label)).toEqual(['Go to page']);
    expect(rows(moreMenuItems(base({ goTo: 'location' }))).filter((r) => r.id === 'goTo').map((r) => r.label)).toEqual(['Go to location']);
    expect(rows(moreMenuItems(base())).some((r) => r.id === 'goTo')).toBe(false);
  });
  it('hands each row its handler, and the switch its change handler', () => {
    const on = { search: vi.fn(), academic: vi.fn(), remove: vi.fn() };
    const items = rows(moreMenuItems(base({ on })));
    items.find((r) => r.id === 'search').onSelect();
    items.find((r) => r.id === 'remove').onSelect();
    items.find((r) => r.id === 'academic').switch.onChange(true);
    expect(on.search).toHaveBeenCalled();
    expect(on.remove).toHaveBeenCalled();
    expect(on.academic).toHaveBeenCalledWith(true);
  });
  it('writes no em dashes', () => {
    expect(JSON.stringify(moreMenuItems(everything))).not.toMatch(/\u2014/);
  });
});
