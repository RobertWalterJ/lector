// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Android's system TextToSpeech, one sentence at a time through synthesizeToFile (a WAV file). */
final class SystemSynthesizer implements ExportSynth {
    private final TextToSpeech tts;
    private final File tmpDir;
    private volatile CountDownLatch done;
    private volatile boolean failed;
    private volatile String expectedId;
    private int counter;

    SystemSynthesizer(Context ctx, File tmpDir, String voiceId, float rate, String lang) throws ExportError {
        this.tmpDir = tmpDir;
        tmpDir.mkdirs();
        final CountDownLatch ready = new CountDownLatch(1);
        final int[] status = { TextToSpeech.ERROR };
        tts = new TextToSpeech(ctx.getApplicationContext(), s -> {
            status[0] = s;
            ready.countDown();
        });
        try {
            if (!ready.await(15, TimeUnit.SECONDS) || status[0] != TextToSpeech.SUCCESS) {
                tts.shutdown();
                throw new ExportError("no-voice", "The phone's voice engine did not start.");
            }
        } catch (InterruptedException e) {
            tts.shutdown();
            throw ExportError.cancelled();
        }
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String id) {}

            @Override
            public void onDone(String id) {
                finish(id, false);
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onError(String id) {
                finish(id, true);
            }

            @Override
            public void onError(String id, int code) {
                finish(id, true);
            }
        });
        selectVoice(voiceId, lang);
        tts.setSpeechRate(rate > 0.1f ? Math.min(rate, 4f) : 1f);
    }

    private void finish(String id, boolean bad) {
        CountDownLatch l = done;
        if (l != null && id != null && id.equals(expectedId)) {
            failed = bad;
            l.countDown();
        }
    }

    private void selectVoice(String voiceId, String lang) {
        String id = voiceId == null ? "" : voiceId.trim();
        if (id.startsWith("system:")) id = id.substring(7);
        try {
            if (!id.isEmpty()) {
                Set<Voice> voices = tts.getVoices();
                if (voices != null) {
                    for (Voice v : voices) {
                        if (id.equals(v.getName())) {
                            tts.setVoice(v);
                            return;
                        }
                    }
                }
            }
            Locale loc = lang != null && !lang.isEmpty() ? Locale.forLanguageTag(lang) : Locale.getDefault();
            int r = tts.setLanguage(loc);
            if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) tts.setLanguage(Locale.getDefault());
        } catch (RuntimeException ignored) {
            // Keep the engine's default voice.
        }
    }

    @Override
    public int maxChars() {
        int m = TextToSpeech.getMaxSpeechInputLength();
        return Math.max(200, Math.min(m, 3500) - 100);
    }

    @Override
    public Pcm synth(String text) throws Exception {
        if (text == null || text.trim().isEmpty()) return new Pcm(new short[11025], 22050);
        File wav = new File(tmpDir, "s" + (counter++) + ".wav");
        try {
            String id = "lector-export-" + counter;
            done = new CountDownLatch(1);
            failed = false;
            expectedId = id;
            int r = tts.synthesizeToFile(text, null, wav, id);
            if (r != TextToSpeech.SUCCESS) throw new ExportError("tts-failed", "The voice could not speak that.");
            if (!done.await(90, TimeUnit.SECONDS)) throw new ExportError("tts-timeout", "The voice took too long.");
            if (failed || !wav.exists() || wav.length() < 45) throw new ExportError("tts-failed", "The voice could not speak that.");
            return parseWav(readAll(wav));
        } finally {
            //noinspection ResultOfMethodCallIgnored
            wav.delete();
        }
    }

    @Override
    public void close() {
        try {
            tts.stop();
            tts.shutdown();
        } catch (RuntimeException ignored) {
            // Already gone.
        }
    }

    private static byte[] readAll(File f) throws IOException {
        try (FileInputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.min(f.length() + 16, 1 << 26));
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private static int le16(byte[] b, int p) {
        return (b[p] & 0xFF) | ((b[p + 1] & 0xFF) << 8);
    }

    private static int le32(byte[] b, int p) {
        return le16(b, p) | (le16(b, p + 2) << 16);
    }

    private static String tag(byte[] b, int p) {
        return new String(b, p, 4, java.nio.charset.StandardCharsets.US_ASCII);
    }

    /** Reads 16-bit PCM WAV (any channel count, mixed down to mono). Tolerates a data size left at 0 or -1. */
    static Pcm parseWav(byte[] b) throws IOException {
        if (b.length < 44 || !"RIFF".equals(tag(b, 0)) || !"WAVE".equals(tag(b, 8))) throw new IOException("not a WAV file");
        int pos = 12, channels = 1, rate = 22050, bits = 16, dataStart = -1, dataLen = 0;
        while (pos + 8 <= b.length) {
            String id = tag(b, pos);
            long size = le32(b, pos + 4) & 0xFFFFFFFFL;
            int body = pos + 8;
            if (id.equals("fmt ") && body + 16 <= b.length) {
                channels = Math.max(1, le16(b, body + 2));
                rate = le32(b, body + 4);
                bits = le16(b, body + 14);
            } else if (id.equals("data")) {
                long avail = b.length - body;
                dataStart = body;
                dataLen = (int) ((size == 0 || size > avail) ? avail : size);
                break;
            }
            long next = body + size + (size & 1);
            if (next > b.length) break;
            pos = (int) next;
        }
        if (dataStart < 0 || bits != 16 || rate < 4000) throw new IOException("unsupported WAV (need 16-bit PCM)");
        int frames = dataLen / (2 * channels);
        short[] mono = new short[frames];
        int p = dataStart;
        for (int i = 0; i < frames; i++) {
            int sum = 0;
            for (int c = 0; c < channels; c++) {
                sum += (short) le16(b, p);
                p += 2;
            }
            mono[i] = (short) (sum / channels);
        }
        return new Pcm(mono, rate);
    }
}
