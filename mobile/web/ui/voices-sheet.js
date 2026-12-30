// SPDX-License-Identifier: GPL-3.0-or-later
// The Voices screen (Android app only): the phone's own voices, and natural voices that download once
// and then work offline. Each shows its size, can be heard before it is used, installed with progress,
// and removed. The reader (lib/native-reader.js) does the work; this only draws and reports.
import { h } from '../../../src/shared/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { section } from './quick-sheet.js';
import { speedNote } from '../lib/now-playing.js';

export const SAMPLE_TEXT = 'Hello. This is how I will read to you.';

const INSTALL_ERRORS = {
  'hash-mismatch': "That download didn't check out, so Lector threw it away. Try again.",
  incomplete: 'The download stopped early. Try again when the connection is steadier.',
  canceled: 'Download cancelled.',
  storage: "There isn't enough room on this phone for that voice.",
  busy: 'Another voice is still downloading. Wait for it, or cancel it first.',
  'unknown-voice': "Lector doesn't know that voice.",
};
/** Plain words for what installVoice() rejects with. */
export function installErrorCopy(e) {
  const code = typeof e === 'string' ? e : (e?.code ?? e?.message ?? '');
  if (INSTALL_ERRORS[code]) return INSTALL_ERRORS[code];
  const http = /^http-(\d+)/.exec(code);
  if (http) return `The download server answered with an error (${http[1]}). Try again later.`;
  return "That voice couldn't be downloaded. Check your connection and try again.";
}

/** What to tell someone before a download: how big it is, that it is heard after, and that Wi-Fi is kinder. */
export function downloadNote(v) {
  const size = sizeLabel(v?.sizeMB);
  const big = Number(v?.sizeMB) >= 100;
  return `${size ? `A ${size} download. ` : ''}You can hear a sample once it is on this phone.${big ? ' Wi-Fi is best.' : ''}`;
}

/** "99 MB", "1.2 GB". */
export function sizeLabel(mb) {
  const n = Number(mb);
  if (!(n > 0)) return '';
  return n >= 1000 ? `${(n / 1000).toFixed(1)} GB` : `${Math.round(n)} MB`;
}

let names = null;
function languageName(lang) {
  const code = String(lang || '').replace('_', '-');
  if (!code) return '';
  try {
    names ??= new Intl.DisplayNames(['en-CA'], { type: 'language', languageDisplay: 'standard' });
    return names.of(code) || code;
  } catch {
    return code;
  }
}
const looksLikeCode = (name) => /^[a-z]{2,3}([-_][A-Za-z0-9]+)+$/.test(String(name ?? '').trim());

/**
 * Splits the plugin's list into what the screen shows. Pure, so it is tested.
 * @param {object[]} voices  [{id, name, engine, lang, installed, sizeMB, quality, pack}]
 * @param {{phoneLanguage?: string, selected?: string, showAll?: boolean}} [o]
 */
export function groupVoices(voices, { phoneLanguage = 'en', selected = '', showAll = false } = {}) {
  // Best and quick first: Supertonic ("studio"), then Piper ("good"), then the slower Kokoro ("natural"). Array sort is stable, so the plugin's order holds within each group.
  const rank = (v) => (v.quality === 'studio' ? 0 : v.quality === 'natural' ? 2 : 1);
  const all = voices.filter((v) => v.engine === 'neural').sort((a, b) => rank(a) - rank(b));
  // Kokoro ("natural") is too slow to keep pace on most phones: it gets its own list further down.
  const neural = all.filter((v) => v.quality !== 'natural');
  const slow = all.filter((v) => v.quality === 'natural');
  const system = voices.filter((v) => v.engine !== 'neural');
  const base = String(phoneLanguage).toLowerCase().split('-')[0];
  const local = system.filter((v) => String(v.lang || '').toLowerCase().replace('_', '-').startsWith(base) || v.id === selected);
  const shown = showAll || !local.length ? system : local;
  const counts = new Map();
  const named = shown.map((v) => {
    if (looksLikeCode(v.name)) {
      const n = (counts.get(v.lang) ?? 0) + 1;
      counts.set(v.lang, n);
      return { ...v, label: languageName(v.lang) || 'Phone voice', detail: `Voice ${n}` };
    }
    return { ...v, label: v.name, detail: languageName(v.lang) };
  });
  return { neural, slow, system: named, hiddenSystem: system.length - shown.length };
}

/**
 * @param {{controller: object, getVoiceId: () => string, onSelect: (id: string) => void,
 *   onSample: (id: string) => Promise<void>|void, onChanged?: () => void, say?: (m: string) => void}} o
 *   controller: the NativeReader (voices, installVoice, cancelVoiceInstall, removeVoice, on('voice-progress')).
 */
export function openVoicesSheet(o) {
  let off = null;
  return openSheet({
    title: 'Voices',
    onClose: () => off?.(),
    build(body) {
      const phoneLanguage = navigator.language || 'en';
      let all = [];
      let selected = o.getVoiceId();
      let showAll = false;
      const busy = new Map(); // pack -> {fraction, phase}
      const note = h('p', { class: 'view-note', attrs: { role: 'status', 'aria-live': 'polite' } });
      const holder = h('div', {});
      body.append(
        h('p', { class: 'sheet-text', text: "Natural voices sound more like a person. Each downloads once, then reads with no connection. Lector checks every file before it uses it." }),
        holder,
        note,
      );
      const say = (m) => { note.textContent = m; o.say?.(m); };

      const packMates = (v) => all.filter((x) => x.pack && x.pack === v.pack && x.id !== v.id).map((x) => x.name);

      function neuralRow(v) {
        const on = selected === v.id;
        const prog = v.pack ? busy.get(v.pack) : null;
        const mates = packMates(v);
        const detail = [v.installed ? 'On this phone' : `${sizeLabel(v.sizeMB)} download`, speedNote(v), languageName(v.lang)].filter(Boolean).join(' · ');
        const actions = h('div', { class: 'voice2-actions' });
        const row = h('div', { class: `voice2${on ? ' is-on' : ''}`, attrs: { 'data-voice': v.id } },
          h('div', { class: 'voice2-top' },
            h('span', { class: 'voice-name' }, h('span', { class: 'voice-label', text: v.name }), h('span', { class: 'voice-detail', text: detail })),
            on ? h('span', { class: 'voice-check', attrs: { 'aria-label': 'In use' } }, icon('check', 22)) : null),
          mates.length && !v.installed ? h('p', { class: 'voice2-note', text: mates.length > 3 ? `Comes in one download with ${mates.length} other voices.` : `Comes in one download with ${mates.join(' and ')}.` }) : null,
          actions);
        if (prog) {
          const pct = Math.round(prog.fraction * 100);
          actions.append(
            h('div', { class: 'prog-track', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': `Downloading ${v.name}` } }, h('span', { class: 'prog-fill', attrs: { style: `width:${pct}%` } })),
            h('p', { class: 'prog-label', text: prog.phase === 'verify' ? 'Checking the file…' : prog.phase === 'unpack' ? 'Unpacking…' : `Downloading ${pct}%` }),
            h('button', { class: 'btn btn-secondary voice2-btn', attrs: { type: 'button' }, text: 'Cancel', on: { click: () => o.controller.cancelVoiceInstall(v.id).catch(() => {}) } }));
        } else if (v.installed) {
          actions.append(...[
            on ? null : h('button', { class: 'btn btn-secondary voice2-btn', attrs: { type: 'button' }, text: 'Use this voice', on: { click: () => { selected = v.id; o.onSelect(v.id); paint(); } } }),
            h('button', { class: 'btn btn-secondary voice2-btn', attrs: { type: 'button' }, on: { click: () => sample(v) } }, icon('speaker', 18), h('span', { text: 'Hear a sample' })),
            h('button', { class: 'btn-text voice2-remove', attrs: { type: 'button', 'aria-label': `Remove ${v.name}, frees ${sizeLabel(v.sizeMB)}` }, text: `Remove (${sizeLabel(v.sizeMB)})`, on: { click: () => remove(v) } }),
          ].filter(Boolean)); // append() would print a null as the word "null"
        } else {
          // No sample ships with the app, so say plainly that it can be heard after the download, and how big that is.
          actions.append(
            h('p', { class: 'voice2-note', text: downloadNote(v) }),
            h('button', { class: 'btn btn-secondary voice2-btn', attrs: { type: 'button', 'aria-label': `Download ${v.name}, ${sizeLabel(v.sizeMB)}` }, on: { click: () => install(v) } }, icon('download', 18), h('span', { text: `Download ${sizeLabel(v.sizeMB)}` })));
        }
        return row;
      }

      function systemRow(v) {
        const on = selected === v.id;
        return h('button', {
          class: 'voice-row', attrs: { type: 'button', role: 'radio', 'aria-checked': String(on), 'data-voice': v.id },
          on: { click: () => { selected = v.id; o.onSelect(v.id); o.onSample(v.id); paint(); } },
        },
        h('span', { class: 'voice-name' }, h('span', { class: 'voice-label', text: v.label }), h('span', { class: 'voice-detail', text: v.detail })),
        on ? h('span', { class: 'voice-check' }, icon('check', 22)) : null);
      }

      function paint() {
        const g = groupVoices(all, { phoneLanguage, selected, showAll });
        const sysBox = h('div', { class: 'voice-list', attrs: { role: 'radiogroup', 'aria-label': 'Phone voices' } });
        if (!g.system.length) sysBox.append(h('p', { class: 'muted pad', text: 'No phone voices found. Install one in Android Settings, then come back.' }));
        g.system.forEach((v) => sysBox.append(systemRow(v)));
        if (g.hiddenSystem > 0) sysBox.append(h('button', { class: 'btn-text voice-more', attrs: { type: 'button' }, text: 'Show voices in other languages', on: { click: () => { showAll = true; paint(); } } }));
        holder.replaceChildren(
          section('Natural voices', ...(g.neural.length ? g.neural.map(neuralRow) : [h('p', { class: 'muted pad', text: 'No natural voices are available.' })])),
          section('Your phone’s voices', sysBox),
          ...(g.slow.length ? [section('Slower voices', h('p', { class: 'muted pad', text: 'These sound natural but are too slow for most phones, so reading can pause between phrases.' }), ...g.slow.map(neuralRow))] : []),
        );
      }

      async function sample(v) {
        try { await o.onSample(v.id); } catch { say("Couldn't play that sample."); }
      }
      async function install(v) {
        say('');
        busy.set(v.pack, { fraction: 0, phase: 'download' });
        paint();
        try {
          await o.controller.installVoice(v.id);
          say(`${v.name} is ready.`);
          v.installed = true;
          all.filter((x) => x.pack === v.pack).forEach((x) => { x.installed = true; });
          o.onChanged?.();
        } catch (e) {
          say(installErrorCopy(e));
        } finally {
          busy.delete(v.pack);
          paint();
        }
      }
      async function remove(v) {
        try {
          await o.controller.removeVoice(v.id);
          all.filter((x) => x.pack === v.pack).forEach((x) => { x.installed = false; });
          if (all.some((x) => x.pack === v.pack && x.id === selected)) {
            selected = 'system:default';
            o.onSelect(selected);
          }
          say(`${v.name} was removed.`);
          o.onChanged?.();
        } catch {
          say("Couldn't remove that voice.");
        }
        paint();
      }

      off = o.controller.on('voice-progress', (e) => {
        if (!e?.pack || !busy.has(e.pack)) return;
        busy.set(e.pack, { fraction: e.fraction ?? 0, phase: e.phase });
        // Only the bar moves: repainting the whole list on every event would drop focus.
        const rows = holder.querySelectorAll('.voice2');
        rows.forEach((r) => {
          const v = all.find((x) => x.id === r.dataset.voice);
          if (!v || v.pack !== e.pack) return;
          const fill = r.querySelector('.prog-fill');
          const label = r.querySelector('.prog-label');
          const pct = Math.round((e.fraction ?? 0) * 100);
          if (fill) fill.style.width = `${pct}%`;
          r.querySelector('.prog-track')?.setAttribute('aria-valuenow', String(pct));
          if (label) label.textContent = e.phase === 'verify' ? 'Checking the file…' : e.phase === 'unpack' ? 'Unpacking…' : `Downloading ${pct}%`;
        });
      });

      holder.append(h('p', { class: 'muted pad', text: 'Looking for voices…' }));
      Promise.resolve(o.controller.voices()).then((list) => {
        all = Array.isArray(list) ? list : [];
        selected = o.getVoiceId();
        if (!all.some((v) => v.id === 'system:default') && !all.some((v) => v.engine !== 'neural')) all.unshift({ id: 'system:default', name: 'Phone default', engine: 'system', lang: phoneLanguage, installed: true });
        paint();
      }).catch(() => { holder.replaceChildren(h('p', { class: 'muted pad', text: "Couldn't list the voices just now." })); });
    },
  });
}
