// SPDX-License-Identifier: GPL-3.0-or-later
// Settings is a short list of pages. Each row says what is on its page and, where it helps, the current value.
// Pure helpers: the screen (ui/settings.js) draws them and main.js hears Back through `up()`.
import { SPEED } from '../../../src/constants.js';

/** id, title, icon, and what the page holds (also the row's second line when there is no live value). */
export const SETTINGS_PAGES = Object.freeze([
  { id: 'reading', title: 'Reading', icon: 'text', about: 'Speed, skipping, pauses, PDFs' },
  { id: 'voices', title: 'Voices', icon: 'speaker', about: 'Choose and hear a voice' },
  { id: 'look', title: 'Look', icon: 'eye', about: 'Page colour, text size, spacing' },
  { id: 'library', title: 'Library and backup', icon: 'library', about: 'Tidying, backup, restore' },
  { id: 'sounds', title: 'Sounds', icon: 'timer', about: 'Cues, volume, room tone' },
  { id: 'about', title: 'About', icon: 'aside', about: 'Version, licences, updates' },
]);

export const pageById = (id) => SETTINGS_PAGES.find((p) => p.id === id) ?? null;

export const PAGE_NAMES = { white: 'White', paper: 'Paper', mist: 'Mist', night: 'Night' };

/** The second line of each row on the top page. Plain words, never empty. */
export function pageSummaries({ prefs, speed, voice = '', soundMode = 'full', version = '' }) {
  const spd = Number.isFinite(speed) ? `${Math.min(SPEED.MAX, Math.max(SPEED.MIN, speed)).toFixed(1)}\u00d7` : '1.0\u00d7';
  return {
    reading: `Speed ${spd}`,
    voices: voice || 'Phone voice',
    look: `${PAGE_NAMES[prefs.background] ?? 'White'}, ${prefs.size} px`,
    library: prefs.keepThirtyDays ? 'Finished items tidied after 30 days' : 'Nothing is tidied for you',
    sounds: { full: 'Full', simple: 'Simple', off: 'Off' }[soundMode] ?? 'Full',
    about: version ? `Lector ${version}` : 'Lector',
  };
}
