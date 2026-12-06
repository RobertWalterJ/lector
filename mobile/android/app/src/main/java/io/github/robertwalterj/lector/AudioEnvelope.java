// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.ShortBuffer;

/** Decodes an audio file and measures its loudness (RMS) per video frame, for the waveform. */
final class AudioEnvelope {
    private AudioEnvelope() {}

    /** Duration in milliseconds of the first audio track, or -1. */
    static long durationMs(File f) {
        MediaExtractor ex = new MediaExtractor();
        try {
            ex.setDataSource(f.getPath());
            int t = audioTrack(ex);
            if (t < 0) return -1;
            MediaFormat fmt = ex.getTrackFormat(t);
            return fmt.containsKey(MediaFormat.KEY_DURATION) ? fmt.getLong(MediaFormat.KEY_DURATION) / 1000 : -1;
        } catch (IOException | RuntimeException e) {
            return -1;
        } finally {
            ex.release();
        }
    }

    static int audioTrack(MediaExtractor ex) {
        for (int i = 0; i < ex.getTrackCount(); i++) {
            String m = ex.getTrackFormat(i).getString(MediaFormat.KEY_MIME);
            if (m != null && m.startsWith("audio/")) return i;
        }
        return -1;
    }

    /** RMS (0..1) for each 1/fps second slot of the first audio track. */
    static float[] rmsPerFrame(File f, int fps, long durationMs) throws IOException {
        int slots = (int) (durationMs * fps / 1000) + 2;
        double[] sum = new double[slots];
        int[] cnt = new int[slots];
        MediaExtractor ex = new MediaExtractor();
        MediaCodec dec = null;
        try {
            ex.setDataSource(f.getPath());
            int t = audioTrack(ex);
            if (t < 0) throw new IOException("no audio track");
            ex.selectTrack(t);
            MediaFormat fmt = ex.getTrackFormat(t);
            int channels = Math.max(1, fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT));
            int rate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
            dec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME));
            dec.configure(fmt, null, null, 0);
            dec.start();
            MediaCodec.BufferInfo bi = new MediaCodec.BufferInfo();
            boolean inDone = false, outDone = false;
            long frames = 0;
            while (!outDone) {
                if (!inDone) {
                    int i = dec.dequeueInputBuffer(10000);
                    if (i >= 0) {
                        ByteBuffer b = dec.getInputBuffer(i);
                        int n = ex.readSampleData(b, 0);
                        if (n < 0) {
                            dec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            inDone = true;
                        } else {
                            dec.queueInputBuffer(i, 0, n, ex.getSampleTime(), 0);
                            ex.advance();
                        }
                    }
                }
                int o = dec.dequeueOutputBuffer(bi, 10000);
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = dec.getOutputFormat();
                    if (of.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channels = Math.max(1, of.getInteger(MediaFormat.KEY_CHANNEL_COUNT));
                    if (of.containsKey(MediaFormat.KEY_SAMPLE_RATE)) rate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                } else if (o >= 0) {
                    if (bi.size > 0) {
                        ByteBuffer ob = dec.getOutputBuffer(o);
                        ob.position(bi.offset);
                        ob.limit(bi.offset + bi.size);
                        ShortBuffer sb = ob.slice().order(ByteOrder.LITTLE_ENDIAN).asShortBuffer();
                        int total = sb.remaining() / channels;
                        for (int k = 0; k < total; k++) {
                            double acc = 0;
                            for (int c = 0; c < channels; c++) acc += sb.get(k * channels + c);
                            double v = acc / channels / 32768.0;
                            int slot = (int) (frames * fps / rate);
                            if (slot >= slots) slot = slots - 1;
                            sum[slot] += v * v;
                            cnt[slot]++;
                            frames++;
                        }
                    }
                    dec.releaseOutputBuffer(o, false);
                    if ((bi.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outDone = true;
                }
            }
        } finally {
            if (dec != null) {
                try {
                    dec.stop();
                } catch (RuntimeException ignored) {
                    // Already stopped.
                }
                dec.release();
            }
            ex.release();
        }
        float[] out = new float[slots];
        for (int i = 0; i < slots; i++) out[i] = cnt[i] == 0 ? 0f : (float) Math.sqrt(sum[i] / cnt[i]);
        return out;
    }
}
