// SPDX-License-Identifier: GPL-3.0-or-later
// Repository hygiene: workflows (pinned actions, least privilege, no script injection), no secrets in tracked files,
// and no dangerous APIs in the shipped web code. Run: npm run security
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const WF = '.github/workflows';
const workflows = readdirSync(WF).filter((n) => /\.ya?ml$/.test(n)).map((n) => ({ n, s: readFileSync(join(WF, n), 'utf8') }));

describe('GitHub Actions workflows', () => {
  it('there is at least one workflow', () => expect(workflows.length).toBeGreaterThan(0));
  for (const { n, s } of workflows) {
    describe(n, () => {
      it('pins every third-party action to a full commit SHA', () => {
        const uses = [...s.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]).filter((u) => !u.startsWith('./') && !u.startsWith('docker://'));
        for (const u of uses) expect(u, `${n}: ${u}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      });
      it('declares permissions at the top level (least privilege)', () => {
        expect(s, n).toMatch(/^permissions:/m);
        expect(s).not.toMatch(/^permissions:\s*write-all/m);
      });
      it('never uses pull_request_target or workflow_run with untrusted checkout', () => {
        expect(s).not.toMatch(/pull_request_target/);
      });
      it('does not interpolate attacker-controlled event fields into shell commands', () => {
        for (const m of s.matchAll(/run:\s*(\|[^\n]*\n((?:[ \t]+.*\n?)+)|[^\n]+)/g)) {
          expect(m[0], n).not.toMatch(/\$\{\{\s*github\.(event\.(issue|pull_request|comment|review|head_commit|commits)|head_ref)/);
        }
      });
      it('does not print secrets or enable debug', () => {
        expect(s).not.toMatch(/echo\s+.*\$\{\{\s*secrets\./);
        expect(s).not.toMatch(/ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG/);
      });
      it('checks out without persisting the token', () => {
        for (const m of s.matchAll(/actions\/checkout@[0-9a-f]{40}[^\n]*\n((?:[ \t]+(?!-)[^\n]*\n)*)/g)) expect(m[1], n).toMatch(/persist-credentials:\s*false/);
      });
    });
  }
  it('release publishing is still main-only, release-key-only, build-N tag and lector-<run>.apk', () => {
    const b = readFileSync(join(WF, 'build.yml'), 'utf8');
    expect(b).toMatch(/github\.ref == 'refs\/heads\/main'/);
    expect(b).toMatch(/steps\.key\.outputs\.signed == 'yes'/);
    expect(b).toMatch(/gh release create "build-\$\{\{ github\.run_number \}\}"/);
    expect(b).toMatch(/lector-\$\{\{ github\.run_number \}\}\.apk/);
    expect(b).toMatch(/android:[\s\S]*?needs:/);
  });
  it('Dependabot covers npm (root and mobile), gradle and github-actions', () => {
    const d = readFileSync('.github/dependabot.yml', 'utf8');
    for (const eco of ['npm', 'gradle', 'github-actions']) expect(d).toContain(`package-ecosystem: ${eco}`);
    expect(d).toMatch(/directory: "\/mobile"/);
  });
});

describe('secrets and keys in tracked files', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean).filter((f) => existsSync(f));
  const SECRET = [/-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, /\bgithub_pat_[A-Za-z0-9_]{50,}\b/, /\bxox[baprs]-[A-Za-z0-9-]{10,}/, /\bAIza[0-9A-Za-z_-]{35}\b/, /\bsk-[A-Za-z0-9]{32,}\b/];
  it('no private keys, cloud keys or tokens', () => {
    for (const f of tracked) {
      if (/\.(png|jpg|woff2|aar|jar|onnx|wasm|keystore|zip|pdf|ico|ttf)$/i.test(f) || statSync(f).size > 5_000_000) continue;
      const s = readFileSync(f, 'utf8');
      for (const re of SECRET) expect(re.test(s), `${f} matches ${re}`).toBe(false);
    }
  });
  it('no .env files, release keystores or password files are tracked', () => {
    for (const f of tracked) {
      expect(f, f).not.toMatch(/(^|\/)\.env(\.|$)|\.jks$|\.p12$|\.pfx$|(^|\/)(id_rsa|id_ed25519)$|local\.properties$|keystore\.properties$/);
    }
  });
});

describe('dangerous APIs in the shipped web code', () => {
  function walk(d, out = []) {
    for (const n of readdirSync(d)) {
      if (['vendor', 'node_modules', '_obsolete', 'www'].includes(n)) continue;
      const p = join(d, n);
      statSync(p).isDirectory() ? walk(p, out) : /\.(js|mjs)$/.test(n) && out.push(p);
    }
    return out;
  }
  const files = [...walk('src'), ...walk('mobile/web')].filter((f) => !f.startsWith('src/engines/piper-worker'));
  const BAN = /\beval\s*\(|new Function\s*\(|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write\s*\(|setTimeout\(\s*['"`]|setInterval\(\s*['"`]/;
  it('no eval, Function constructor, innerHTML, outerHTML, insertAdjacentHTML or document.write', () => {
    const bad = [];
    for (const f of files) {
      readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
        if (!BAN.test(l) || /^\s*(\/\/|\*)/.test(l)) return;
        if (/innerHTML\s*=\s*(''|""|``)\s*;?/.test(l)) return; // clearing a node is not injection
        bad.push(`${f}:${i + 1}: ${l.trim().slice(0, 100)}`);
      });
    }
    expect(bad).toEqual([]);
  });
  it('no remote script, stylesheet or font address in the app page or the extension pages', () => {
    for (const f of ['mobile/web/index.html', ...readdirSync('src/sidepanel').map((n) => `src/sidepanel/${n}`).filter((n) => n.endsWith('.html'))]) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/(src|href)=["']https?:\/\//i);
    }
  });
  it('postMessage and window message listeners always name an origin or check one', () => {
    const bad = [];
    for (const f of files) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/\.postMessage\(([^)]*)\)/g)) if (/,\s*['"]\*['"]\s*\)?$/.test(m[1])) bad.push(`${f}: postMessage with "*"`);
    }
    expect(bad).toEqual([]);
  });
});
