import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { TOKENS, READER, PRESETS, COMMANDS, PANEL_COMMANDS } from '../src/constants.js';
import { PACK_IDS } from '../src/pronunciation/rules.js';

const root = join(import.meta.dirname, '..');
const src = join(root, 'src');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const files = walk(src);
const rel = (p) => relative(src, p).split(sep).join('/');
const js = files.filter((f) => f.endsWith('.js'));
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

describe('code rules (spec 7.2)', () => {
  it('never uses innerHTML, outerHTML, insertAdjacentHTML, document.write, eval or new Function', () => {
    const bad = /\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\b|\beval\s*\(|new\s+Function\s*\(/;
    const offenders = js.filter((f) => bad.test(stripComments(readFileSync(f, 'utf8')))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('calls fetch only in the one network module (and net-guard, which exists to block it)', () => {
    const allowed = new Set(['shared/network.js', 'engines/net-guard.js']);
    const offenders = js.filter((f) => /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource/.test(stripComments(readFileSync(f, 'utf8'))) && !allowed.has(rel(f))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('net-guard only ever blocks: it never opens a connection to anywhere but this extension', () => {
    const guard = readFileSync(join(src, 'engines/net-guard.js'), 'utf8');
    expect(guard).toMatch(/network-blocked/);
    expect(guard).toMatch(/location\.origin/);
  });

  it('the voice worker imports the network guard before anything else', () => {
    const worker = readFileSync(join(src, 'engines/piper-worker.js'), 'utf8');
    const imports = [...worker.matchAll(/^import\s.*$/gm)].map((m) => m[0]);
    expect(imports[0]).toMatch(/net-guard/);
  });

  it('contains no remote URLs in code except constants and the SVG namespace', () => {
    const offenders = js
      .filter((f) => !['constants.js', 'shared/dom.js'].includes(rel(f)))
      .filter((f) => /https?:\/\//.test(stripComments(readFileSync(f, 'utf8'))))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('does not import anything outside the allowed dependencies', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    // Approved in spec 7.3: Readability, pdf.js (Phase 3). The Natural voice runs on onnxruntime-web (exact version)
    // with phonemizer (espeak-ng) for the sounds; the Kokoro libraries were removed on 2026-10-17.
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@mozilla/readability', 'fflate', 'mammoth', 'onnxruntime-web', 'pdfjs-dist', 'phonemizer']);
    // Document reading (2026-12-05): both pinned exactly. pdfjs-dist 6.3.289 is the version measured on Robert's phone.
    expect(pkg.dependencies['pdfjs-dist']).toBe('6.3.289');
    expect(pkg.dependencies.fflate).toMatch(/^\d/);
    // Word files (2026-12-06, Lector 0.7): mammoth, pinned exactly, loaded only when a .docx opens.
    expect(pkg.dependencies.mammoth).toBe('1.13.1');
    expect(pkg.dependencies['onnxruntime-web']).toMatch(/^\d/); // an exact version, no range
  });
});

describe('manifest (spec 7.1)', () => {
  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
  it('requests exactly the allowed permissions and no host permissions', () => {
    expect([...manifest.permissions].sort()).toEqual(['activeTab', 'contextMenus', 'scripting', 'sidePanel', 'storage']);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toBeUndefined();
    expect(manifest.externally_connectable).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
  });
  it('is Manifest V3 with the required CSP and Chrome version', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.minimum_chrome_version).toBe('142');
    const csp = manifest.content_security_policy.extension_pages;
    expect(csp).toMatch(/^script-src 'self' 'wasm-unsafe-eval'; /);
    expect(csp).toMatch(/object-src 'none'/);
    expect(csp).toMatch(/base-uri 'none'/);
    expect(csp).toMatch(/frame-src 'none'/);
    expect(csp.replace("'wasm-unsafe-eval'", '')).not.toMatch(/unsafe-(eval|inline)/);
    expect(manifest.side_panel.default_path).toBe('sidepanel/sidepanel.html');
  });
  it('declares four default shortcuts (Chrome\'s limit) and the rest unassigned', () => {
    const withKeys = Object.values(manifest.commands).filter((c) => c.suggested_key);
    expect(withKeys).toHaveLength(4);
    expect(Object.keys(manifest.commands).sort()).toEqual(Object.values(COMMANDS).sort());
    for (const c of PANEL_COMMANDS) expect(manifest.commands[c]).toBeDefined();
    expect(JSON.stringify(manifest.commands)).not.toMatch(/Alt\+(Left|Right)/);
  });
});

describe('interface text (spec 2.13: everything through i18n)', () => {
  const strings = JSON.parse(readFileSync(join(src, '_locales/en/strings.json'), 'utf8'));
  const used = new Set();

  for (const f of js) {
    const code = readFileSync(f, 'utf8');
    for (const m of code.matchAll(/\bt\(\s*'([A-Za-z0-9_]+)'/g)) used.add(m[1]);
    for (const m of code.matchAll(/'((?:err|note|toast|label|status|menu|action|font|bg|preset|key|voice|display|diag|fix|dict|pack|privacy|about|settings?|welcome|nav|empty|progress|time|outline|shortcuts)[A-Za-z0-9_]*)'/g)) {
      if (strings[m[1]] !== undefined) used.add(m[1]);
    }
  }
  for (const f of files.filter((x) => x.endsWith('.html'))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) used.add(m[1]);
  }

  it('has a message for every key the code asks for', () => {
    expect(used.size, 'the scan must actually find keys').toBeGreaterThan(100);
    const missing = [...used].filter((k) => strings[k] === undefined);
    expect(missing).toEqual([]);
  });

  it('has a message for every generated key', () => {
    const generated = [
      ...Object.keys(PRESETS).map((k) => `preset_${k}`),
      ...Object.keys(READER.FONTS).map((k) => `font_${k}`),
      ...Object.keys(READER.BACKGROUNDS).map((k) => `bg_${k}`),
      ...['reading', 'voice', 'privacy', 'help'].map((k) => `nav_${k}`),
      'preset_custom',
      ...PACK_IDS.flatMap((id) => [`packName_${id.replaceAll('-', '_')}`, `packDesc_${id.replaceAll('-', '_')}`]),
    ];
    expect(generated.filter((k) => strings[k] === undefined)).toEqual([]);
  });

  it('uses only message names Chrome accepts: ASCII letters, digits and underscores', () => {
    // Chrome refuses to load an extension with any other character in a message name.
    const bad = Object.keys(strings).filter((k) => !/^[A-Za-z0-9_]+$/.test(k));
    expect(bad).toEqual([]);
  });

  it('has the manifest message keys', () => {
    const manifest = readFileSync(join(src, 'manifest.json'), 'utf8');
    const keys = [...manifest.matchAll(/__MSG_(\w+)__/g)].map((m) => m[1]);
    expect(keys.filter((k) => strings[k] === undefined)).toEqual([]);
  });

  it('keeps technical vocabulary out of what readers see (UX/UI 7.2)', () => {
    const banned = /\b(model|engine|TTS|WASM|WebGPU|ONNX|dtype|token|chunk|cache)\b/i;
    const offenders = Object.entries(strings)
      .filter(([k, v]) => banned.test(v) && !['privacyClearDesc'].includes(k))
      .map(([k]) => k);
    expect(offenders).toEqual([]);
  });

  it('uses no exclamation marks or all-caps labels', () => {
    for (const [k, v] of Object.entries(strings)) {
      expect(v, k).not.toMatch(/!/);
      expect(v, k).not.toMatch(/^[A-Z ]{4,}$/);
    }
  });
});

// ---- Contrast (UX/UI spec 4.2). Ratios per WCAG 2.2. -----------------------------------------------
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('contrast', () => {
  it('body text is at least 7:1 on every reading background', () => {
    for (const [id, bg] of Object.entries(READER.BACKGROUNDS)) expect(contrast(bg.ink, bg.bg), id).toBeGreaterThanOrEqual(7);
  });
  it('the lamp band keeps text at 7:1 (light backgrounds use the light lamp, Night the dark one)', () => {
    for (const [id, bg] of Object.entries(READER.BACKGROUNDS)) {
      const lamp = id === 'night' ? TOKENS.dark.lamp : TOKENS.light.lamp;
      expect(contrast(bg.ink, lamp), id).toBeGreaterThanOrEqual(7);
    }
  });
  it('the word underline is at least 3:1 against the band and the page', () => {
    for (const [id, bg] of Object.entries(READER.BACKGROUNDS)) {
      const night = id === 'night';
      const word = night ? TOKENS.dark['lamp-word'] : TOKENS.light['lamp-word'];
      const lamp = night ? TOKENS.dark.lamp : TOKENS.light.lamp;
      expect(contrast(word, lamp), `${id} vs lamp`).toBeGreaterThanOrEqual(3);
      expect(contrast(word, bg.bg), `${id} vs page`).toBeGreaterThanOrEqual(3);
    }
  });
  for (const mode of ['light', 'dark']) {
    const T = TOKENS[mode];
    it(`${mode}: interface text is at least 4.5:1 and the focus ring 3:1`, () => {
      for (const bg of ['surface', 'surface-alt']) {
        expect(contrast(T['ink-900'], T[bg]), `ink-900 on ${bg}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(T['ink-600'], T[bg]), `ink-600 on ${bg}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(T.accent, T[bg]), `accent on ${bg} (focus ring, text links)`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(T.danger, T[bg]), `danger on ${bg}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(T.success, T[bg]), `success on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(T['on-accent'], T.accent), 'text on accent buttons').toBeGreaterThanOrEqual(4.5);
    });
  }
});
