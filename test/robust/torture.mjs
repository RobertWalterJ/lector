// SPDX-License-Identifier: GPL-3.0-or-later
// Torture corpus, through the whole app: every generated document in corpus.mjs is opened the way a person
// opens a file (the same code path as the Open button), and each must within its time budget either become
// readable or end in a plain on-screen error. Never a spinner that does not stop, a page error, or a locked screen.
// After every file the app is sent Back to the Library and must still answer.
//   node test/robust/torture.mjs [--only name] [--verbose]
import { args, inspect, launch, newPage, serve } from './lib.mjs';
import { CORPUS } from './corpus.mjs';

const A = args();
const only = A.opt('only');
const { url, close } = await serve();
const browser = await launch();
const t0 = Date.now();
const failures = [];
const page = await newPage(browser, { url });

for (const f of CORPUS.filter((c) => !only || c.name.includes(only))) {
  const bytes = f.make();
  const start = Date.now();
  await page.evaluate(([b64, name, mime]) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    window.__lector.openFile(bin, name, mime).catch(() => {});
  }, [Buffer.from(bytes).toString('base64'), f.name, f.mime]);
  let outcome = null;
  const deadline = start + f.budgetMs;
  while (Date.now() < deadline) {
    await page.waitForTimeout(150);
    const s = await page.evaluate(inspect);
    if (s.bad.length) { failures.push(`${f.name}: ${s.bad[0]}`); outcome = 'bad'; break; }
    if (!s.loading && s.errorShown) { outcome = 'error'; break; }
    if (!s.loading && (s.view === 'reader' || s.view === 'pages')) { outcome = 'open'; break; }
  }
  const took = Date.now() - start;
  if (!outcome) failures.push(`${f.name}: still opening after ${f.budgetMs} ms`);
  else if (outcome === 'open' && f.ok === false) failures.push(`${f.name}: opened but should have been refused`);
  else if (outcome === 'error' && f.ok === true) failures.push(`${f.name}: refused but should open`);
  if (A.flag('verbose')) console.log(`${f.name}: ${outcome} in ${took} ms`);
  if (page.errors.length) { failures.push(`${f.name}: ${page.errors[0]}`); page.errors.length = 0; }
  // Back out, and the app must be usable.
  for (let k = 0; k < 4; k++) { await page.evaluate(() => window.__lector.goBack()); await page.waitForTimeout(150); }
  const after = await page.evaluate(inspect);
  if (after.bad.length) failures.push(`${f.name}: after Back: ${after.bad[0]}`);
  if (after.view !== 'library') failures.push(`${f.name}: Back did not reach the Library (${after.view})`);
}

await browser.close();
await close();
const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (failures.length) { console.error(`torture FAILED (${secs} s)\n  ${failures.join('\n  ')}`); process.exit(1); }
console.log(`torture ok: ${CORPUS.filter((c) => !only || c.name.includes(only)).length} documents, ${secs} s`);
