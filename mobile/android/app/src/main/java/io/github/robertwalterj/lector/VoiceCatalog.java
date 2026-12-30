// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream;

/**
 * The neural voices Lector can download, and the code that downloads, verifies and unpacks them.
 *
 * Voices are grouped into packs: one download, one folder under files/voices/, one or more voices.
 * (Kokoro is one pack with several speakers.) The release assets come from the sherpa-onnx
 * "tts-models" GitHub release. Each pack has a pinned size and SHA-256, checked BEFORE anything is
 * unpacked. A pack is "installed" when its folder holds the marker file ".ok", which is written last.
 * Do not add a voice here without checking its licence allows free redistribution and commercial use.
 */
final class VoiceCatalog {

    static final String RELEASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/";

    /** One downloadable archive. */
    static final class Pack {
        final String id;        // also the archive name without .tar.bz2, and the folder name
        final String family;    // "kokoro", "vits" (Piper voices run on the VITS config) or "supertonic"
        final long bytes;       // exact archive size
        final String sha256;
        final String model;     // model file name inside the pack folder
        final String voicesFile; // kokoro only: voices.bin
        final String[] required; // every file that must be in the unpacked folder (the model file for most packs)
        Pack(String id, String family, long bytes, String sha256, String model, String voicesFile) {
            this(id, family, bytes, sha256, model, voicesFile, new String[] {model});
        }
        Pack(String id, String family, long bytes, String sha256, String model, String voicesFile, String[] required) {
            this.id = id;
            this.family = family;
            this.bytes = bytes;
            this.sha256 = sha256;
            this.model = model;
            this.voicesFile = voicesFile;
            this.required = required;
        }
        String url() { return RELEASE + id + ".tar.bz2"; }
        int sizeMB() { return (int) Math.round(bytes / 1_048_576.0); }
    }

    /** One voice the reader can pick. */
    static final class Voice {
        final String id;      // what JS uses, e.g. "neural:kokoro-bella"
        final String name;
        final String lang;    // BCP-47
        final String pack;
        final int sid;        // speaker id inside the pack
        final String quality; // "studio" (Supertonic), "good" (Piper) or "natural" (Kokoro, the slow one)
        final String licence;
        Voice(String id, String name, String lang, String pack, int sid, String quality, String licence) {
            this.id = id;
            this.name = name;
            this.lang = lang;
            this.pack = pack;
            this.sid = sid;
            this.quality = quality;
            this.licence = licence;
        }
    }

    static final Pack[] PACKS = {
        // Supertonic 2 (Supertone Inc.), English, int8, 44100 Hz. Code MIT; model weights OpenRAIL-M. 10 speakers.
        // No espeak-ng and no tokens.txt: the pack is seven files, and the engine reads raw characters (see SpeechText).
        new Pack("sherpa-onnx-supertonic-tts-int8-2026-03-06", "supertonic", 84692981L,
            "8c74359f63edd5045d47747f65331f0f6dbcbc91d7e898dd756d631295fe3259", "vector_estimator.int8.onnx", null,
            new String[] {"duration_predictor.int8.onnx", "text_encoder.int8.onnx", "vector_estimator.int8.onnx",
                "vocoder.int8.onnx", "tts.json", "unicode_indexer.bin", "voice.bin"}),
        // Kokoro v0.19, English, int8. Apache-2.0 (the archive carries the licence file). 11 speakers.
        new Pack("kokoro-int8-en-v0_19", "kokoro", 103248205L,
            "c9f0dd393615805b0bab050c340834d5e684e732aec91c0e860cd30e982c08bd", "model.int8.onnx", "voices.bin"),
        // Piper en_GB alba, medium. Voice data CC BY 4.0 (University of Edinburgh); credit is in THIRD_PARTY_NOTICES.
        new Pack("vits-piper-en_GB-alba-medium", "vits", 67212349L,
            "fcd45962906933eec4431d3688f7d74aaac8713c87c6717f91fd3b23463aa1a1", "en_GB-alba-medium.onnx", null),
        // Piper en_GB cori, medium. Public domain (LibriVox recordings).
        new Pack("vits-piper-en_GB-cori-medium", "vits", 67257412L,
            "49c9a5361bbdd95d7ca9687c4de11e5908481f65e7c7c368960df79949fdac2b", "en_GB-cori-medium.onnx", null),
        // Piper en_US joe, medium. CC0 (Nabu Casa voice datasets).
        new Pack("vits-piper-en_US-joe-medium", "vits", 67169394L,
            "261b903a1fb2ce621e2b5b14233cd41223c3b9f9590f896c11daee4df22d9bd3", "en_US-joe-medium.onnx", null),
    };

    // Kokoro v0.19 speaker order (sherpa-onnx docs): 0 af, 1 af_bella, 2 af_nicole, 3 af_sarah, 4 af_sky,
    // 5 am_adam, 6 am_michael, 7 bf_emma, 8 bf_isabella, 9 bm_george, 10 bm_lewis.
    // Best quality and quick first (Supertonic, then Piper), the slow Kokoro last. Supertonic sids: 0 to 4 are female (F1 to F5), 5 to 9 male (M1 to M5).
    static final Voice[] VOICES = {
        new Voice("neural:supertonic-f1", "Ava (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 0, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-f2", "Clara (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 1, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-f3", "Nora (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 2, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-f4", "Hazel (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 3, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-f5", "Iris (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 4, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-m1", "Owen (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 5, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-m2", "Felix (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 6, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-m3", "Silas (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 7, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-m4", "Theo (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 8, "studio", "OpenRAIL-M"),
        new Voice("neural:supertonic-m5", "Arlo (American)", "en-US", "sherpa-onnx-supertonic-tts-int8-2026-03-06", 9, "studio", "OpenRAIL-M"),
        new Voice("neural:piper-joe", "Joe (American)", "en-US", "vits-piper-en_US-joe-medium", 0, "good", "CC0"),
        new Voice("neural:piper-cori", "Cori (English)", "en-GB", "vits-piper-en_GB-cori-medium", 0, "good", "Public domain"),
        new Voice("neural:piper-alba", "Alba (Scottish)", "en-GB", "vits-piper-en_GB-alba-medium", 0, "good", "CC-BY-4.0"),
        new Voice("neural:kokoro-bella", "Bella (American)", "en-US", "kokoro-int8-en-v0_19", 1, "natural", "Apache-2.0"),
        new Voice("neural:kokoro-michael", "Michael (American)", "en-US", "kokoro-int8-en-v0_19", 6, "natural", "Apache-2.0"),
        new Voice("neural:kokoro-emma", "Emma (British)", "en-GB", "kokoro-int8-en-v0_19", 7, "natural", "Apache-2.0"),
    };

    private VoiceCatalog() {}

    static Voice voice(String id) {
        for (Voice v : VOICES) if (v.id.equals(id)) return v;
        return null;
    }

    static Pack pack(String id) {
        for (Pack p : PACKS) if (p.id.equals(id)) return p;
        return null;
    }

    static boolean isNeural(String voiceId) {
        return voiceId != null && voiceId.startsWith("neural:");
    }

    static File voicesRoot(Context ctx) {
        return new File(ctx.getFilesDir(), "voices");
    }

    static File packDir(Context ctx, Pack p) {
        return new File(voicesRoot(ctx), p.id);
    }

    static boolean installed(Context ctx, Pack p) {
        return new File(packDir(ctx, p), ".ok").isFile();
    }

    /** Removes a pack (all the voices in it). Safe to call when it is not installed. */
    static void remove(Context ctx, Pack p) {
        deleteTree(packDir(ctx, p));
        deleteTree(new File(voicesRoot(ctx), p.id + ".tmp"));
        new File(voicesRoot(ctx), p.id + ".tar.bz2.part").delete();
    }

    static void deleteTree(File f) {
        if (!f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    /** Progress callback: phase is "download", "verify" or "unpack". */
    interface Progress {
        void on(String phase, long done, long total);
    }

    /**
     * Downloads (resuming a partial file if there is one), verifies the SHA-256, unpacks into a
     * temporary folder and renames it into place. Throws IOException on any failure, including
     * "hash-mismatch" (the bad file is deleted) and "canceled".
     */
    static void install(Context ctx, Pack p, AtomicBoolean cancel, Progress progress) throws IOException {
        if (installed(ctx, p)) return;
        File root = voicesRoot(ctx);
        if (!root.isDirectory() && !root.mkdirs()) throw new IOException("storage");
        File part = new File(root, p.id + ".tar.bz2.part");
        download(p, part, cancel, progress);

        progress.on("verify", 0, p.bytes);
        String got = sha256(part, cancel);
        if (!got.equalsIgnoreCase(p.sha256)) {
            part.delete();
            throw new IOException("hash-mismatch");
        }
        progress.on("verify", p.bytes, p.bytes);

        File tmp = new File(root, p.id + ".tmp");
        deleteTree(tmp);
        try {
            unpack(part, tmp, p.bytes, cancel, progress);
            for (String f : p.required) if (!new File(tmp, f).isFile()) throw new IOException("bad-archive");
            File dest = packDir(ctx, p);
            deleteTree(dest);
            if (!tmp.renameTo(dest)) throw new IOException("storage");
            if (!new File(dest, ".ok").createNewFile()) throw new IOException("storage");
        } catch (IOException | RuntimeException e) {
            deleteTree(tmp);
            throw e;
        }
        part.delete();
    }

    private static void download(Pack p, File part, AtomicBoolean cancel, Progress progress) throws IOException {
        long have = part.isFile() ? part.length() : 0;
        if (have > p.bytes) {
            part.delete();
            have = 0;
        }
        if (have == p.bytes) {
            progress.on("download", have, p.bytes);
            return;
        }
        HttpURLConnection c = open(p.url(), have);
        try {
            int code = c.getResponseCode();
            if (code == 416) { // the partial file is not usable; start again
                part.delete();
                c.disconnect();
                have = 0;
                c = open(p.url(), 0);
                code = c.getResponseCode();
            }
            if (code == 200) have = 0; // the server ignored the range: it is sending everything
            else if (code != 206) throw new IOException("http-" + code);
            try (InputStream in = new BufferedInputStream(c.getInputStream(), 1 << 16);
                 OutputStream out = new FileOutputStream(part, have > 0)) {
                byte[] buf = new byte[1 << 16];
                long done = have;
                long lastReport = 0;
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (cancel.get()) throw new IOException("canceled"); // the .part file is kept for next time
                    done += n;
                    if (done > p.bytes) { // more than the pinned size: not our file
                        out.close();
                        part.delete();
                        throw new IOException("too-large");
                    }
                    out.write(buf, 0, n);
                    long now = System.currentTimeMillis();
                    if (now - lastReport > 250) {
                        lastReport = now;
                        progress.on("download", done, p.bytes);
                    }
                }
                progress.on("download", done, p.bytes);
            }
        } finally {
            c.disconnect();
        }
        if (part.length() != p.bytes) throw new IOException("incomplete"); // the next try resumes
    }

    /** Opens the URL, following redirects by hand (GitHub sends assets to another host). No credentials are ever sent. */
    private static HttpURLConnection open(String url, long from) throws IOException {
        if (!NetRules.trustedRedirect(url)) throw new IOException("redirect");
        String current = url;
        for (int hops = 0; hops < 6; hops++) {
            HttpURLConnection c = (HttpURLConnection) new URL(current).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15_000);
            c.setReadTimeout(30_000);
            c.setRequestProperty("User-Agent", "Lector");
            if (from > 0) c.setRequestProperty("Range", "bytes=" + from + "-");
            int code = c.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                // Only GitHub's own hosts, over https, on the default port (NetRules).
                if (!NetRules.trustedRedirect(loc)) throw new IOException("redirect");
                current = loc;
                continue;
            }
            return c;
        }
        throw new IOException("redirect");
    }

    static String sha256(File f, AtomicBoolean cancel) throws IOException {
        try (InputStream in = new BufferedInputStream(new FileInputStream(f), 1 << 16)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) != -1) {
                if (cancel != null && cancel.get()) throw new IOException("canceled");
                md.update(buf, 0, n);
            }
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) sb.append(String.format(Locale.ROOT, "%02x", b));
            return sb.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    /**
     * Unpacks a .tar.bz2 into dest, dropping the single top-level folder. Refuses (bad-archive) any path that
     * escapes dest, any absolute path, any link (symbolic or hard) and any device or pipe; stops at TarRules'
     * entry and size limits.
     */
    private static void unpack(File archive, File dest, long total, AtomicBoolean cancel, Progress progress) throws IOException {
        if (!dest.mkdirs()) throw new IOException("storage");
        String destPath = dest.getCanonicalPath() + File.separator;
        long maxBytes = TarRules.maxUnpackedBytes(total);
        long written = 0;
        long lastReport = 0;
        long entries = 0;
        try (TarArchiveInputStream tar = new TarArchiveInputStream(
                new BZip2CompressorInputStream(new BufferedInputStream(new FileInputStream(archive), 1 << 16)))) {
            TarArchiveEntry e;
            while ((e = tar.getNextEntry()) != null) {
                if (cancel.get()) throw new IOException("canceled");
                if (++entries > TarRules.MAX_ENTRIES) throw new IOException("bad-archive");
                if (e.isSymbolicLink() || e.isLink() || !(e.isDirectory() || e.isFile())) throw new IOException("bad-archive");
                if (e.getSize() > maxBytes - written) throw new IOException("bad-archive");
                String rel = TarRules.relativeName(e.getName());
                if (rel == null) continue; // the top folder itself
                File out = new File(dest, rel);
                if (!out.getCanonicalPath().startsWith(destPath)) throw new IOException("bad-archive");
                if (e.isDirectory()) {
                    out.mkdirs();
                } else {
                    File parent = out.getParentFile();
                    if (parent != null) parent.mkdirs();
                    try (OutputStream os = new FileOutputStream(out)) {
                        byte[] buf = new byte[1 << 16];
                        int n;
                        while ((n = tar.read(buf)) != -1) {
                            written += n;
                            if (written > maxBytes) throw new IOException("bad-archive");
                            os.write(buf, 0, n);
                        }
                    }
                }
                long now = System.currentTimeMillis();
                if (now - lastReport > 250) {
                    lastReport = now;
                    // The unpack size is not known up front; report entries as a rough pulse.
                    progress.on("unpack", entries, -1);
                }
            }
        }
    }

    /** All voices as plain data for the plugin. */
    static List<Voice> all() {
        List<Voice> list = new ArrayList<>();
        for (Voice v : VOICES) list.add(v);
        return list;
    }
}
