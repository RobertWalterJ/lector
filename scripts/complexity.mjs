#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Cyclomatic complexity hotspots: the most complex functions in src/ and mobile/web/ (vendor excluded), measured with
// ESLint's `complexity` rule (McCabe: one per decision point). A threshold of 1 makes it report every function.
//   node scripts/complexity.mjs [--top 15] [--json]
import { ESLint } from 'eslint';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const top = argv.includes('--top') ? Number(argv[argv.indexOf('--top') + 1]) : 15;

const eslint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: true,
  overrideConfig: [
    { ignores: ['**/vendor/**', '**/_obsolete/**', '**/node_modules/**'] },
    { files: ['**/*.js'], languageOptions: { ecmaVersion: 2024, sourceType: 'module' }, rules: { complexity: ['warn', 1] } },
  ],
});
const results = await eslint.lintFiles(['src', 'mobile/web']);
const fns = [];
for (const r of results) {
  for (const m of r.messages) {
    const x = /^(.*?) has a complexity of (\d+)\./.exec(m.message);
    if (x) fns.push({ file: r.filePath.slice(ROOT.length + 1), line: m.line, name: x[1].replace(/^(Async )?(Arrow )?[Ff]unction\s*/, '').replace(/^Method /, '') || '(anonymous)', complexity: Number(x[2]) });
  }
}
fns.sort((a, b) => b.complexity - a.complexity);
const list = fns.slice(0, top);
if (argv.includes('--json')) console.log(JSON.stringify({ functions: fns.length, top: list }, null, 2));
else {
  console.log(`${fns.length} functions measured. Top ${top}:\n\n| # | Complexity | Function | Location |\n|---:|---:|---|---|`);
  list.forEach((f, i) => console.log(`| ${i + 1} | ${f.complexity} | ${f.name} | ${f.file}:${f.line} |`));
  const over = (n) => fns.filter((f) => f.complexity > n).length;
  console.log(`\nOver 10: ${over(10)}, over 20: ${over(20)}, over 40: ${over(40)}. Median ${fns[Math.floor(fns.length / 2)]?.complexity}.`);
}
