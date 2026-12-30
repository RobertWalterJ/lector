// DEV ONLY. Fakes just enough of chrome.* to run the built pages in a plain browser tab.
// Query flags: ?read=page|selection|here  start a read on load   ?fake=0  use the real voices
(() => {
  const q = new URLSearchParams(location.search);
  const origin = location.origin;
  const listeners = [];

  // ---- i18n from the built messages.json (synchronous, like chrome.i18n) ----
  const xhr = new XMLHttpRequest();
  xhr.open('GET', '/_locales/en/messages.json', false);
  xhr.send();
  const messages = JSON.parse(xhr.responseText);
  const getMessage = (key, subs = []) => {
    const m = messages[key];
    if (!m) return '';
    return m.message.replace(/\$([A-Za-z0-9_]+)\$/g, (_, name) => {
      const content = m.placeholders?.[name.toLowerCase()]?.content ?? '';
      const n = Number(content.slice(1));
      return String(([].concat(subs))[n - 1] ?? '');
    });
  };

  // ---- storage ----
  const area = (name) => {
    const k = (key) => `stub:${name}:${key}`;
    const read = () => Object.fromEntries(Object.keys(localStorage).filter((x) => x.startsWith(`stub:${name}:`)).map((x) => [x.slice(`stub:${name}:`.length), JSON.parse(localStorage[x])]));
    return {
      async get(keys) {
        const all = read();
        if (keys == null) return all;
        const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return Object.fromEntries(list.filter((x) => x in all).map((x) => [x, all[x]]));
      },
      async set(obj) {
        const changes = {};
        for (const [key, value] of Object.entries(obj)) {
          const old = localStorage[k(key)] ? JSON.parse(localStorage[k(key)]) : undefined;
          localStorage[k(key)] = JSON.stringify(value);
          changes[key] = { oldValue: old, newValue: value };
        }
        chrome.storage.onChanged._fire(changes, name);
      },
      async remove(keys) { for (const key of [].concat(keys)) delete localStorage[k(key)]; },
      async clear() { for (const key of Object.keys(read())) delete localStorage[k(key)]; },
    };
  };
  const storageChanged = [];

  // ---- sample document used for EXTRACT ----
  const para = (id, text) => ({ id, type: 'paragraph', text });
  const blocks = [
    { id: 0, type: 'heading', level: 1, text: 'Staff Report: 124 Main Street' },
    para(1, 'The applicant proposes a nine storey mixed-use building with 140 residential units. The proposal requires an amendment to the Official Plan and a ZBA under s. 34 of the Planning Act.'),
    { id: 2, type: 'heading', level: 2, text: 'Recommendations' },
    para(3, 'Staff recommend that Council approve the application, subject to the conditions in Attachment 1. See ss. 34 to 36 and O. Reg. 543/06 for the process, e.g. notice and appeal rights. The OLT may hear any appeal.'),
    para(4, 'The site is approx. 0.4 ha and fronts Dufferin Ave. and the rail corridor. Dr. Smith presented the planning rationale for the applicant, Acme Inc. and its consultants.'),
    { id: 5, type: 'heading', level: 2, text: 'Background' },
    ...Array.from({ length: 14 }, (_, i) => para(6 + i, `Paragraph ${i + 1} of the background section. It describes the history of the site, the surrounding context, and the policy framework that applies under the Provincial Planning Statement. Staff reviewed the submitted studies and consulted the public.`)),
    { id: 20, type: 'heading', level: 2, text: 'Conclusion' },
    { id: 21, type: 'listItem', text: 'The proposal conforms to the Official Plan.' },
    { id: 22, type: 'quote', text: 'Good planning serves the public interest.' },
    { id: 23, type: 'tableRow', text: 'Height, 9 storeys, Density, 4.2 FSI' },
  ];

  const request = (mode) => ({ type: 'read-request', id: Date.now(), mode, tabId: 1 });
  window.__stubSend = (msg) => listeners.forEach((fn) => fn(msg, { id: 'stub', url: `${origin}/background.js` }));

  window.chrome = {
    runtime: {
      id: 'stub',
      getURL: (p) => `${origin}/${p}`,
      getManifest: () => ({ version: '0.1.0-harness' }),
      openOptionsPage: () => window.open('/options/options.html', '_blank'),
      onMessage: { addListener: (fn) => listeners.push(fn) },
      async sendMessage(msg) {
        if (msg.type === 'panel-ready') return { pending: q.get('read') ? request(q.get('read')) : null };
        if (msg.type === 'extract') {
          if (q.get('fail')) return { ok: false, code: q.get('fail') };
          return { ok: true, blocks, title: 'Staff Report: 124 Main Street', source: 'toronto.ca', anchor: msg.mode === 'here' ? 'Staff recommend that Council' : undefined, selectionOnly: msg.mode === 'selection' };
        }
      },
    },
    i18n: { getMessage },
    storage: {
      sync: area('sync'), local: area('local'), session: area('session'),
      onChanged: { addListener: (fn) => storageChanged.push(fn), removeListener() {}, _fire: (c, a) => storageChanged.forEach((fn) => fn(c, a)) },
    },
    tabs: {
      get: async () => ({ id: 1, title: 'Staff Report: 124 Main Street', url: 'https://www.toronto.ca/report' }),
      query: async () => [{ id: 1 }],
      create: ({ url }) => window.open(url, '_blank'),
    },
    commands: {
      getAll: async () => [
        { name: 'read-page', description: getMessage('cmdReadPage'), shortcut: 'Alt+Shift+R' },
        { name: 'read-selection', description: getMessage('cmdReadSelection'), shortcut: 'Alt+Shift+S' },
        { name: 'play-pause', description: getMessage('cmdPlayPause'), shortcut: 'Alt+Shift+P' },
        { name: 'next-sentence', description: getMessage('cmdNext'), shortcut: 'Alt+Shift+Period' },
        { name: 'prev-sentence', description: getMessage('cmdPrev'), shortcut: '' },
      ],
    },
    action: { setBadgeText: async ({ text }) => { window.__badge = text; } },
  };

  // ---- log what the speech worker does, for measuring (harness only) ----
  window.__workerLog = [];
  const RealWorker = window.Worker;
  window.Worker = class extends RealWorker {
    constructor(url, opts) {
      super(url, opts);
      this.addEventListener('message', ({ data }) => {
        if (data?.type === 'audio') window.__workerLog.push({ t: Math.round(performance.now()), type: 'audio', id: data.id, tokens: data.tokens, ms: data.ms, seconds: +(data.pcm.length / data.sampleRate).toFixed(2) });
        else if (data?.type) window.__workerLog.push({ t: Math.round(performance.now()), ...data, pcm: undefined });
      });
      window.__workerLog.push({ t: Math.round(performance.now()), type: 'worker-created', isolated: window.crossOriginIsolated });
    }
  };

  // ---- a fake local voice so highlighting can be watched without real speech ----
  if (q.get('fake') !== '0') {
    const voice = { voiceURI: 'fake-voice', name: 'Fake Voice', lang: 'en-US', localService: true, default: true };
    let timer = null;
    let current = null;
    let paused = false;
    const run = (u) => {
      const words = [...u.text.matchAll(/\S+/g)];
      let i = 0;
      const step = () => {
        if (paused) { timer = setTimeout(step, 100); return; }
        if (i === 0) u.onstart?.({});
        if (i < words.length) {
          u.onboundary?.({ name: 'word', charIndex: words[i].index, charLength: words[i][0].length });
          i++;
          timer = setTimeout(step, 90 / u.rate);
        } else { current = null; u.onend?.({}); }
      };
      timer = setTimeout(step, 60);
    };
    // The real utterance class only accepts real voice objects, so the harness uses its own.
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; this.rate = 1; this.voice = null; this.lang = ''; } };
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => [voice],
        addEventListener() {}, removeEventListener() {},
        speak(u) { current = u; paused = false; run(u); },
        cancel() { clearTimeout(timer); paused = false; if (current) { const u = current; current = null; u.onerror?.({ error: 'canceled' }); } },
        pause() { paused = true; }, resume() { paused = false; },
      },
    });
  }
})();
