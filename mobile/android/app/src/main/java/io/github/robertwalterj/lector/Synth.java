// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsSupertonicModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Neural text to speech, shared by the Reader service and (workstream B) the Exporter.
 *
 * <pre>
 *   Synth s = Synth.get(context);
 *   Synth.Pcm pcm = s.synthesize("Hello there.", "neural:kokoro-bella", 1.0f);
 *   // pcm.samples is mono 16-bit PCM, pcm.sampleRate is 24000 (Kokoro), 22050 (Piper) or 44100 (Supertonic)
 * </pre>
 *
 * Up to two voice packs are held in memory (the least recently used one is let go when a third is asked for),
 * so switching between two voices, or between a Kokoro speaker and a Piper voice, does not reload a model.
 * Each pack has its own lock: a sentence being made with one does not hold up the other, and warming a pack
 * ({@link #warm}) does not block speech from the pack already loaded. Two calls on the same pack are serialised.
 * Only neural voices are handled here: for "system:*" voices use android.speech.tts.TextToSpeech.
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

    /** One loaded pack. `lock` is held while it generates or is released, so a release waits for a sentence in progress. */
    private static final class Engine {
        final String packId;
        final OfflineTts tts;
        final int sampleRate;
        final Object lock = new Object();
        boolean released; // guarded by lock
        volatile long lastUsed;
        Engine(String packId, OfflineTts tts) {
            this.packId = packId;
            this.tts = tts;
            this.sampleRate = tts.sampleRate();
            this.lastUsed = System.nanoTime();
        }
    }

    /** Packs kept in memory at once. */
    static final int MAX_ENGINES = 2;

    private static Synth shared;

    public static synchronized Synth get(Context ctx) {
        if (shared == null) shared = new Synth(ctx.getApplicationContext());
        return shared;
    }

    private final Context ctx;
    /** Loaded packs, by pack id. Guarded by `engines` itself; never held while a model loads or a sentence is made. */
    private final Map<String, Engine> engines = new HashMap<>();
    /** One lock per pack id, so two threads asking for the same pack load it once. */
    private final Map<String, Object> loadLocks = new ConcurrentHashMap<>();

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
    public Pcm synthesize(String text, String voiceId, float rate) throws IOException {
        VoiceCatalog.Voice v = VoiceCatalog.voice(voiceId);
        if (v == null) throw new IOException("unknown-voice");
        VoiceCatalog.Pack pack = VoiceCatalog.pack(v.pack);
        String clean = text == null ? "" : text.trim();
        // Supertonic has no espeak-ng front end and reads raw characters: say numbers, money and abbreviations as words.
        if ("supertonic".equals(pack.family)) clean = SpeechText.forSupertonic(clean).trim();
        // Each voice family speaks at its own natural pace; scale so 1.0 means about the same words a minute for all.
        float speed = Math.max(0.5f, Math.min(3f, rate * paceOf(pack.family)));
        for (int attempt = 0; attempt < 3; attempt++) {
            Engine e = engine(pack);
            synchronized (e.lock) {
                if (e.released) continue; // let go by another thread between the lookup and here: look it up again
                e.lastUsed = System.nanoTime();
                if (clean.isEmpty()) return new Pcm(new short[0], e.sampleRate);
                GeneratedAudio audio = e.tts.generate(clean, v.sid, speed);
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
        }
        throw new IOException("engine-failed: voice engine was unloaded");
    }

    /**
     * Supertonic at speed 1.0 speaks about 146 words a minute where Kokoro and Piper speak about 205 (measured on the
     * same text), so at the same speed setting it sounded like slow motion. Its speed is scaled to match.
     */
    static final float SUPERTONIC_PACE = 1.4f;

    static float paceOf(String family) {
        return "supertonic".equals(family) ? SUPERTONIC_PACE : 1f;
    }

    /**
     * The fastest each family can be asked to speak before it garbles. Past this, the model's own speed control
     * squeezes its sound lengths and words get swallowed, slurred or turned into breaths (measured with a speech
     * recogniser on the same sentences: Supertonic at 1.5 got 45 to 63% of words wrong when sped up by the model, 9%
     * when made at its normal pace and sped up afterwards). Faster reading is made at this rate and the rest is done by
     * time-stretching the finished audio, which keeps every sound and the pitch.
     */
    static float maxModelRate(String family) {
        if ("supertonic".equals(family)) return 1.0f;
        return 3f; // Piper and Kokoro stay clear at their own faster speeds (Piper: 10% at 2.0, about as good as stretching)
    }

    /** The rate to hand the model for a reading speed of `rate`; the audio is then stretched by rate / this. */
    public static float modelRate(String voiceId, float rate) {
        VoiceCatalog.Voice v = VoiceCatalog.voice(voiceId);
        if (v == null) return rate;
        VoiceCatalog.Pack pack = VoiceCatalog.pack(v.pack);
        return pack == null ? rate : Math.min(rate, maxModelRate(pack.family));
    }

    /**
     * Audio at the reading speed `rate`, for exports: made at the model's comfortable rate, then sped up without
     * changing the pitch (Sonic, the same method Android's own audio speed control uses).
     */
    public Pcm synthesizeAtSpeed(String text, String voiceId, float rate) throws IOException {
        float made = modelRate(voiceId, rate);
        Pcm p = synthesize(text, voiceId, made);
        return new Pcm(stretch(p.samples, p.sampleRate, rate / made), p.sampleRate);
    }

    /** Speeds mono 16-bit audio up (or slows it down) by `factor` at the same pitch. */
    static short[] stretch(short[] in, int sampleRate, float factor) {
        if (in.length == 0 || Math.abs(factor - 1f) < 0.01f) return in;
        Sonic s = new Sonic(sampleRate, 1);
        s.setSpeed(Math.max(0.5f, Math.min(3f, factor)));
        s.setPitch(1f);
        s.setRate(1f);
        s.setQuality(1); // the slower, cleaner pitch search: speech is the whole point
        s.writeShortToStream(in, in.length);
        s.flushStream();
        short[] out = new short[s.samplesAvailable()];
        int n = s.readShortFromStream(out, out.length);
        return n == out.length ? out : java.util.Arrays.copyOf(out, n);
    }

    /** True for a voice fast enough to make whole clauses at once: longer chunks keep its phrasing natural. */
    public static boolean isQuick(String voiceId) {
        VoiceCatalog.Voice v = VoiceCatalog.voice(voiceId);
        return v != null && "supertonic".equals(VoiceCatalog.pack(v.pack).family);
    }

    /** The sample rate of a voice's pack, loading it if needed (the player needs it before the first sentence). */
    public int sampleRate(String voiceId) throws IOException {
        VoiceCatalog.Voice v = VoiceCatalog.voice(voiceId);
        if (v == null) throw new IOException("unknown-voice");
        return engine(VoiceCatalog.pack(v.pack)).sampleRate;
    }

    /**
     * Loads a voice's pack ahead of time (a slow call: seconds for a big model; run it on a background thread).
     * Returns quietly if the voice is unknown, not installed or cannot load; the real call will say why.
     */
    public void warm(String voiceId) {
        try {
            VoiceCatalog.Voice v = VoiceCatalog.voice(voiceId);
            if (v != null) engine(VoiceCatalog.pack(v.pack));
        } catch (IOException | RuntimeException ignored) {
            // the sentence that needs it reports the failure
        }
    }

    /** Lets every pack go (the files are about to be removed, or the service is closing). Waits for sentences in progress. */
    public void release() {
        List<Engine> all;
        synchronized (engines) {
            all = new ArrayList<>(engines.values());
            engines.clear();
        }
        for (Engine e : all) free(e);
    }

    private static void free(Engine e) {
        synchronized (e.lock) {
            if (e.released) return;
            e.released = true;
            e.tts.release();
        }
    }

    /** The loaded engine for a pack, loading it (and letting the least recently used one go) if needed. */
    private Engine engine(VoiceCatalog.Pack p) throws IOException {
        Engine have = lookup(p.id);
        if (have != null) return have;
        Object gate = loadLocks.computeIfAbsent(p.id, k -> new Object());
        synchronized (gate) {
            have = lookup(p.id);
            if (have != null) return have;
            Engine built = build(p); // slow, and holds no lock other than this pack's own
            List<Engine> evict = new ArrayList<>();
            synchronized (engines) {
                engines.put(p.id, built);
                while (engines.size() > MAX_ENGINES) {
                    Engine oldest = null;
                    for (Engine e : engines.values()) {
                        if (e != built && (oldest == null || e.lastUsed < oldest.lastUsed)) oldest = e;
                    }
                    if (oldest == null) break;
                    engines.remove(oldest.packId);
                    evict.add(oldest);
                }
            }
            for (Engine e : evict) free(e); // outside the map lock: it waits for a sentence in progress
            return built;
        }
    }

    private Engine lookup(String packId) {
        synchronized (engines) {
            Engine e = engines.get(packId);
            if (e != null) e.lastUsed = System.nanoTime();
            return e;
        }
    }

    private Engine build(VoiceCatalog.Pack p) throws IOException {
        if (!VoiceCatalog.installed(ctx, p)) throw new IOException("not-installed");
        File dir = VoiceCatalog.packDir(ctx, p);
        String data = new File(dir, "espeak-ng-data").getPath();
        String tokens = new File(dir, "tokens.txt").getPath();
        String model = new File(dir, p.model).getPath();

        OfflineTtsModelConfig mc = new OfflineTtsModelConfig();
        if ("supertonic".equals(p.family)) {
            OfflineTtsSupertonicModelConfig st = new OfflineTtsSupertonicModelConfig();
            st.setDurationPredictor(new File(dir, "duration_predictor.int8.onnx").getPath());
            st.setTextEncoder(new File(dir, "text_encoder.int8.onnx").getPath());
            st.setVectorEstimator(model); // vector_estimator.int8.onnx
            st.setVocoder(new File(dir, "vocoder.int8.onnx").getPath());
            st.setTtsJson(new File(dir, "tts.json").getPath());
            st.setUnicodeIndexer(new File(dir, "unicode_indexer.bin").getPath());
            st.setVoiceStyle(new File(dir, "voice.bin").getPath());
            mc.setSupertonic(st);
        } else if ("kokoro".equals(p.family)) {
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
            return new Engine(p.id, new OfflineTts(null, cfg)); // null: load from files, not from the APK's assets
        } catch (RuntimeException | UnsatisfiedLinkError e) {
            throw new IOException("engine-failed: " + e.getMessage());
        }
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
