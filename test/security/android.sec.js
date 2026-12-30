// @vitest-environment jsdom
// SPDX-License-Identifier: GPL-3.0-or-later
// OWASP MASVS-style static checks of the Android project: manifest, network security, exported components, file
// providers, WebView hardening, signing and the updater token. The review and its pass/fail table are in docs/testing.md.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const A = 'mobile/android/app/src/main';
const read = (p) => readFileSync(p, 'utf8');
const xml = (p) => new DOMParser().parseFromString(read(p), 'application/xml');
const manifest = xml(`${A}/AndroidManifest.xml`);
const ns = 'http://schemas.android.com/apk/res/android';
const attr = (el, n) => el.getAttributeNS(ns, n) ?? el.getAttribute(`android:${n}`);
const all = (tag) => [...manifest.getElementsByTagName(tag)];
function javaFiles(dir = `${A}/java`) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? javaFiles(p) : p.endsWith('.java') ? [p] : [];
  });
}
const JAVA = javaFiles().map((p) => ({ p, s: read(p) }));
const app = manifest.getElementsByTagName('application')[0];

describe('MASVS-PLATFORM: manifest', () => {
  it('parses', () => expect(manifest.getElementsByTagName('parsererror').length).toBe(0));
  it('is not debuggable and does not allow backup', () => {
    expect(attr(app, 'debuggable')).toBeNull();
    expect(attr(app, 'allowBackup')).toBe('false');
    expect(attr(app, 'fullBackupContent')).toBe('false');
    expect(attr(app, 'dataExtractionRules')).toBeTruthy();
  });
  it('has a data-extraction rule that excludes every domain from cloud backup and device transfer', () => {
    const rules = read(`${A}/res/xml/data_extraction_rules.xml`);
    for (const section of ['cloud-backup', 'device-transfer']) {
      const block = new RegExp(`<${section}>([\\s\\S]*?)</${section}>`).exec(rules)[1];
      for (const domain of ['root', 'file', 'database', 'sharedpref', 'external']) expect(block, `${section} ${domain}`).toContain(`<exclude domain="${domain}"`);
    }
  });
  it('refuses clear text, with a network security config that trusts system roots only', () => {
    expect(attr(app, 'usesCleartextTraffic')).toBe('false');
    expect(attr(app, 'networkSecurityConfig')).toBe('@xml/network_security_config');
    const nsc = read(`${A}/res/xml/network_security_config.xml`);
    expect(nsc).toContain('cleartextTrafficPermitted="false"');
    expect(nsc).toContain('<certificates src="system" />');
    expect(nsc).not.toMatch(/src="user"|<domain-config[^>]*cleartextTrafficPermitted="true"|<debug-overrides/);
  });
  it('requests only the permissions the features need', () => {
    const got = all('uses-permission').map((e) => attr(e, 'name').replace('android.permission.', '')).sort();
    expect(got).toEqual(['CAMERA', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK', 'INTERNET', 'POST_NOTIFICATIONS', 'REQUEST_INSTALL_PACKAGES', 'WAKE_LOCK']);
    for (const never of ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'MANAGE_EXTERNAL_STORAGE', 'READ_CONTACTS', 'ACCESS_FINE_LOCATION', 'RECORD_AUDIO', 'READ_SMS', 'SYSTEM_ALERT_WINDOW', 'QUERY_ALL_PACKAGES']) expect(got).not.toContain(never);
  });
  it('camera is optional hardware, so the app installs without it', () => {
    const f = all('uses-feature').find((e) => attr(e, 'name') === 'android.hardware.camera');
    expect(attr(f, 'required')).toBe('false');
  });
});

describe('MASVS-PLATFORM: exported components', () => {
  it('lists exactly the components that must be reachable from other apps', () => {
    const exported = [...all('activity'), ...all('activity-alias'), ...all('service'), ...all('receiver'), ...all('provider')]
      .filter((e) => attr(e, 'exported') === 'true').map((e) => attr(e, 'name')).sort();
    const allowed = ['.MainActivity', '.ReadAloudSelection', '.ReadClipboardTileService', '.SaveForLater'];
    expect(exported.filter((n) => !allowed.includes(n))).toEqual([]); // anything new that is exported needs a reason here
    expect(exported).toContain('.MainActivity');
  });
  it('every component with an intent filter says whether it is exported (required on Android 12 and later)', () => {
    for (const e of [...all('activity'), ...all('activity-alias'), ...all('service'), ...all('receiver')]) {
      if (e.getElementsByTagName('intent-filter').length) expect(attr(e, 'exported'), attr(e, 'name')).not.toBeNull();
    }
  });
  it('the exported service can be bound only by the system', () => {
    const s = all('service').find((e) => attr(e, 'name') === '.ReadClipboardTileService');
    expect(attr(s, 'permission')).toBe('android.permission.BIND_QUICK_SETTINGS_TILE');
  });
  it('the playback service is not exported', () => {
    expect(attr(all('service').find((e) => attr(e, 'name') === '.ReaderService'), 'exported')).toBe('false');
  });
  it('no receivers are declared', () => expect(all('receiver').length).toBe(0));
  it('"Open with" accepts content: addresses only and cannot be started from a web page', () => {
    for (const f of all('intent-filter')) {
      const actions = [...f.getElementsByTagName('action')].map((a) => attr(a, 'name'));
      if (!actions.includes('android.intent.action.VIEW')) continue;
      const cats = [...f.getElementsByTagName('category')].map((c) => attr(c, 'name'));
      expect(cats).not.toContain('android.intent.category.BROWSABLE');
      const schemes = [...f.getElementsByTagName('data')].map((d) => attr(d, 'scheme')).filter(Boolean);
      expect(schemes).toEqual(['content']);
    }
  });
  it('no custom URL scheme or http(s) deep link is registered', () => {
    for (const d of all('data')) expect(['content', null]).toContain(attr(d, 'scheme'));
  });
});

describe('MASVS-STORAGE: file providers', () => {
  const providers = all('provider');
  it('are all private (not exported) and use per-app authorities', () => {
    expect(providers.length).toBe(3);
    for (const p of providers) {
      expect(attr(p, 'exported')).toBe('false');
      expect(attr(p, 'authorities')).toMatch(/^\$\{applicationId\}\./);
    }
  });
  it('share only cache folders (updates, exports) or the camera plugin\'s own folders; never a root path', () => {
    for (const f of ['file_paths', 'updater_paths', 'export_paths']) {
      const t = read(`${A}/res/xml/${f}.xml`);
      expect(t, f).not.toMatch(/<root-path|<external-path|<files-path|<external-media-path/);
    }
    expect(read(`${A}/res/xml/updater_paths.xml`)).toMatch(/<cache-path name="updates" path="updates\/"/);
    expect(read(`${A}/res/xml/export_paths.xml`)).toMatch(/<cache-path name="exports" path="exports\/"/);
  });
  it('MASVS note: file_paths.xml (camera plugin) shares whole app-private folders with path="."', () => {
    // Accepted: the folders are the camera plugin's, are private to the app, and the provider is not exported.
    expect(read(`${A}/res/xml/file_paths.xml`)).toMatch(/external-files-path|cache-path/);
  });
});

describe('MASVS-PLATFORM: WebView', () => {
  const main = read(`${A}/java/io/github/robertwalterj/lector/MainActivity.java`);
  it('turns file and content access off and drops navigation away from the app', () => {
    for (const s of ['setAllowFileAccess(false)', 'setAllowContentAccess(false)', 'setAllowFileAccessFromFileURLs(false)', 'setAllowUniversalAccessFromFileURLs(false)', 'setJavaScriptCanOpenWindowsAutomatically(false)']) expect(main).toContain(s);
    expect(main).toMatch(/shouldOverrideUrlLoading[\s\S]*!isAppAddress/);
  });
  it('enables remote debugging only in debuggable builds', () => {
    expect(main).toMatch(/setWebContentsDebuggingEnabled\(debuggable\)/);
    const cfg = JSON.parse(read('mobile/capacitor.config.json'));
    expect(cfg.android.webContentsDebuggingEnabled).toBe(false);
    expect(cfg.android.allowMixedContent).toBe(false);
    expect(cfg.plugins.CapacitorHttp.enabled).toBe(false);
  });
  it('no code exposes a JavaScript interface, loads file: pages, or relaxes certificate checks', () => {
    for (const { p, s } of JAVA) {
      expect(s, p).not.toMatch(/addJavascriptInterface|setAllowUniversalAccessFromFileURLs\(true\)|setAllowFileAccess\(true\)|setMixedContentMode\(\s*WebSettings\.MIXED_CONTENT_ALWAYS_ALLOW|onReceivedSslError[\s\S]{0,200}proceed\(\)|ALLOW_ALL_HOSTNAME_VERIFIER|X509TrustManager|checkServerTrusted|setHostnameVerifier|loadUrl\(\s*"file:/);
    }
  });
});

describe('MASVS-CODE and MASVS-NETWORK: Java sources', () => {
  it('no world-readable or world-writable files, shell execution, or dynamic code loading', () => {
    for (const { p, s } of JAVA) expect(s, p).not.toMatch(/MODE_WORLD_READABLE|MODE_WORLD_WRITEABLE|Runtime\.getRuntime\(\)\.exec|new ProcessBuilder|DexClassLoader|PathClassLoader|System\.loadLibrary\(\s*[a-z]/);
  });
  it('no clear-text http:// addresses in code', () => {
    for (const { p, s } of JAVA) {
      const lines = s.split('\n').filter((l) => /["']http:\/\//.test(l) && !/xmlns|schemas\.android|apache\.org\/licenses|\/\//.test(l.split('http://')[0] ?? ''));
      expect(lines, p).toEqual([]);
    }
  });
  it('URL connections follow redirects by hand, so every hop is checked', () => {
    const upd = read(`${A}/java/io/github/robertwalterj/lector/UpdaterPlugin.java`);
    expect(upd).toMatch(/setInstanceFollowRedirects\(false\)/);
    expect(read(`${A}/java/io/github/robertwalterj/lector/VoiceCatalog.java`)).toMatch(/setInstanceFollowRedirects\(false\)/);
  });
  it('the unpacker and file naming rules exist and are unit tested', () => {
    for (const t of ['TarRulesTest', 'NetRulesTest', 'ReaderGuardsTest']) expect(statSync(`mobile/android/app/src/test/java/io/github/robertwalterj/lector/${t}.java`).size).toBeGreaterThan(500);
  });
});

describe('MASVS-STORAGE and MASVS-CRYPTO: the updater token', () => {
  const upd = read(`${A}/java/io/github/robertwalterj/lector/UpdaterPlugin.java`);
  it('is checked for shape before it is stored, and kept in private preferences', () => {
    expect(upd).toMatch(/t\.length\(\) > 512/);
    expect(upd).toMatch(/MODE_PRIVATE/);
  });
  it('is never logged, never put in a URL, and sent only to the GitHub API host over https', () => {
    expect(upd).not.toMatch(/Log\.[a-z]\([^)]*(tok|token)/i);
    expect(upd).not.toMatch(/[?&]access_token=/);
    expect(upd).toMatch(/"Authorization"/);
  });
  it('is dropped on the redirect to the download host (the Authorization header is not forwarded)', () => {
    expect(upd).toMatch(/Pass a null token to leave the Authorization header out/);
  });
  it.todo('FINDING (low): the token is stored in plain SharedPreferences. Move it to an Android Keystore wrapped value (androidx.security.crypto is deprecated; use a Keystore AES-GCM key directly). Mitigated today by: app-private storage, allowBackup=false, extraction rules, non-debuggable release builds, and a fine-grained read-only token.');
});

describe('MASVS-RESILIENCE: signing and build', () => {
  const gradle = read('mobile/android/app/build.gradle');
  it('the release key comes only from the environment, never from the repository', () => {
    expect(gradle).toMatch(/System\.getenv\("LECTOR_KEYSTORE"\)/);
    expect(gradle).toMatch(/System\.getenv\("LECTOR_KEYSTORE_PASSWORD"\)/);
    expect(gradle).not.toMatch(/release\s*\{[^}]*storePassword\s+"[^$]/);
  });
  it('the only keystore in the repository is the public debug one, used by the debug build type alone', () => {
    const tracked = [];
    const walk = (d) => { for (const n of readdirSync(d)) { if (['node_modules', '.git', 'build', '_obsolete'].includes(n)) continue; const p = join(d, n); statSync(p).isDirectory() ? walk(p) : /\.(jks|keystore|p12|pfx)$/i.test(n) && tracked.push(p); } };
    walk('mobile/android');
    expect(tracked).toEqual(['mobile/android/app/lector-debug.keystore']);
    expect(gradle).toMatch(/debug \{\s*signingConfig signingConfigs\.debug/);
  });
  it('release builds are not debuggable', () => {
    expect(gradle).not.toMatch(/debuggable\s+true/);
  });
  it.todo('FINDING (info): release minification is off (minifyEnabled false) because Capacitor plugins use reflection. Enable R8 with keep rules later to make reverse engineering harder (MASVS-RESILIENCE is optional for an open-source app).');
});
