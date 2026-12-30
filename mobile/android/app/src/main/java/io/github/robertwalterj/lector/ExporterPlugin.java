// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * Export and sharing: audio (.m4a), quote cards (.png), quote videos (.mp4) and the share sheet.
 * Everything is made on the phone, in cache/exports, and nothing is uploaded. One export at a time.
 * Progress arrives as "progress" events: {op: "audio"|"video", done, total}.
 */
@CapacitorPlugin(name = "Exporter")
public class ExporterPlugin extends Plugin {

    private static final long KEEP_MS = 24L * 3600 * 1000;
    private static final int GAP_MS = 220;
    private static final int GAP_CHAPTER_MS = 650;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean(false);
    private final AtomicBoolean cancel = new AtomicBoolean(false);
    private volatile File partial;

    private interface Job {
        JSObject run() throws Exception;
    }

    @Override
    protected void handleOnDestroy() {
        cancel.set(true);
        worker.shutdownNow();
        super.handleOnDestroy();
    }

    // ---- plumbing

    private File exportsDir() {
        File d = new File(getContext().getCacheDir(), "exports");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    private void purgeOld() {
        File[] fs = exportsDir().listFiles();
        if (fs == null) return;
        long cutoff = System.currentTimeMillis() - KEEP_MS;
        for (File f : fs) {
            if (f.isFile() && f.lastModified() < cutoff) f.delete();
            else if (f.isDirectory()) {
                File[] inner = f.listFiles();
                if (inner != null) for (File i : inner) if (i.lastModified() < cutoff) i.delete();
            }
        }
    }

    private File ownFile(String path) throws ExportError {
        try {
            if (path == null || path.isEmpty()) throw new ExportError("bad-path", "That file is not one of ours.");
            String p = path.startsWith("file://") ? path.substring(7) : path;
            File f = new File(p).getCanonicalFile();
            String root = exportsDir().getCanonicalPath() + File.separator;
            if (!f.getPath().startsWith(root) || !f.isFile()) throw new ExportError("bad-path", "That file is not one of ours.");
            return f;
        } catch (IOException e) {
            throw new ExportError("bad-path", "That file is not one of ours.");
        }
    }

    private static String slug(String s) {
        String t = s == null ? "" : s.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "-").replaceAll("^-+|-+$", "");
        if (t.length() > 40) t = t.substring(0, 40).replaceAll("-+$", "");
        return t.isEmpty() ? "export" : t;
    }

    private File newFile(String name, String ext) {
        String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date());
        return new File(exportsDir(), "lector-" + slug(name) + "-" + stamp + "." + ext);
    }

    private void progress(String op, int done, int total) {
        JSObject p = new JSObject();
        p.put("op", op);
        p.put("done", done);
        p.put("total", total);
        notifyListeners("progress", p);
    }

    private void run(PluginCall call, Job job) {
        if (!busy.compareAndSet(false, true)) {
            call.reject("Another export is still running.", "busy");
            return;
        }
        cancel.set(false);
        partial = null;
        worker.execute(() -> {
            try {
                purgeOld();
                call.resolve(job.run());
            } catch (ExportError e) {
                discardPartial();
                call.reject(e.getMessage(), e.code);
            } catch (Throwable t) {
                discardPartial();
                String m = t.getMessage();
                call.reject("The export failed" + (m == null || m.isEmpty() ? "." : ": " + m), "failed");
            } finally {
                busy.set(false);
            }
        });
    }

    private void discardPartial() {
        File f = partial;
        partial = null;
        if (f != null && f.exists()) f.delete();
    }

    // ---- audio

    /** audio({sentences:[{text}], voiceId?, rate?, lang?, title?, chapters?:[{title, sentence}]}) */
    @PluginMethod
    public void audio(PluginCall call) {
        final JSArray sents = call.getArray("sentences");
        final String voiceId = call.getString("voiceId", "");
        final String lang = call.getString("lang", "");
        final String title = call.getString("title", "audio");
        final float rate = call.getFloat("rate", 1f);
        final JSArray chaps = call.getArray("chapters");
        if (sents == null || sents.length() == 0) {
            call.reject("There is nothing to read.", "bad-spec");
            return;
        }
        run(call, () -> {
            int n = sents.length();
            String[] text = new String[n];
            for (int i = 0; i < n; i++) {
                Object o = sents.opt(i);
                text[i] = o instanceof JSONObject ? ((JSONObject) o).optString("text", "") : String.valueOf(o == null ? "" : o);
            }
            // chapter title by sentence index
            String[] chapterAt = new String[n];
            int chapterCount = 0;
            if (chaps != null) {
                for (int i = 0; i < chaps.length(); i++) {
                    JSONObject c = chaps.optJSONObject(i);
                    if (c == null) continue;
                    int s = c.optInt("sentence", -1);
                    if (s >= 0 && s < n && chapterAt[s] == null) {
                        chapterAt[s] = c.optString("title", "Chapter " + (chapterCount + 1));
                        chapterCount++;
                    }
                }
            }

            File out = newFile(title, "m4a");
            partial = out;
            File tmp = new File(exportsDir(), "tmp");
            ExportSynth synth = Synth.isNeural(voiceId)
                ? new NeuralSynthesizer(getContext(), voiceId, rate)
                : new SystemSynthesizer(getContext(), tmp, voiceId, rate, lang);
            AacWriter writer = null;
            JSArray timings = new JSArray();
            List<Long> chStart = new ArrayList<>();
            List<String> chTitle = new ArrayList<>();
            boolean finished = false;
            try {
                writer = new AacWriter(out);
                for (int i = 0; i < n; i++) {
                    if (cancel.get()) throw ExportError.cancelled();
                    long start = writer.positionMs();
                    if (chapterAt[i] != null) {
                        chStart.add(start);
                        chTitle.add(chapterAt[i]);
                    }
                    for (String piece : split(text[i], synth.maxChars())) {
                        ExportSynth.Pcm p = synth.synth(piece);
                        writer.write(AacWriter.resample(p.samples, p.sampleRate, AacWriter.RATE));
                    }
                    long end = writer.positionMs();
                    JSObject t = new JSObject();
                    t.put("sentence", i);
                    t.put("startMs", start);
                    t.put("endMs", end);
                    timings.put(t);
                    boolean nextChapter = i + 1 < n && chapterAt[i + 1] != null;
                    writer.writeSilence(nextChapter ? GAP_CHAPTER_MS : GAP_MS);
                    progress("audio", i + 1, n);
                }
                writer.finish();
                finished = true;
            } finally {
                synth.close();
                if (!finished && writer != null) writer.abort();
            }
            boolean chaptersWritten = false;
            if (!chStart.isEmpty()) {
                long[] st = new long[chStart.size()];
                for (int i = 0; i < st.length; i++) st[i] = chStart.get(i);
                chaptersWritten = Mp4Chapters.inject(out, st, chTitle.toArray(new String[0]));
            }
            JSObject res = new JSObject();
            res.put("path", out.getAbsolutePath());
            res.put("durationMs", AudioEnvelope.durationMs(out));
            res.put("timings", timings);
            res.put("chaptersWritten", chaptersWritten);
            res.put("chapterCount", chStart.size());
            partial = null;
            return res;
        });
    }

    /** Splits text no longer than max at spaces, never mid-word unless a single word is longer than max. */
    static List<String> split(String s, int max) {
        List<String> out = new ArrayList<>();
        String t = s == null ? "" : s.trim();
        if (t.isEmpty()) {
            out.add("");
            return out;
        }
        while (t.length() > max) {
            int cut = t.lastIndexOf(' ', max);
            if (cut < max / 2) cut = max;
            out.add(t.substring(0, cut).trim());
            t = t.substring(cut).trim();
        }
        out.add(t);
        return out;
    }

    // ---- card

    /** card({spec}) -> {path, width, height} */
    @PluginMethod
    public void card(PluginCall call) {
        final JSObject specObj = call.getObject("spec");
        run(call, () -> {
            CardSpec spec = CardSpec.parse(specObj);
            File out = newFile(spec.title.isEmpty() ? "card" : spec.title, "png");
            partial = out;
            CardRenderer r = new CardRenderer(getContext(), spec);
            Bitmap bmp = r.renderCard();
            try (FileOutputStream os = new FileOutputStream(out)) {
                if (!bmp.compress(Bitmap.CompressFormat.PNG, 100, os)) throw new ExportError("failed", "The card could not be saved.");
            } finally {
                bmp.recycle();
            }
            JSObject res = new JSObject();
            res.put("path", out.getAbsolutePath());
            res.put("width", spec.width);
            res.put("height", spec.height);
            partial = null;
            return res;
        });
    }

    // ---- video

    /** video({spec, audioPath, timings?}) -> {path, durationMs, width, height}. Word timings come from spec.words. */
    @PluginMethod
    public void video(PluginCall call) {
        final JSObject specObj = call.getObject("spec");
        final String audioPath = call.getString("audioPath", "");
        run(call, () -> {
            CardSpec spec = CardSpec.parse(specObj);
            File audio = ownFile(audioPath);
            File out = newFile(spec.title.isEmpty() ? "video" : spec.title, "mp4");
            partial = out;
            VideoExporter.run(getContext(), spec, audio, out, cancel, (d, t) -> progress("video", d, t));
            JSObject res = new JSObject();
            res.put("path", out.getAbsolutePath());
            res.put("durationMs", AudioEnvelope.durationMs(audio) + VideoExporter.LEAD_MS + VideoExporter.TAIL_MS);
            res.put("width", spec.width);
            res.put("height", spec.height);
            partial = null;
            return res;
        });
    }

    // ---- cancel and clean up

    @PluginMethod
    public void cancel(PluginCall call) {
        cancel.set(true);
        call.resolve();
    }

    /** Deletes every finished export (not the one being made). */
    @PluginMethod
    public void clear(PluginCall call) {
        File[] fs = exportsDir().listFiles();
        if (fs != null && !busy.get()) for (File f : fs) if (f.isFile()) f.delete();
        call.resolve();
    }

    // ---- save a small text file (the backup)

    /**
     * saveFile({name, text, mime?}) writes a small text file for the user to keep.
     * On Android 10 and later it goes straight into Downloads (MediaStore, no permission needed) and resolves
     * {saved: true, name}. Where that is not possible (older Android, or MediaStore refuses) the file is written
     * to cache/exports and resolves {saved: false, path} so the web side can open the share sheet instead.
     * It never claims success it did not have.
     */
    @PluginMethod
    public void saveFile(PluginCall call) {
        final String name = safeName(call.getString("name", ""));
        final String text = call.getString("text", "");
        String m = call.getString("mime", "application/json");
        final String mime = (m == null || m.isEmpty()) ? "application/json" : m;
        if (text == null || text.isEmpty()) {
            call.reject("There is nothing to save.", "bad-spec");
            return;
        }
        worker.execute(() -> {
            byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    JSObject res = new JSObject();
                    res.put("saved", true);
                    res.put("name", saveToDownloads(name, mime, bytes));
                    call.resolve(res);
                    return;
                } catch (Exception e) {
                    // fall through to the share sheet
                }
            }
            try {
                File out = new File(exportsDir(), name);
                try (FileOutputStream os = new FileOutputStream(out)) {
                    os.write(bytes);
                }
                JSObject res = new JSObject();
                res.put("saved", false);
                res.put("path", out.getAbsolutePath());
                call.resolve(res);
            } catch (IOException e) {
                call.reject("The file could not be saved.", "failed");
            }
        });
    }

    /** Writes into the public Downloads folder. Returns the name it was saved under. Android 10+ only. */
    private String saveToDownloads(String name, String mime, byte[] bytes) throws IOException {
        ContentResolver cr = getContext().getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download");
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) throw new IOException("MediaStore refused the file");
        try {
            try (OutputStream os = cr.openOutputStream(uri)) {
                if (os == null) throw new IOException("no stream");
                os.write(bytes);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, done, null, null);
        } catch (IOException | RuntimeException e) {
            try {
                cr.delete(uri, null, null);
            } catch (RuntimeException ignored) {
                // nothing more to clean up
            }
            throw e instanceof IOException ? (IOException) e : new IOException(e);
        }
        return name;
    }

    private static String safeName(String name) {
        String n = name == null ? "" : name.replaceAll("[^A-Za-z0-9._-]+", "-").replaceAll("^[.-]+", "");
        if (n.length() > 80) n = n.substring(0, 80);
        return n.isEmpty() ? "lector-backup.json" : n;
    }

    // ---- share

    /** share({paths:[...], mime?, text?, title?}) opens the share sheet. */
    @PluginMethod
    public void share(PluginCall call) {
        try {
            JSArray arr = call.getArray("paths");
            String text = call.getString("text", "");
            String title = call.getString("title", "Share");
            String mime = call.getString("mime", "");
            ArrayList<Uri> uris = new ArrayList<>();
            ArrayList<String> mimes = new ArrayList<>();
            Context ctx = getContext();
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    File f = ownFile(arr.optString(i, ""));
                    uris.add(FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".exports", f));
                    mimes.add(guessMime(f.getName()));
                }
            }
            if (uris.isEmpty() && (text == null || text.isEmpty())) {
                call.reject("There is nothing to share.", "bad-spec");
                return;
            }
            if (mime == null || mime.isEmpty()) mime = commonMime(mimes);
            Intent send = new Intent(uris.size() > 1 ? Intent.ACTION_SEND_MULTIPLE : Intent.ACTION_SEND);
            if (uris.isEmpty()) {
                send.setType("text/plain");
            } else {
                send.setType(mime);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                ClipData clip = ClipData.newUri(ctx.getContentResolver(), "Lector", uris.get(0));
                for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
                send.setClipData(clip);
                if (uris.size() > 1) send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
                else send.putExtra(Intent.EXTRA_STREAM, uris.get(0));
            }
            if (text != null && !text.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, text);
            Intent chooser = Intent.createChooser(send, title);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (getActivity() != null) {
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(chooser);
                        call.resolve();
                    } catch (RuntimeException e) {
                        call.reject("The share sheet could not open.", "failed");
                    }
                });
            } else {
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(chooser);
                call.resolve();
            }
        } catch (ExportError e) {
            call.reject(e.getMessage(), e.code);
        } catch (RuntimeException e) {
            call.reject("The share sheet could not open.", "failed");
        }
    }

    private static String guessMime(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".m4a")) return "audio/mp4";
        if (n.endsWith(".mp4")) return "video/mp4";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    private static String commonMime(List<String> mimes) {
        if (mimes.isEmpty()) return "*/*";
        String first = mimes.get(0);
        boolean same = true;
        for (String m : mimes) if (!m.equals(first)) same = false;
        if (same) return first;
        String type = first.substring(0, first.indexOf('/'));
        for (String m : mimes) if (!m.startsWith(type + "/")) return "*/*";
        return type + "/*";
    }
}
