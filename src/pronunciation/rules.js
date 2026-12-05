// SPDX-License-Identifier: GPL-3.0-or-later
// Builds the active rule set: enabled packs first, the user's entries last so they win.
import general from './packs/general.json';
import planning from './packs/ontario-planning-legal.json';
import housingFinance from './packs/housing-finance.json';
import environmentHeritage from './packs/environment-heritage.json';
import transportTransit from './packs/transport-transit.json';
import academicCitations from './packs/academic-citations.json';
import { compileRules } from './dictionary.js';

// Pack files are packaged and reviewed like code; they never download at runtime (spec 5.4).
// The order here is the order they are shown in Settings. The general pack is on by default.
export const PACKS = Object.freeze({
  [general.id]: general,
  [planning.id]: planning,
  [housingFinance.id]: housingFinance,
  [environmentHeritage.id]: environmentHeritage,
  [transportTransit.id]: transportTransit,
  [academicCitations.id]: academicCitations,
});
export const PACK_IDS = Object.freeze(Object.keys(PACKS));

export function buildCompiled(prefs, userEntries) {
  const layers = PACK_IDS.filter((id) => prefs.packs?.[id]).map((id) => PACKS[id].entries);
  layers.push(userEntries);
  return compileRules(layers);
}
