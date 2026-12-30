// SPDX-License-Identifier: GPL-3.0-or-later
// The last safety net: an error nobody caught, or a promise nobody handled, is logged and answered with
// one plain toast. It never throws, never clears the screen and never changes what is being read, so a
// bug in a corner of the app cannot take the reading down with it. The log stays on window.__lectorFaults
// (the monkey test fails on any entry) and in the console.

/** Browsers raise this one for harmless layout timing. It is not a fault. */
const BENIGN = /ResizeObserver loop/i;

/**
 * @param {{win?: Window, onFault?: (kind: string, error: unknown) => void, log?: (line: string) => void, toastEveryMs?: number, now?: () => number}} [o]
 */
export function installFaultHandlers({ win = globalThis.window, onFault, log = (line) => console.warn(line), toastEveryMs = 4000, now = () => Date.now() } = {}) {
  const faults = [];
  let lastToast = -Infinity;
  win.__lectorFaults = faults;
  const report = (kind, error) => {
    const text = String(error?.stack ?? error?.message ?? error ?? kind).slice(0, 600);
    if (BENIGN.test(text)) return;
    faults.push({ kind, text, at: now() });
    if (faults.length > 50) faults.shift();
    try { log(`[lector] ${kind}: ${text}`); } catch { /* logging never breaks anything */ }
    const t = now();
    if (t - lastToast < toastEveryMs) return;
    lastToast = t;
    try { onFault?.(kind, error); } catch { /* the toast is a courtesy */ }
  };
  win.addEventListener('error', (e) => {
    report('error', e?.error ?? e?.message ?? 'unknown error');
    e?.preventDefault?.();
  });
  win.addEventListener('unhandledrejection', (e) => {
    report('unhandledrejection', e?.reason ?? 'unknown rejection');
    e?.preventDefault?.();
  });
  return { faults, report };
}
