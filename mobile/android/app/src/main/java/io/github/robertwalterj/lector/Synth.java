// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;
import java.io.File;
import java.io.IOException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Neural text to speech, shared by the Reader service and (workstream B) the Exporter.
 *
 * <pre>
 *   Synth s = Synth.get(context);
 *   Synth.Pcm pcm = s.synthesize("Hello there.", "neural:kokoro-bella", 1.0f);
 *   // pcm.samples is mono 16-bit PCM, pcm.sampleRate is 24000 (Kokoro) or 22050 (Piper)
 * </pre>
 *
 * One voice pack is held in memory at a time; asking for a voice from another pack swaps it. Calls are
 * serialised (synchronized), so use one background thread per caller. Only neural voices are handled
 * here: for "system:*" voices use android.speech.tts.TextToSpeech (synthesizeToFile) instead.
 * Throws IOException("not-installed") if the voice's pack has not been downloaded.
 */
public final class Synth {

    /** Mono 16-bit PCM. */
    public static final class Pcm {
        public final short[] samples;
        public final int sampleRate;
        Pcm(short[] samples, int sampleRate) {
            this.samples = samples;
            this.sampleRate = sampleRate;
        }
        public long durationMs() {
            return sampleRate <= 0 ? 0 : samples.length * 1000L / sampleRate;
        }
    }

    private static Synth shared;

    public static synchronized Synth get(Context ctx) {
        if (shared == null) shared = new Synth(ctx.getApplicationContext());
        return shared;
    }

    private final Context ctx;
    private OfflineTts tts;
    private String loadedPack = "";

    private Synth(Context ctx) {
        this.ctx = ctx;
    }

    public static boolean isNeural(String voiceId) {
        return VoiceCatalog.isNeural(voiceId);
    }

    public static boolean isInstalled(Context ctx, String voiceId) {
        VoiceCatalog.Voice v = VoiceCatalog.voice(voiceId);
        return v != null && VoiceCatalog.installed(ctx, VoiceCatalog.pack(v.pack));
    }

    /** Speed is clamped to 0.5 to 3. Returns silence-free audio; the caller adds any pause it wants. */
    public synchronized Pcm synthesize(String text, String voiceId, float rate) throws IOException {
        VoiceCatalog.Voice v = VoiceCatalog.voice(voiceId);
        if (v == null) throw new IOException("unknown-voice");
        OfflineTts engine = load(VoiceCatalog.pack(v.pack));
        String clean = text == null ? "" : text.trim();
        if (clean.isEmpty()) return new Pcm(new short[0], engine.sampleRate());
        float speed = Math.max(0.5f, Math.min(3f, rate));
        GeneratedAudio audio = engine.generate(clean, v.sid, speed);
        float[] f = audio.getSamples();
        // An engine that cannot turn the text into sounds returns no samples rather than an error.
        if (f == null || f.length == 0) throw new IOException("no-audio");
        short[] out = new short[f.length];
        for (int i = 0; i < f.length; i++) {
            float x = f[i] * 32767f;
            out[i] = (short) (x > 32767f ? 32767 : (x < -32768f ? -32768 : x));
        }
        return new Pcm(out, audio.getSampleRate());
    }

    /** The sample rate of a voice's pack, loading it if needed (the player needs it before the first sentence). */
    public synchronized int sampleRate(String voiceId) throws IOException {
        VoiceCatalog.Voice v = VoiceCatalog.voice(voiceId);
        if (v == null) throw new IOException("unknown-voice");
        return load(VoiceCatalog.pack(v.pack)).sampleRate();
    }

    public synchronized void release() {
        if (tts != null) tts.release();
        tts = null;
        loadedPack = "";
    }

    private OfflineTts load(VoiceCatalog.Pack p) throws IOException {
        if (tts != null && loadedPack.equals(p.id)) return tts;
        release();
        if (!VoiceCatalog.installed(ctx, p)) throw new IOException("not-installed");
        File dir = VoiceCatalog.packDir(ctx, p);
        String data = new File(dir, "espeak-ng-data").getPath();
        String tokens = new File(dir, "tokens.txt").getPath();
        String model = new File(dir, p.model).getPath();

        OfflineTtsModelConfig mc = new OfflineTtsModelConfig();
        if ("kokoro".equals(p.family)) {
            OfflineTtsKokoroModelConfig k = new OfflineTtsKokoroModelConfig();
            k.setModel(model);
            k.setVoices(new File(dir, p.voicesFile).getPath());
            k.setTokens(tokens);
            k.setDataDir(data);
            mc.setKokoro(k);
        } else {
            OfflineTtsVitsModelConfig vits = new OfflineTtsVitsModelConfig();
            vits.setModel(model);
            vits.setTokens(tokens);
            vits.setDataDir(data);
            mc.setVits(vits);
        }
        mc.setNumThreads(Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() / 2)));
        mc.setDebug(false);
        mc.setProvider("cpu");
        OfflineTtsConfig cfg = new OfflineTtsConfig();
        cfg.setModel(mc);
        cfg.setMaxNumSentences(1);
        try {
            tts = new OfflineTts(null, cfg); // null: load from files, not from the APK's assets
        } catch (RuntimeException | UnsatisfiedLinkError e) {
            tts = null;
            throw new IOException("engine-failed: " + e.getMessage());
        }
        loadedPack = p.id;
        return tts;
    }

    // ---- word timing estimate -----------------------------------------------------------------

    private static final Pattern WORD = Pattern.compile("\\S+");

    /**
     * Spreads a sentence's speaking time over its words by character length (plus one for the gap).
     * Returns rows of {start, end, startMs, endMs}: character offsets in the text, and time from the start of the sentence.
     * Mirrors estimateWordTimings in mobile/web/lib/native-reader.js.
     */
    public static int[][] estimateWords(String text, int durationMs) {
        java.util.ArrayList<int[]> spans = new java.util.ArrayList<>();
        Matcher m = WORD.matcher(text);
        long weight = 0;
        while (m.find()) {
            spans.add(new int[] {m.start(), m.end(), 0, 0});
            weight += (m.end() - m.start()) + 1;
        }
        long acc = 0;
        for (int[] s : spans) {
            long w = (s[1] - s[0]) + 1;
            s[2] = (int) (acc * durationMs / Math.max(1, weight));
            acc += w;
            s[3] = (int) (acc * durationMs / Math.max(1, weight));
        }
        return spans.toArray(new int[0][]);
    }
}
