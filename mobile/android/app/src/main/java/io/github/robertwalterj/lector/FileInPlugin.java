// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Documents shared or opened into Lector (Share, or "Open with" from Files, Drive or Gmail).
 * The file is copied into the app's private cache so the web layer can read it, then deleted
 * by release() once it has been read. Nothing is uploaded; the copy never leaves the phone.
 */
@CapacitorPlugin(name = "FileIn")
public class FileInPlugin extends Plugin {

    private static final long MAX_BYTES = 60L * 1024 * 1024;
    private JSObject pending = null;

    @Override
    public void load() {
        purgeStale();
        capture(getActivity().getIntent());
    }

    /** Copies left behind by a crash or a skipped release() are removed after an hour. */
    private void purgeStale() {
        File[] old = inbox().listFiles();
        if (old == null) return;
        long cutoff = System.currentTimeMillis() - 60L * 60 * 1000;
        for (File f : old) if (f.isFile() && f.lastModified() < cutoff) f.delete();
    }

    /**
     * Only a content: address from another app is read. Never a file: path (another app could aim it at
     * one of Lector's own private files) and never one of Lector's own providers (its cache, exports and
     * updates are not documents). Everything the app then does with the bytes is decided by what they
     * are, not by what the sender called them.
     */
    static boolean acceptable(Uri uri, String ownPackage) {
        if (uri == null || !"content".equals(uri.getScheme())) return false;
        String auth = uri.getAuthority();
        return auth != null && !auth.equals(ownPackage) && !auth.startsWith(ownPackage + ".");
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (capture(intent)) notifyListeners("file", pending, true);
    }

    @PluginMethod
    public void take(PluginCall call) {
        JSObject out = pending != null ? pending : new JSObject();
        pending = null;
        call.resolve(out);
    }

    /** Deletes a copy made by this plugin. Refuses any path outside its own folder. */
    @PluginMethod
    public void release(PluginCall call) {
        String path = call.getString("path", "");
        try {
            File dir = inbox().getCanonicalFile();
            File f = new File(path).getCanonicalFile();
            if (f.getParentFile() != null && f.getParentFile().equals(dir)) f.delete();
        } catch (Exception ignored) {
            // Nothing to do: the cache is cleared by Android in any case.
        }
        call.resolve();
    }

    private File inbox() {
        File dir = new File(getContext().getCacheDir(), "inbox");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private boolean capture(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(action)) {
            uri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            String type = intent.getType();
            if (type != null && type.startsWith("text/plain") && intent.getCharSequenceExtra(Intent.EXTRA_TEXT) != null) return false; // ShareIn's job
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        }
        if (uri == null) return false;
        if (!acceptable(uri, getContext().getPackageName())) {
            // Consume it all the same, so it is not looked at again.
            intent.setAction(Intent.ACTION_MAIN);
            intent.setData(null);
            intent.removeExtra(Intent.EXTRA_STREAM);
            return false;
        }
        JSObject item = copy(uri, intent.getType());
        if (item == null) return false;
        pending = item;
        // Consume the intent so returning to the app does not open the file twice.
        intent.setAction(Intent.ACTION_MAIN);
        intent.setData(null);
        intent.removeExtra(Intent.EXTRA_STREAM);
        return true;
    }

    private JSObject copy(Uri uri, String intentType) {
        ContentResolver cr = getContext().getContentResolver();
        String name = "document";
        long size = -1;
        try (Cursor c = cr.query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int s = c.getColumnIndex(OpenableColumns.SIZE);
                if (n >= 0 && !c.isNull(n)) name = c.getString(n);
                if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
            }
        } catch (Exception ignored) {
            // Some apps share a plain file URI with no metadata.
        }
        JSObject item = new JSObject();
        String mime = cr.getType(uri);
        if (mime == null) mime = intentType != null ? intentType : "";
        item.put("name", name.length() > 200 ? name.substring(0, 200) : name);
        item.put("mime", mime);
        if (size > MAX_BYTES) {
            item.put("error", "too-big");
            return item;
        }
        String safe = name.replaceAll("[^A-Za-z0-9._-]", "_");
        if (safe.length() > 80) safe = safe.substring(safe.length() - 80);
        File out = new File(inbox(), System.currentTimeMillis() + "-" + safe);
        long total = 0;
        try (InputStream in = cr.openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
            if (in == null) throw new Exception("no stream");
            byte[] buf = new byte[64 * 1024];
            int r;
            while ((r = in.read(buf)) != -1) {
                total += r;
                if (total > MAX_BYTES) throw new SecurityException("too-big");
                os.write(buf, 0, r);
            }
        } catch (SecurityException e) {
            out.delete();
            item.put("error", "too-big".equals(e.getMessage()) ? "too-big" : "no-access");
            return item;
        } catch (Exception e) {
            out.delete();
            item.put("error", "no-access");
            return item;
        }
        item.put("path", out.getAbsolutePath());
        item.put("size", total);
        return item;
    }
}
