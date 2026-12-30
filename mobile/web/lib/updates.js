// SPDX-License-Identifier: GPL-3.0-or-later
// Self-update from Lector's GitHub releases. The pass (token) lives only in native storage; this
// file never sees it after the one call that hands it over. Pure helpers first, then a small
// controller that the Library banner and Settings both read.
import { withTimeout } from './timeout.js';

export const UPDATES_KEY = 'lector-updates';
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** A check that has not answered by then is given up on, so "Checking" cannot stay on screen (and block Install) for ever. */
export const CHECK_TIMEOUT_MS = 60_000;

/** "build-123" gives 123; anything else gives null. */
export function parseBuild(tag) {
  const m = /^build-(\d+)$/.exec(String(tag ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** True when an automatic check is due: switched on, and none in the last 24 hours. */
export function shouldCheckNow({ auto = true, lastCheck = 0, now = Date.now() } = {}) {
  if (!auto) return false;
  if (!Number.isFinite(lastCheck) || lastCheck <= 0) return true;
  if (lastCheck > now) return true; // the clock moved backwards; check rather than wait for ever
  return now - lastCheck >= CHECK_EVERY_MS;
}

const COPY = {
  'no-token': 'Paste your GitHub pass first.',
  'bad-token': "GitHub didn't accept the pass. Check it hasn't expired.",
  offline: "Couldn't reach GitHub. Check your connection and try again.",
  failed: "Something went wrong with the update. Try again in a bit.",
  'check-failed': "Couldn't check for updates just now. Try again in a bit.",
  'download-failed': "The update didn't finish downloading. Tap Install to try again.",
  'installer-failed': "Android didn't open the installer. Tap Install to try again.",
  busy: 'An update is already downloading.',
  'needs-permission': 'Allow Lector to install updates, then tap Install again.',
  'hash-mismatch': "The update didn't match the checksum GitHub published, so Lector didn't install it.",
  'wrong-signature': "That update isn't signed with your key, so Lector didn't install it.",
  'not-newer': "That update isn't newer than this version, so Lector didn't install it.",
};

/**
 * Plain words for an error from the native updater, followed by the step detail the plugin
 * reported (for example "HTTP 403 at step 1"), so a failure on the phone can be traced.
 */
export function updateErrorCopy(e) {
  const code = typeof e === 'string' ? e : (e?.code ?? e?.message ?? '');
  const plain = COPY[code] ?? COPY.failed;
  const detail = typeof e === 'object' && typeof e?.message === 'string' ? e.message.trim() : '';
  const known = Object.hasOwn(COPY, code);
  const extra = detail && detail !== code ? detail : (known ? '' : String(code || ''));
  return extra ? `${plain} (Details: ${code && known ? `${code}, ` : ''}${extra.slice(0, 140)})` : plain;
}

/** The saved choices: {auto, lastCheck, dismissed}. Always returns a valid record. */
export function loadUpdateState(storage = globalThis.localStorage) {
  let raw = null;
  try {
    raw = JSON.parse(storage.getItem(UPDATES_KEY) ?? 'null');
  } catch {
    raw = null;
  }
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    auto: typeof r.auto === 'boolean' ? r.auto : true,
    lastCheck: Number.isFinite(r.lastCheck) && r.lastCheck > 0 ? r.lastCheck : 0,
    dismissed: Number.isSafeInteger(r.dismissed) && r.dismissed > 0 ? r.dismissed : 0,
  };
}

export function saveUpdateState(patch, storage = globalThis.localStorage) {
  const next = { ...loadUpdateState(storage), ...patch };
  try {
    storage.setItem(UPDATES_KEY, JSON.stringify(next));
  } catch {
    /* storage full or blocked: the choice just won't stick */
  }
  return next;
}

export function percentOf(received, total) {
  if (!(total > 0)) return null;
  return Math.max(0, Math.min(100, Math.floor((received / total) * 100)));
}

/**
 * @param {{plugin: object|null, storage?: Storage, now?: () => number}} o  plugin is null in a browser.
 * Listeners get {token: boolean|null, build: number|null, update: object|null, progress: number|null|undefined, busy: string, error: string}.
 */
export function createUpdater({ plugin, storage = globalThis.localStorage, now = () => Date.now(), checkTimeoutMs = CHECK_TIMEOUT_MS }) {
  const listeners = new Set();
  const s = { token: null, build: null, update: null, progress: undefined, busy: '', error: '' };
  const emit = () => listeners.forEach((fn) => fn({ ...s }));
  const set = (patch) => { Object.assign(s, patch); emit(); };

  plugin?.addListener?.('progress', (p) => {
    if (s.busy === 'installing') set({ progress: percentOf(p?.received, p?.total) });
  })?.catch?.(() => {});

  return {
    get supported() { return Boolean(plugin); },
    state: () => ({ ...s }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    async loadInfo() {
      try {
        const i = await plugin?.info();
        if (i?.build) set({ build: i.build });
      } catch { /* the build number is only for display */ }
    },

    async refreshToken() {
      if (!plugin) return false;
      try {
        set({ token: Boolean((await plugin.hasToken()).has) });
      } catch {
        set({ token: false });
      }
      return s.token;
    },

    async saveToken(token) {
      const t = String(token ?? '').trim();
      if (!plugin || !t) return false;
      try {
        await plugin.setToken({ token: t });
        set({ token: true, error: '' });
        return true;
      } catch (e) {
        set({ error: updateErrorCopy(e) });
        return false;
      }
    },

    async forget() {
      try { await plugin?.clearToken(); } catch { /* nothing stored */ }
      saveUpdateState({ dismissed: 0 }, storage);
      set({ token: false, update: null, error: '', progress: undefined, busy: '' });
    },

    /** @returns {Promise<object|null>} the update when one is waiting. Silent checks never set an error. */
    async check({ silent = false } = {}) {
      if (!plugin || s.busy) return s.update;
      set({ busy: 'checking', error: '' });
      try {
        const r = await withTimeout(plugin.check(), checkTimeoutMs, 'The update check');
        saveUpdateState({ lastCheck: now() }, storage);
        const found = r?.available ? r : null;
        set({ busy: '', update: found, token: true, error: '' });
        return found;
      } catch (e) {
        set({ busy: '', error: silent ? '' : updateErrorCopy(e?.name === 'TimeoutError' ? 'offline' : e) });
        if (e?.code === 'no-token') set({ token: false });
        return null;
      }
    },

    /** Runs the automatic check when it is due. Never throws, never shows an error. */
    async checkOnStartup() {
      if (!plugin) return null;
      const st = loadUpdateState(storage);
      if (!shouldCheckNow({ auto: st.auto, lastCheck: st.lastCheck, now: now() })) return null;
      if (!(await this.refreshToken())) return null;
      return this.check({ silent: true });
    },

    setAuto(on) { saveUpdateState({ auto: Boolean(on) }, storage); emit(); },
    auto: () => loadUpdateState(storage).auto,

    dismiss() {
      if (s.update) saveUpdateState({ dismissed: s.update.build }, storage);
      emit();
    },
    /** True when the banner on the Library should show. */
    bannerVisible() {
      return Boolean(s.update) && loadUpdateState(storage).dismissed !== s.update.build;
    },

    async install() {
      if (!plugin || !s.update || s.busy) return false;
      set({ busy: 'installing', progress: null, error: '' });
      try {
        await plugin.install({ assetId: String(s.update.assetId) }); // a string, so the number survives the bridge whatever its size
        set({ busy: '', progress: undefined });
        return true;
      } catch (e) {
        set({ busy: '', progress: undefined, error: updateErrorCopy(e) });
        return false;
      }
    },
  };
}
