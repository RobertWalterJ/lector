// SPDX-License-Identifier: GPL-3.0-or-later
// One regression check per soft-lock or hang fixed in 0.9.1, in a real page. Each fails on 0.9.0.
//   node test/robust/regress.mjs
import { args, inspect, launch, layersUp, newPage, serve } from './lib.mjs';
import { CORPUS, pdfPages } from './corpus.mjs';

const A = args();
const { url, close } = await serve();
const browser = await launch();
const t0 = Date.now();
const failures = [];
const check = (cond, why) => { if (!cond) failures.push(why); };
const b64 = (u8) => Buffer.from(u8).toString('base64');
const PDF = b64(pdfPages(3));

/** Stands in for the PDF worker: 'error' fires onerror, 'silent' never answers. Set window.__workerMode before the open. */
function fakeWorkers() {
  const Real = window.Worker;
  window.__workers = { made: 0, ended: 0 };
  window.Worker = function (u, o) {
    const mode = window.__workerMode;
    if (String(u).includes('pdf-worker') && mode) {
      window.__workerMode = null;
      window.__workers.made++;
      const w = { terminate() { window.__workers.ended++; }, postMessage() { if (mode === 'error') setTimeout(() => w.onerror?.({ message: 'simulated crash', preventDefault() {} }), 30); }, addEventListener() {}, removeEventListener() {} };
      return w;
    }
    return new Real(u, o);
  };
}
const open = (page, b, name, mime = 'application/pdf') => page.evaluate(([x, n, m]) => { window.__lector.openFile(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)), n, m).catch(() => {}); }, [b, name, mime]);
const settle = async (page, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await page.waitForTimeout(100);
    const s = await page.evaluate(inspect);
    if (!s.loading && (s.errorShown || s.view === 'reader')) return s;
  }
  return null;
};
let scenarios = 0;
const run = async (name, fn, size = {}) => {
  scenarios++;
  const page = await newPage(browser, { url, init: fakeWorkers, ...size });
  try { await fn(page); } catch (e) { failures.push(`${name}: threw ${e.message}`); }
  if (page.errors.length) failures.push(`${name}: ${page.errors[0]}`);
  const s = await page.evaluate(inspect).catch(() => null);
  if (s?.bad.length) failures.push(`${name}: ${s.bad[0]}`);
  await page.ctx.close();
  if (A.flag('verbose')) console.log(`done: ${name}`);
};

await run('a crashed PDF worker ends in a plain error, and the next PDF opens', async (page) => {
  await page.evaluate(() => { window.__workerMode = 'error'; });
  await open(page, PDF, 'one.pdf');
  const s = await settle(page, 8000);
  check(s?.errorShown, 'a crashed PDF worker did not end in an error message');
  await page.evaluate(() => window.__lector.goBack());
  await open(page, PDF, 'two.pdf');
  const s2 = await settle(page, 15000);
  check(s2 && !s2.errorShown && s2.view === 'reader', 'the PDF after a crashed worker did not open');
});

await run('Back during a PDF that never answers returns to the Library at once and frees the next open', async (page) => {
  await page.evaluate(() => { window.__workerMode = 'silent'; });
  await open(page, PDF, 'silent.pdf');
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__lector.goBack());
  await page.waitForTimeout(300);
  const s = await page.evaluate(inspect);
  check(s.view === 'library' && !s.loading, `Back during a silent PDF did not reach the Library (${s.view}, loading ${s.loading})`);
  const ended = await page.evaluate(() => window.__workers.ended);
  check(ended >= 1, 'the silent PDF worker was not ended when the open was left');
  await open(page, PDF, 'next.pdf');
  const s2 = await settle(page, 15000);
  check(s2 && s2.view === 'reader', 'a PDF opened after leaving a silent one did not open');
});

await run('open A then B quickly: B wins, whatever the gap', async (page) => {
  await page.evaluate(async () => {
    const L = window.__lector;
    for (const [t, text] of [['Alpha', 'Alpha text. It is the first.'], ['Bravo', 'Bravo text. It is the second.']]) {
      await L.history.save({ kind: 'text', title: t, blocks: [{ id: 0, type: 'paragraph', text }], sentences: 2 });
    }
  });
  for (const gap of [0, 1, 1, 1, 2, 5, 15, 40, 90]) {
    const got = await page.evaluate(async (g) => {
      const L = window.__lector;
      L.showHome();
      const items = await L.history.list();
      const a = items.find((i) => i.title === 'Alpha');
      const b = items.find((i) => i.title === 'Bravo');
      L.openRecent(a.id);
      await new Promise((r) => setTimeout(r, g));
      L.openRecent(b.id);
      await new Promise((r) => setTimeout(r, 700));
      return L.controller.doc?.sentences?.[0]?.text ?? null;
    }, gap);
    check(typeof got === 'string' && got.startsWith('Bravo'), `open A then B with a ${gap} ms gap ended on ${JSON.stringify(got)}, not B`);
  }
});

await run('Escape closes a sheet even when focus is not inside it', async (page) => {
  await page.evaluate(() => window.__lector.openSettings());
  await page.waitForTimeout(500);
  await page.evaluate(() => { document.activeElement?.blur?.(); document.body.focus(); });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  const up = await page.evaluate(layersUp);
  const v = await page.evaluate(() => document.getElementById('app').dataset.view);
  check(up.sheets === 0 && up.popovers === 0 && v === 'library', `Escape with focus outside the sheet left ${JSON.stringify(up)} in view ${v}`);
});

await run('a file that fails shows no dead "Try again" button', async (page) => {
  await open(page, b64(CORPUS.find((c) => c.name === 'not-a-pdf.pdf').make()), 'bad.pdf');
  const s = await settle(page, 8000);
  check(s?.errorShown, 'a damaged PDF did not show an error');
  const retry = await page.evaluate(() => [...document.querySelectorAll('.reader-state button')].filter((b) => /try again/i.test(b.textContent) && b.offsetParent).length);
  check(retry === 0, 'a damaged file offered "Try again", which does nothing for a file');
});

await run('an uncaught error becomes a plain toast and the app carries on', async (page) => {
  page.errors.length = 0;
  await page.evaluate(() => { setTimeout(() => Promise.reject(new Error('simulated stray rejection')), 0); });
  await page.waitForTimeout(400);
  const toast = await page.evaluate(() => document.querySelector('.toast:not([hidden])')?.textContent ?? '');
  check(/carried on/i.test(toast), `no plain toast after an uncaught rejection (saw ${JSON.stringify(toast)})`);
  check((await page.evaluate(() => (window.__lectorFaults ?? []).length)) === 1, 'the fault was not recorded');
  page.errors.length = 0; // the stray rejection is the test, not a failure
});

await run('a sleep timer that was held while the screen was off still fires when the app is back', async (page) => {
  await page.evaluate(() => { const real = Date.now.bind(Date); window.__skew = 0; Date.now = () => real() + window.__skew; });
  await page.evaluate(() => window.__lector.open('One sentence here. Another one follows it.', { autoplay: false }));
  await page.waitForSelector('.block');
  await page.evaluate(() => window.__lector.setSleep(15));
  await page.evaluate(() => { window.__skew = 20 * 60_000; document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(300);
  const toast = await page.evaluate(() => document.querySelector('.toast:not([hidden])')?.textContent ?? '');
  check(/sleep timer finished/i.test(toast), `an overdue sleep timer did not fire on return (saw ${JSON.stringify(toast)})`);
});

await run('pasting far more text than the limit says so, and one huge line is kept in pieces', async (page) => {
  await page.evaluate(() => window.__lector.shared({ text: 'Another ordinary sentence here. '.repeat(100_000) }));
  await page.waitForSelector('.block', { timeout: 20000 });
  await page.waitForTimeout(400);
  const notice = await page.evaluate(() => { const n = document.querySelector('.reader-notice'); return n && !n.hidden ? n.textContent : ''; });
  check(/very long/i.test(notice), `a truncated paste showed no notice (saw ${JSON.stringify(notice)})`);
});


// ---- 0.9.3 UX scenarios: first run, Settings pages, error states, the More menu, layout at large text, 206 px and landscape ----
const text = (page, sel) => page.evaluate((q) => document.querySelector(q)?.textContent ?? '', sel);
const TEXT = 'The first sentence is here. The second one follows it. A third closes the paragraph.';
/** Scales every px font size in the style sheets, the way Android's font scale does (the reading text excepted). */
const scaleText = (page, f) => page.evaluate((k) => {
  const walk = (rules) => { for (const r of rules) { if (r.cssRules) walk(r.cssRules); if (r.style?.fontSize && /px$/.test(r.style.fontSize)) { r.__o ??= parseFloat(r.style.fontSize); r.style.setProperty('font-size', `${r.__o * k}px`); } } };
  for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch { /* cross-origin */ } }
}, f);

await run('first run: the empty Library teaches the loop, the sample plays, and the lesson goes once there is an item', async (page) => {
  const empty = await page.evaluate(() => { const e = document.querySelector('.empty'); return { hidden: e.hidden, text: e.textContent, steps: e.querySelectorAll('.fr-step').length }; });
  check(!empty.hidden && /Share from Chrome/.test(empty.text) && empty.steps === 3, 'the empty Library did not show the three ways in');
  check(/Hear how Lector reads/.test(empty.text), 'the empty Library offered no sample');
  await page.click('.fr-sample');
  await page.waitForSelector('.block', { timeout: 10000 });
  check(await page.evaluate(() => window.__lector.controller.doc.sentences.length > 3), 'the sample did not open');
  await page.evaluate(() => window.__lector.goBack());
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => ({ hidden: document.querySelector('.empty').hidden, rows: document.querySelectorAll('.lib-row').length, meta: document.querySelector('.lib-meta')?.textContent ?? '' }));
  check(after.hidden && after.rows === 1, 'the first-run lesson stayed once the Library had an item');
  check(!/null|undefined|today|ago/.test(after.meta), `the row meta is odd: ${after.meta}`);
});

await run('Settings is short pages: Back and Escape go up a level, then leave', async (page) => {
  await page.evaluate(() => window.__lector.openSettings());
  await page.waitForTimeout(400);
  const fit = await page.evaluate(() => { const e = document.querySelector('.settings-scroll'); return { content: e.firstElementChild.getBoundingClientRect().height, view: e.clientHeight }; });
  check(fit.content < fit.view, `the top of Settings is ${Math.round(fit.content)} px of content in a ${fit.view} px view: it scrolls, so it is not a short list`);
  await page.click('.set-pages [data-page="sounds"]');
  check((await text(page, '.screen-settings .bar-title')) === 'Sounds', 'a Settings row did not open its page');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check((await text(page, '.screen-settings .bar-title')) === 'Settings' && (await page.evaluate(() => document.getElementById('app').dataset.view)) === 'settings', 'Escape inside a Settings page did not go up one level');
  await page.click('.set-pages [data-page="reading"]');
  await page.evaluate(() => window.__lector.goBack()); // the system Back button
  await page.waitForTimeout(300);
  check((await text(page, '.screen-settings .bar-title')) === 'Settings', 'Back inside a Settings page did not go up one level');
  await page.evaluate(() => window.__lector.goBack());
  await page.waitForTimeout(300);
  check((await page.evaluate(() => document.getElementById('app').dataset.view)) === 'library', 'Back at the top of Settings did not leave it');
  await page.evaluate(() => window.__lector.openSettings());
  await page.click('.set-pages [data-page="sounds"]');
  check((await page.evaluate(() => document.querySelectorAll('.sound-lab, [aria-label^="Play "]').length)) === 0, 'the Sound lab is on the Sounds page');
});

await run('an error says what happened and what to do, hides the transport, and the header stops saying Opening', async (page) => {
  await open(page, b64(CORPUS.find((c) => c.name === 'not-a-pdf.pdf').make()), 'bad.pdf');
  const s = await settle(page, 8000);
  check(s?.errorShown, 'a damaged PDF did not show an error');
  const e = await page.evaluate(() => ({
    title: document.querySelector('.reader-state .state-title')?.textContent ?? '',
    sub: document.querySelector('.reader-state .state-sub')?.textContent ?? '',
    icon: Boolean(document.querySelector('.reader-state .state-art svg')),
    buttons: [...document.querySelectorAll('.reader-state button')].map((b) => b.textContent),
    header: document.querySelector('.reader-heading')?.textContent ?? '',
    transport: getComputedStyle(document.querySelector('.transport')).display,
  }));
  check(e.title && e.sub && e.icon, `the error lacked a title, a cause or an icon (${JSON.stringify(e)})`);
  check(e.buttons.includes('Open another file') && e.buttons.includes('Paste the text instead'), `the error offered no next step (${e.buttons})`);
  check(!/Opening/.test(e.header), `the header still says Opening (${e.header})`);
  check(e.transport === 'none', 'the transport stayed on screen under an error');
  await page.click('.reader-state button:has-text("Paste the text instead")');
  await page.waitForSelector('#sheet-root .sheet textarea', { timeout: 3000 });
});

await run('the More menu is short and grouped, Remove is last, and Up next sits in the expanded player', async (page) => {
  await page.evaluate((t) => window.__lector.open(t, { autoplay: false }), TEXT);
  await page.waitForSelector('.block');
  await page.click('[aria-label="More options"]');
  await page.waitForSelector('#sheet-root .action-list');
  const m = await page.evaluate(() => {
    const items = [...document.querySelectorAll('#sheet-root .action-list > li')];
    const rows = items.filter((li) => !li.classList.contains('action-group'));
    return { rows: rows.length, groups: items.length - rows.length, last: rows.at(-1)?.textContent ?? '', lastSep: rows.at(-1)?.classList.contains('is-separated'), labels: rows.map((r) => r.querySelector('.action-label')?.textContent ?? '') };
  });
  check(m.rows <= 11, `the More menu has ${m.rows} rows`);
  check(m.groups >= 3, 'the More menu is not grouped');
  check(/Remove from library/.test(m.last) && m.lastSep, 'Remove is not the last, separated row');
  check(!m.labels.some((l) => /Sleep timer|Voice$|Show Up next/.test(l)), `the More menu still holds ${m.labels.join(', ')}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.click('.pull-handle');
  await page.waitForTimeout(500);
  const np = await page.evaluate(() => [...document.querySelectorAll('.transport-extra .np-row')].map((r) => r.textContent));
  check(np.some((t) => /Sleep timer/.test(t)) && np.some((t) => /Up next/.test(t)), `the expanded player lacks Sleep timer or Up next (${np})`);
  // Speed has one home: the Aa sheet is for how the page looks.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.click('.aa-btn');
  await page.waitForSelector('#sheet-root .sheet');
  check((await page.evaluate(() => document.querySelectorAll('#sheet-root [aria-label="Speed"]').length)) === 0, 'the Aa sheet still has a speed control');
});

await run('library rows show progress and time left, and In progress counts only items that were started', async (page) => {
  await page.evaluate(async () => {
    const L = window.__lector;
    const long = Array.from({ length: 60 }, (_, i) => `This is sentence number ${i} of a longer text for the library.`).join(' ');
    for (const [t, pos] of [['Started', 20], ['Never read one', 0], ['Never read two', 0], ['Never read three', 0]]) {
      await L.open(`${t}. ${long}`, { title: t, position: pos });
      await new Promise((r) => setTimeout(r, 250));
      L.goBack();
      await new Promise((r) => setTimeout(r, 250));
    }
  });
  await page.waitForTimeout(500);
  const rows = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.lib-row')].map((r) => [r.querySelector('.lib-title').textContent, r.querySelector('.lib-meta').textContent])));
  check(/min left/.test(rows.Started ?? ''), `a started item shows no time left (${rows.Started})`);
  check(/Not started/.test(rows['Never read one'] ?? ''), `an unread item is not marked Not started (${rows['Never read one']})`);
  await page.click('.fbar-filter');
  await page.waitForSelector('[role="menuitemradio"]');
  const counts = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[role="menuitemradio"]')].map((b) => [b.textContent.replace(/\d+ items?$/, '').trim(), b.textContent.match(/(\d+) items?$/)?.[1]])));
  check(counts['In progress'] === '1' && counts['Not started'] === '3', `In progress counts ${counts['In progress']} and Not started ${counts['Not started']}, not 1 and 3`);
});

await run('at 206 px wide the play button stays round, the skips fit, and nothing scrolls sideways', async (page) => {
  await page.evaluate((t) => window.__lector.open(t, { autoplay: false }), TEXT);
  await page.waitForSelector('.block');
  const g = await page.evaluate(() => {
    const r = (q) => document.querySelector(q)?.getBoundingClientRect();
    const play = r('.play-btn');
    const btns = [...document.querySelectorAll('.transport-main button')].filter((b) => b.offsetParent);
    return { play: [Math.round(play.width), Math.round(play.height)], off: btns.filter((b) => { const x = b.getBoundingClientRect(); return x.left < 0 || x.right > innerWidth; }).length, n: btns.length, scrollX: document.documentElement.scrollWidth > innerWidth || document.querySelector('.transport').scrollWidth > document.querySelector('.transport').clientWidth };
  });
  check(g.play[0] === g.play[1], `the play button is ${g.play.join(' x ')}, not round`);
  check(g.off === 0, `${g.off} transport buttons are clipped at 206 px`);
  check(g.n >= 3 && g.n <= 4, `${g.n} transport buttons at 206 px (secondary controls should collapse)`);
  check(!g.scrollX, 'the transport scrolls sideways at 206 px');
  await page.click('.pull-handle');
  await page.waitForTimeout(500);
  const x = await page.evaluate(() => {
    const ex = document.querySelector('.transport-extra');
    const kids = [...ex.querySelectorAll('.np-speed > *, .np-chip, .np-row')].filter((b) => b.offsetParent);
    return { over: kids.filter((b) => { const q = b.getBoundingClientRect(); return q.right > innerWidth + 1 || q.left < -1; }).length, sx: ex.scrollWidth > ex.clientWidth + 1 };
  });
  check(x.over === 0 && !x.sx, 'the expanded player overflows sideways at 206 px');
}, { width: 206, height: 800 });

await run('in landscape the player is one slim row and most of the screen is text', async (page) => {
  await page.evaluate((t) => window.__lector.open(t.repeat(6), { autoplay: false }), TEXT);
  await page.waitForSelector('.block');
  const g = await page.evaluate(() => ({ t: document.querySelector('.transport').getBoundingClientRect().height, area: document.querySelector('.reading-area').getBoundingClientRect().height, h: innerHeight }));
  check(g.t <= g.h * 0.3, `the player takes ${Math.round(g.t)} of ${g.h} px in landscape`);
  check(g.area >= g.h * 0.55, `the text gets ${Math.round(g.area)} of ${g.h} px in landscape`);
}, { width: 915, height: 412 });

await run('at 160% text the segmented controls wrap instead of colliding, and Aa stays on screen', async (page) => {
  await page.evaluate((t) => window.__lector.open(t, { autoplay: false }), TEXT);
  await page.waitForSelector('.block');
  await scaleText(page, 1.6);
  const aa = await page.evaluate(() => { const b = document.querySelector('.aa-btn').getBoundingClientRect(); const m = document.querySelector('[aria-label="More options"]').getBoundingClientRect(); return { inside: b.left >= 0 && b.right <= innerWidth, apart: b.right <= m.left + 1 }; });
  check(aa.inside && aa.apart, 'the Aa button is clipped or collides with More at 160% text');
  await page.click('.aa-btn');
  await page.waitForSelector('#sheet-root .segmented');
  await scaleText(page, 1.6);
  const seg = await page.evaluate(() => [...document.querySelectorAll('#sheet-root .segmented')].map((s) => {
    const box = s.getBoundingClientRect();
    const kids = [...s.children].map((c) => c.getBoundingClientRect());
    const overlap = kids.some((a, i) => kids.some((b, j) => j > i && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
    const outside = kids.some((k) => k.right > box.right + 1 || k.left < box.left - 1);
    const clipped = [...s.children].some((c) => c.scrollWidth > c.clientWidth + 1);
    return { overlap, outside, clipped };
  }));
  check(seg.length > 0 && seg.every((x) => !x.overlap && !x.outside && !x.clipped), `a segmented control overflows at 160% text (${JSON.stringify(seg)})`);
}, { width: 400, height: 800 });

await run('Back on the Library does not throw in a browser', async (page) => {
  await page.evaluate(() => window.__lector.goBack());
  await page.waitForTimeout(200);
});

await browser.close();
await close();
const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (failures.length) { console.error(`regress FAILED (${secs} s)\n  ${failures.join('\n  ')}`); process.exit(1); }
console.log(`regress ok: ${scenarios} scenarios, ${secs} s`);
