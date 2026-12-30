// SPDX-License-Identifier: GPL-3.0-or-later
// CSP Evaluator rules (scripts/csp-evaluate.mjs) applied to both shipped policies, plus the evaluator's own self-test.
import { describe, it, expect } from 'vitest';
import { evaluateCsp, loadPolicies } from '../../scripts/csp-evaluate.mjs';

describe('evaluator self-test', () => {
  const sev = (csp) => evaluateCsp(csp).map((f) => `${f.severity}:${f.directive}`);
  it('flags the classic mistakes', () => {
    expect(sev("default-src 'self'; script-src 'unsafe-inline'")).toContain('HIGH:script-src');
    expect(sev("script-src 'self' 'unsafe-eval'; object-src 'none'; base-uri 'none'")).toContain('HIGH:script-src');
    expect(sev("script-src *; object-src 'none'")).toContain('HIGH:script-src');
    expect(sev("script-src https://ajax.googleapis.com; object-src 'none'")).toContain('HIGH:script-src');
    expect(sev("script-src 'self'")).toContain('HIGH:object-src');
    expect(sev("script-src 'self'; object-src 'none'")).toContain('MEDIUM:base-uri');
    expect(sev('img-src *')).toContain('HIGH:script-src');
  });
  it('accepts a nonce next to unsafe-inline, as the evaluator does', () => {
    expect(sev("script-src 'unsafe-inline' 'nonce-abc'; object-src 'none'; base-uri 'none'")).not.toContain('HIGH:script-src');
  });
});

describe('shipped policies', () => {
  const policies = loadPolicies();
  it('both exist', () => { expect(policies.map((p) => p.csp.length > 20)).toEqual([true, true]); });
  for (const p of loadPolicies()) {
    describe(p.name, () => {
      const f = evaluateCsp(p.csp);
      it('has no HIGH or MEDIUM finding', () => expect(f.filter((x) => x.severity !== 'INFO'), JSON.stringify(f)).toEqual([]));
      it("allows scripts from 'self' only, with no eval", () => {
        const script = /script-src ([^;]+)/.exec(p.csp)[1].split(/\s+/);
        expect(script.sort()).toEqual(["'self'", "'wasm-unsafe-eval'"]);
      });
      it("sets object-src 'none', base-uri 'none' and form-action 'none'", () => {
        for (const d of ['object-src', 'base-uri', 'form-action']) expect(p.csp).toContain(`${d} 'none'`);
      });
    });
  }
  it('the app policy lets the page connect nowhere on the network', () => {
    const app = policies[0].csp;
    expect(/connect-src ([^;]+)/.exec(app)[1]).not.toMatch(/https?:|\*/);
  });
  it('the extension policy connects only to the pinned voice host and its CDN', () => {
    const hosts = /connect-src ([^;]+)/.exec(policies[1].csp)[1].split(/\s+/).filter((x) => x.startsWith('https:'));
    expect(hosts.sort()).toEqual(['https://*.hf.co', 'https://*.huggingface.co', 'https://huggingface.co']);
  });
  it('the extension asks for no host permissions', () => {
    const m = JSON.parse(require_manifest());
    expect(m.host_permissions ?? []).toEqual([]);
    expect(m.permissions.sort()).toEqual(['activeTab', 'contextMenus', 'scripting', 'sidePanel', 'storage']);
    expect(m.externally_connectable).toBeUndefined();
    expect(m.content_scripts).toBeUndefined();
  });
});

import { readFileSync } from 'node:fs';
function require_manifest() { return readFileSync('src/manifest.json', 'utf8'); }
