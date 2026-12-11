// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Lets Lector update itself from its private GitHub repository. The GitHub pass is stored in
 * app-private preferences and never reaches the web layer. A downloaded APK is installed only if it
 * has the same package name and the same signing key as this app and a higher version code; Android's
 * own installer still asks before anything changes.
 */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    private static final String PREFS = "lector-updater";
    private static final String KEY_TOKEN = "token";
    private static final String API = "https://api.github.com/repos/RobertWalterJ/lector/";
    private static final Pattern TAG = Pattern.compile("^build-(\\d+)$");
    private static final int MAX_REDIRECTS = 5;
    private static final String TAG_LOG = "LectorUpdater";

    private static String describe(Exception e) {
        String m = e.getMessage();
        return e.getClass().getSimpleName() + (m == null ? "" : ": " + (m.length() > 120 ? m.substring(0, 120) : m));
    }
    private static final long PROGRESS_MS = 250;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean installing = new AtomicBoolean(false);
    /** Size from the last check, used when the download response does not say. */
    private volatile long expectedSize = -1;
    /**
     * The one asset the last check offered, and its published SHA-256 (GitHub lists a digest on each release
     * asset; empty when it does not). install() takes no asset from the web layer on trust: only this one.
     */
    private volatile long checkedAssetId = -1;
    private volatile String checkedSha256 = null;
    /** No Lector build is anywhere near this; a bigger "update" is refused before it is downloaded. */
    private static final long MAX_APK_BYTES = 400L * 1024 * 1024;

    /** Raised for a failure that maps to one of the codes the web layer understands. */
    private static final class UpdateException extends Exception {
        final String code;
        UpdateException(String code) {
            super(code);
            this.code = code;
        }
        /** detail is shown to the user after the plain message, so a failure can be traced to its step. */
        UpdateException(String code, String detail) {
            super(detail);
            this.code = code;
        }
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdownNow();
        super.handleOnDestroy();
    }

    // ---- token

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private String token() {
        String t = prefs().getString(KEY_TOKEN, "");
        return t == null ? "" : t.trim();
    }

    @PluginMethod
    public void setToken(PluginCall call) {
        String t = call.getString("token", "");
        t = t == null ? "" : t.trim();
        if (t.isEmpty() || t.length() > 512 || !t.matches("[\\x21-\\x7E]+")) {
            call.reject("That pass doesn't look right.", "bad-token");
            return;
        }
        prefs().edit().putString(KEY_TOKEN, t).apply();
        call.resolve();
    }

    @PluginMethod
    public void hasToken(PluginCall call) {
        JSObject out = new JSObject();
        out.put("has", !token().isEmpty());
        call.resolve(out);
    }

    @PluginMethod
    public void clearToken(PluginCall call) {
        prefs().edit().remove(KEY_TOKEN).apply();
        deleteUpdates();
        call.resolve();
    }

    /** The installed version name and build (version code), for the Settings screen. */
    @PluginMethod
    public void info(PluginCall call) {
        try {
            PackageInfo p = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject out = new JSObject();
            out.put("version", p.versionName == null ? "" : p.versionName);
            out.put("build", codeOf(p));
            call.resolve(out);
        } catch (Exception e) {
            call.reject("failed", "failed");
        }
    }

    // ---- check

    @PluginMethod
    public void check(PluginCall call) {
        final String tok = token();
        if (tok.isEmpty()) {
            call.reject("No GitHub pass saved.", "no-token");
            return;
        }
        worker.execute(() -> {
            try {
                call.resolve(runCheck(tok));
            } catch (UpdateException e) {
                call.reject(e.getMessage(), e.code);
            } catch (IOException e) {
                Log.w(TAG_LOG, "check", e);
                call.reject(describe(e), "offline");
            } catch (Exception e) {
                Log.w(TAG_LOG, "check", e);
                call.reject(describe(e), "check-failed");
            }
        });
    }

    private JSObject runCheck(String tok) throws Exception {
        HttpURLConnection c = open(API + "releases/latest", tok, "application/vnd.github+json");
        try {
            int status = c.getResponseCode();
            if (status == 401 || status == 403 || status == 404) throw new UpdateException("bad-token");
            if (status != 200) throw new UpdateException("check-failed", "HTTP " + status);
            JSONObject rel = new JSONObject(readAll(c.getInputStream()));
            Matcher m = TAG.matcher(rel.optString("tag_name", ""));
            if (!m.matches()) throw new UpdateException("check-failed", "odd release name");
            long build = Long.parseLong(m.group(1));
            long current = installedVersionCode();
            JSObject out = new JSObject();
            out.put("build", build);
            out.put("current", current);
            out.put("name", rel.optString("name", ""));
            out.put("notes", rel.optString("body", ""));
            boolean newer = build > current;
            long assetId = -1;
            long size = 0;
            String sha = null;
            JSONArray assets = rel.optJSONArray("assets");
            String want = "lector-" + build + ".apk";
            for (int i = 0; assets != null && i < assets.length(); i++) {
                JSONObject a = assets.getJSONObject(i);
                String name = a.optString("name", "");
                if (name.equals(want) || (assetId < 0 && name.endsWith(".apk") && !name.endsWith("-debug.apk"))) {
                    assetId = a.getLong("id");
                    size = a.optLong("size", 0);
                    sha = NetRules.parseSha256Digest(a.optString("digest", ""));
                    if (name.equals(want)) break;
                }
            }
            if (newer && assetId < 0) throw new UpdateException("check-failed", "no app file in the release");
            if (newer && (size <= 0 || size > MAX_APK_BYTES)) throw new UpdateException("check-failed", "odd file size");
            expectedSize = size > 0 ? size : -1;
            checkedAssetId = newer ? assetId : -1;
            checkedSha256 = newer ? sha : null;
            out.put("available", newer);
            if (newer) {
                out.put("assetId", assetId);
                out.put("size", size);
            }
            return out;
        } finally {
            c.disconnect();
        }
    }

    // ---- install

    @PluginMethod
    public void install(PluginCall call) {
        final String tok = token();
        if (tok.isEmpty()) {
            call.reject("No GitHub pass saved.", "no-token");
            return;
        }
        // The bridge hands a JS number over as an Integer when it fits in 32 bits, and getLong() then
        // returns null. Read it as any Number, or as a string, instead.
        final Object raw = call.getData().opt("assetId");
        long parsed = 0;
        if (raw instanceof Number) parsed = ((Number) raw).longValue();
        else if (raw instanceof String) {
            try { parsed = Long.parseLong(((String) raw).trim()); } catch (NumberFormatException ignored) { parsed = 0; }
        }
        final long id = parsed;
        if (id <= 0) {
            call.reject("no file id " + call.getData().opt("assetId"), "failed");
            return;
        }
        // Only the file the last check found. The web layer cannot point the updater at another one.
        if (id != checkedAssetId || expectedSize <= 0) {
            call.reject("Check for updates first.", "check-failed");
            return;
        }
        if (!installing.compareAndSet(false, true)) {
            call.reject("already installing", "busy");
            return;
        }
        worker.execute(() -> {
            try {
                File apk = download(id, tok);
                verify(apk);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
                    // Keep the verified file: the user allows installs, comes back, and taps Install again.
                    Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
                    settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(settings);
                    throw new UpdateException("needs-permission");
                }
                try {
                    launchInstaller(apk);
                } catch (Exception e) {
                    throw new UpdateException("installer-failed", describe(e));
                }
                JSObject out = new JSObject();
                out.put("launched", true);
                call.resolve(out);
            } catch (UpdateException e) {
                Log.w(TAG_LOG, "install: " + e.code + " " + e.getMessage());
                call.reject(e.getMessage(), e.code);
            } catch (Exception e) {
                Log.w(TAG_LOG, "install failed", e);
                call.reject(describe(e), "failed");
            } finally {
                installing.set(false);
            }
        });
    }

    private File updatesDir() {
        return new File(getContext().getCacheDir(), "updates");
    }

    private void deleteUpdates() {
        File[] old = updatesDir().listFiles();
        if (old == null) return;
        for (File f : old) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
    }

    private File download(long assetId, String tok) throws Exception {
        File dir = updatesDir();
        deleteUpdates();
        if (!dir.exists() && !dir.mkdirs()) throw new UpdateException("download-failed", "no room for the file");
        File out = new File(dir, "lector-update.apk");

        // First hop carries the pass. The redirect to GitHub's file storage must not.
        if (assetId != checkedAssetId) throw new UpdateException("check-failed", "not the file that was checked");
        HttpURLConnection c = open(API + "releases/assets/" + assetId, tok, "application/octet-stream");
        try {
            int hops = 0;
            while (true) {
                int status = c.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String loc = c.getHeaderField("Location");
                    c.disconnect();
                    // GitHub's own hosts only, over https (NetRules). The pass is never sent past the first hop.
                    if (loc == null || !NetRules.trustedRedirect(loc) || ++hops > MAX_REDIRECTS) throw new UpdateException("download-failed", "redirect " + status + " at step " + hops);
                    c = open(loc, null, "application/octet-stream");
                    continue;
                }
                if (hops == 0 && (status == 401 || status == 403 || status == 404)) throw new UpdateException("bad-token");
                if (status != 200) throw new UpdateException("download-failed", "HTTP " + status + " at step " + hops);
                break;
            }
            long total = c.getContentLengthLong();
            if (total <= 0) total = expectedSize;
            long received = 0;
            long lastEmit = 0;
            byte[] buf = new byte[32 * 1024];
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    received += n;
                    // More than the size the release announced (or than any build could be): stop.
                    if (received > MAX_APK_BYTES || (expectedSize > 0 && received > expectedSize)) throw new UpdateException("download-failed", "more than " + expectedSize + " bytes");
                    os.write(buf, 0, n);
                    long now = System.currentTimeMillis();
                    if (now - lastEmit >= PROGRESS_MS) {
                        lastEmit = now;
                        emitProgress(received, total);
                    }
                }
            }
            emitProgress(received, total);
            if (received == 0 || (total > 0 && received != total) || (expectedSize > 0 && received != expectedSize)) throw new UpdateException("download-failed", "got " + received + " of " + total + " bytes");
            // The published checksum, when GitHub gave one. Android's signature check below stays the final gate.
            String want = checkedSha256;
            if (want != null && !want.equalsIgnoreCase(VoiceCatalog.sha256(out, null))) throw new UpdateException("hash-mismatch");
            return out;
        } catch (UpdateException e) {
            //noinspection ResultOfMethodCallIgnored
            out.delete();
            throw e;
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            out.delete();
            Log.w(TAG_LOG, "download", e);
            throw new UpdateException("offline", describe(e));
        } finally {
            c.disconnect();
        }
    }

    private void emitProgress(long received, long total) {
        JSObject p = new JSObject();
        p.put("received", received);
        p.put("total", total);
        notifyListeners("progress", p);
    }

    /** Same package, same signing key, higher version code. Deletes the file when any of these fail. */
    private void verify(File apk) throws UpdateException {
        try {
            PackageManager pm = getContext().getPackageManager();
            String pkg = getContext().getPackageName();
            boolean modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P;
            int flags = modern ? PackageManager.GET_SIGNING_CERTIFICATES : legacySignatureFlag();
            PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
            if (archive == null || !pkg.equals(archive.packageName)) throw new UpdateException("wrong-signature");
            PackageInfo installed = pm.getPackageInfo(pkg, flags);
            Set<Signature> a = signers(archive, modern);
            Set<Signature> b = signers(installed, modern);
            if (a.isEmpty() || !a.equals(b)) throw new UpdateException("wrong-signature");
            if (codeOf(archive) <= codeOf(installed)) throw new UpdateException("not-newer");
        } catch (UpdateException e) {
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
            throw e;
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
            Log.w(TAG_LOG, "verify", e);
            throw new UpdateException("wrong-signature", describe(e));
        }
    }

    @SuppressWarnings("deprecation")
    private static int legacySignatureFlag() {
        return PackageManager.GET_SIGNATURES;
    }

    @SuppressWarnings("deprecation")
    private static Set<Signature> signers(PackageInfo info, boolean modern) {
        Set<Signature> out = new HashSet<>();
        Signature[] sigs = null;
        if (modern) {
            SigningInfo si = info.signingInfo;
            if (si != null) sigs = si.hasMultipleSigners() ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
        } else {
            sigs = info.signatures;
        }
        if (sigs != null) for (Signature s : sigs) out.add(s);
        return out;
    }

    @SuppressWarnings("deprecation")
    private static long codeOf(PackageInfo info) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
    }

    private long installedVersionCode() throws Exception {
        PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
        return codeOf(info);
    }

    private void launchInstaller(File apk) {
        Context ctx = getContext();
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".updater", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (getActivity() != null) getActivity().startActivity(intent);
        else ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    // ---- http

    /** Opens a GET with redirects off. Pass a null token to leave the Authorization header out. */
    private static HttpURLConnection open(String url, String tok, String accept) throws UpdateException {
        if (!NetRules.trustedRedirect(url)) throw new UpdateException("download-failed", "address not allowed");
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15_000);
            c.setReadTimeout(30_000);
            c.setRequestMethod("GET");
            c.setRequestProperty("User-Agent", "Lector-Android");
            c.setRequestProperty("Accept", accept);
            if (tok != null) {
                c.setRequestProperty("Authorization", "Bearer " + tok);
                c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
            }
            return c;
        } catch (IOException e) {
            throw new UpdateException("offline");
        }
    }

    private static String readAll(InputStream in) throws IOException {
        try (InputStream is = in; ByteArrayOutputStream bo = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) != -1) {
                bo.write(buf, 0, n);
                if (bo.size() > 2_000_000) throw new IOException("too large");
            }
            return new String(bo.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
