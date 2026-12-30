#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Looks every locked dependency up in the OSV database (https://osv.dev, the source Google's osv-scanner uses):
//   - npm: package-lock.json and mobile/package-lock.json (all packages, direct and transitive)
//   - Maven: the coordinates written in mobile/android/app/build.gradle and variables.gradle (Gradle has no lockfile here)
// Needs network access to api.osv.dev. Exit 1 when any vulnerability is found; 2 when OSV cannot be reached.
//   node scripts/osv-scan.mjs [--dev]   (--dev also checks dev dependencies; default is production only)
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const withDev = process.argv.includes('--dev');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function npmPackages(lockPath) {
  const lock = JSON.parse(read(lockPath));
  const out = [];
  for (const [path, p] of Object.entries(lock.packages ?? {})) {
    if (!path || !p.version || p.link) continue;
    if (!withDev && p.dev) continue;
    out.push({ ecosystem: 'npm', name: p.name ?? path.replace(/^.*node_modules\//, ''), version: p.version, source: lockPath });
  }
  return out;
}

function gradlePackages() {
  const vars = {};
  for (const m of read('mobile/android/variables.gradle').matchAll(/(\w+)\s*=\s*['"]([^'"]+)['"]/g)) vars[m[1]] = m[2];
  const gradle = read('mobile/android/app/build.gradle');
  const out = [];
  for (const m of gradle.matchAll(/(?:implementation|api|testImplementation|androidTestImplementation)\s+["']([\w.-]+):([\w.-]+):([^"']+)["']/g)) {
    const version = m[3].replace(/\$(\w+)/, (_, v) => vars[v] ?? '');
    if (version) out.push({ ecosystem: 'Maven', name: `${m[1]}:${m[2]}`, version, source: 'mobile/android/app/build.gradle' });
  }
  // Root build script plugins (Android Gradle plugin, Google services).
  for (const m of read('mobile/android/build.gradle').matchAll(/classpath\s+["']([\w.-]+):([\w.-]+):([^"']+)["']/g)) out.push({ ecosystem: 'Maven', name: `${m[1]}:${m[2]}`, version: m[3], source: 'mobile/android/build.gradle' });
  return out;
}

const pkgs = [...npmPackages('package-lock.json'), ...npmPackages('mobile/package-lock.json'), ...gradlePackages()];
const unique = [...new Map(pkgs.map((p) => [`${p.ecosystem}|${p.name}|${p.version}`, p])).values()];
console.log(`${unique.length} packages to check (${unique.filter((p) => p.ecosystem === 'npm').length} npm, ${unique.filter((p) => p.ecosystem === 'Maven').length} Maven).`);

async function post(path, body) {
  const r = await fetch(`https://api.osv.dev${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`OSV ${path}: HTTP ${r.status}`);
  return r.json();
}

try {
  const hits = [];
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const res = await post('/v1/querybatch', { queries: chunk.map((p) => ({ package: { name: p.name, ecosystem: p.ecosystem }, version: p.version })) });
    res.results.forEach((r, k) => { if (r.vulns?.length) hits.push({ pkg: chunk[k], ids: r.vulns.map((v) => v.id) }); });
  }
  if (!hits.length) { console.log('No known vulnerabilities (OSV).'); process.exit(0); }
  for (const h of hits) console.log(`VULNERABLE ${h.pkg.ecosystem} ${h.pkg.name}@${h.pkg.version} (${h.pkg.source}): ${h.ids.join(', ')}`);
  process.exit(1);
} catch (e) {
  console.error(`Could not reach OSV: ${e.message}`);
  process.exit(2);
}
