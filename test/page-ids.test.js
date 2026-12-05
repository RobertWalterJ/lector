import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (p) => readFileSync(join(src, p), 'utf8');
const strings = JSON.parse(read('_locales/en/strings.json'));

// Each page and the script that drives it. Element ids a script looks up must exist in its page, and
// every translation key a page names must exist, or the page breaks at start-up without any unit test noticing.
const PAGES = [
  { html: 'sidepanel/sidepanel.html', scripts: ['sidepanel/sidepanel.js'] },
  { html: 'welcome/welcome.html', scripts: ['welcome/welcome.js'] },
  { html: 'options/options.html', scripts: ['options/options.js'] },
];
const idsIn = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const idsLooked = (js) => [...js.matchAll(/(?:getElementById\(|\$\()\s*['"]([\w-]+)['"]\s*\)/g)].map((m) => m[1]);

describe.each(PAGES)('$html', ({ html, scripts }) => {
  const markup = read(html);
  it('has every element its script looks up by id', () => {
    const have = idsIn(markup);
    const missing = scripts.flatMap((s) => idsLooked(read(s))).filter((id) => !have.has(id));
    expect([...new Set(missing)]).toEqual([]);
  });

  it('names only translation keys that exist', () => {
    const keys = [...markup.matchAll(/data-i18n(?:-label|-title|-placeholder)?="([^"]+)"/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((k) => strings[k] === undefined)).toEqual([]);
  });

  it('has no duplicate ids', () => {
    const all = [...markup.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
  });
});

describe('translation keys used in code', () => {
  it('every literal t("key") used by a page script exists', () => {
    const files = ['sidepanel/sidepanel.js', 'welcome/welcome.js', 'options/options.js', 'sidepanel/ui/sheets.js', 'sidepanel/ui/voice-controls.js', 'sidepanel/ui/look-controls.js', 'sidepanel/ui/components.js'];
    const used = files.flatMap((f) => [...read(f).matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g)].map((m) => m[1]));
    expect([...new Set(used.filter((k) => strings[k] === undefined))]).toEqual([]);
  });
});
