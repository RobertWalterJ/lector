// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, it, expect, vi } from 'vitest';
import { parseBuild, shouldCheckNow, updateErrorCopy, loadUpdateState, saveUpdateState, percentOf, createUpdater, CHECK_EVERY_MS, UPDATES_KEY } from '../mobile/web/lib/updates.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

describe('parseBuild', () => {
  it('reads build tags', () => {
    expect(parseBuild('build-42')).toBe(42);
    expect(parseBuild(' build-7 ')).toBe(7);
  });
  it('rejects anything else', () => {
    for (const bad of ['v1.2', 'build-', 'build-0', 'build-1.5', 'build-12x', 'xbuild-3', '', null, undefined]) expect(parseBuild(bad), String(bad)).toBeNull();
  });
});

describe('shouldCheckNow', () => {
  const now = 1_000_000_000_000;
  it('checks when never checked', () => expect(shouldCheckNow({ auto: true, lastCheck: 0, now })).toBe(true));
  it('waits 24 hours', () => {
    expect(shouldCheckNow({ lastCheck: now - CHECK_EVERY_MS + 1000, now })).toBe(false);
    expect(shouldCheckNow({ lastCheck: now - CHECK_EVERY_MS, now })).toBe(true);
  });
  it('never checks when switched off', () => expect(shouldCheckNow({ auto: false, lastCheck: 0, now })).toBe(false));
  it('checks if the clock went backwards', () => expect(shouldCheckNow({ lastCheck: now + 5000, now })).toBe(true));
});

describe('updateErrorCopy', () => {
  it('has plain copy for each code, with no em dashes', () => {
    for (const c of ['no-token', 'bad-token', 'offline', 'failed', 'check-failed', 'download-failed', 'installer-failed', 'busy', 'needs-permission', 'wrong-signature', 'not-newer']) {
      const t = updateErrorCopy({ code: c });
      expect(t.length).toBeGreaterThan(10);
      expect(t).not.toContain('—');
    }
    expect(updateErrorCopy('needs-permission')).toBe('Allow Lector to install updates, then tap Install again.');
    expect(updateErrorCopy({ code: 'bad-token' })).toContain("GitHub didn't accept the pass");
  });
  it('falls back for unknown errors, keeping what went wrong', () => {
    expect(updateErrorCopy(new Error('boom'))).toBe(`${updateErrorCopy('failed')} (Details: boom)`);
  });
  it('adds the step detail the plugin reported', () => {
    const t = updateErrorCopy({ code: 'download-failed', message: 'HTTP 403 at step 1' });
    expect(t).toContain("didn't finish downloading");
    expect(t).toContain('(Details: download-failed, HTTP 403 at step 1)');
    expect(updateErrorCopy({ code: 'offline', message: 'offline' })).toBe(updateErrorCopy('offline'));
  });
  it('never says "check" when an install fails', () => {
    for (const c of ['download-failed', 'installer-failed', 'failed']) expect(updateErrorCopy(c)).not.toMatch(/check/i);
  });
});

describe('saved state', () => {
  it('defaults to automatic checks on', () => expect(loadUpdateState(memory())).toEqual({ auto: true, lastCheck: 0, dismissed: 0 }));
  it('survives junk', () => {
    const s = memory();
    s.setItem(UPDATES_KEY, '{nope');
    expect(loadUpdateState(s).auto).toBe(true);
    s.setItem(UPDATES_KEY, JSON.stringify({ auto: 'yes', lastCheck: -3, dismissed: 1.5 }));
    expect(loadUpdateState(s)).toEqual({ auto: true, lastCheck: 0, dismissed: 0 });
  });
  it('merges patches', () => {
    const s = memory();
    saveUpdateState({ auto: false }, s);
    saveUpdateState({ lastCheck: 5 }, s);
    expect(loadUpdateState(s)).toEqual({ auto: false, lastCheck: 5, dismissed: 0 });
  });
});

describe('percentOf', () => {
  it('gives a whole percent, or null when the size is unknown', () => {
    expect(percentOf(50, 200)).toBe(25);
    expect(percentOf(300, 200)).toBe(100);
    expect(percentOf(10, 0)).toBeNull();
    expect(percentOf(10, -1)).toBeNull();
  });
});

describe('createUpdater', () => {
  const fake = (over = {}) => ({
    hasToken: vi.fn(async () => ({ has: true })),
    setToken: vi.fn(async () => {}),
    clearToken: vi.fn(async () => {}),
    check: vi.fn(async () => ({ available: true, build: 9, current: 8, assetId: 77 })),
    install: vi.fn(async () => ({ launched: true })),
    addListener: vi.fn(async () => ({ remove() {} })),
    ...over,
  });

  it('does nothing without the native plugin', async () => {
    const u = createUpdater({ plugin: null, storage: memory() });
    expect(u.supported).toBe(false);
    expect(await u.checkOnStartup()).toBeNull();
    expect(await u.check()).toBeNull();
  });

  it('checks on startup once a day, silently', async () => {
    const storage = memory();
    const plugin = fake();
    let t = 1_000_000;
    const u = createUpdater({ plugin, storage, now: () => t });
    expect((await u.checkOnStartup()).build).toBe(9);
    expect(u.bannerVisible()).toBe(true);
    await u.checkOnStartup();
    expect(plugin.check).toHaveBeenCalledTimes(1);
    t += CHECK_EVERY_MS;
    await u.checkOnStartup();
    expect(plugin.check).toHaveBeenCalledTimes(2);
  });

  it('stays quiet when the automatic check fails, but not a manual one', async () => {
    const plugin = fake({ check: vi.fn(async () => { throw { code: 'offline' }; }) });
    const u = createUpdater({ plugin, storage: memory() });
    await u.checkOnStartup();
    expect(u.state().error).toBe('');
    await u.check();
    expect(u.state().error).toContain("Couldn't reach GitHub");
  });

  it('skips the check when automatic checks are off or there is no pass', async () => {
    const storage = memory();
    saveUpdateState({ auto: false }, storage);
    const plugin = fake();
    await createUpdater({ plugin, storage }).checkOnStartup();
    expect(plugin.check).not.toHaveBeenCalled();
    const none = fake({ hasToken: vi.fn(async () => ({ has: false })) });
    await createUpdater({ plugin: none, storage: memory() }).checkOnStartup();
    expect(none.check).not.toHaveBeenCalled();
  });

  it('hides the banner after dismissing that build only', async () => {
    const u = createUpdater({ plugin: fake(), storage: memory() });
    await u.check();
    u.dismiss();
    expect(u.bannerVisible()).toBe(false);
  });

  it('maps install errors to plain copy and keeps the update', async () => {
    const plugin = fake({ install: vi.fn(async () => { throw { code: 'needs-permission' }; }) });
    const u = createUpdater({ plugin, storage: memory() });
    await u.check();
    expect(await u.install()).toBe(false);
    expect(u.state().error).toBe('Allow Lector to install updates, then tap Install again.');
    expect(u.state().update.build).toBe(9);
    expect(plugin.install).toHaveBeenCalledWith({ assetId: '77' });
  });

  it('forgets the pass', async () => {
    const plugin = fake();
    const u = createUpdater({ plugin, storage: memory() });
    await u.check();
    await u.forget();
    expect(plugin.clearToken).toHaveBeenCalled();
    expect(u.state()).toMatchObject({ token: false, update: null });
  });
});
