// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** Mono 44.1 kHz AAC-LC at 96 kbps into an .m4a. Feed it 16-bit samples; call finish() once. */
final class AacWriter {
    static final int RATE = 44100;
    private static final int BITRATE = 96000;

    private final MediaCodec codec;
    private final MediaMuxer muxer;
    private final MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
    private int track = -1;
    private boolean muxerStarted;
    private boolean closed;
    private long samplesIn;

    AacWriter(File out) throws IOException {
        MediaFormat f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, RATE, 1);
        f.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
        f.setInteger(MediaFormat.KEY_BIT_RATE, BITRATE);
        f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 32768);
        codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
        MediaMuxer m = null;
        try {
            codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();
            m = new MediaMuxer(out.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        } catch (IOException | RuntimeException e) {
            codec.release();
            if (m != null) m.release();
            throw e;
        }
        muxer = m;
    }

    /** Position in milliseconds of the next sample to be written. */
    long positionMs() {
        return samplesIn * 1000L / RATE;
    }

    void write(short[] pcm) {
        write(pcm, 0, pcm.length);
    }

    void write(short[] pcm, int off, int len) {
        while (len > 0) {
            int i = codec.dequeueInputBuffer(5000);
            if (i < 0) {
                drain(false);
                continue;
            }
            ByteBuffer in = codec.getInputBuffer(i);
            in.clear();
            in.order(ByteOrder.LITTLE_ENDIAN);
            int n = Math.min(len, in.capacity() / 2);
            in.asShortBuffer().put(pcm, off, n);
            codec.queueInputBuffer(i, 0, n * 2, samplesIn * 1_000_000L / RATE, 0);
            samplesIn += n;
            off += n;
            len -= n;
            drain(false);
        }
    }

    void writeSilence(int ms) {
        int n = (int) ((long) ms * RATE / 1000);
        write(new short[n], 0, n);
    }

    private void drain(boolean untilEos) {
        for (;;) {
            int o = codec.dequeueOutputBuffer(info, untilEos ? 10000 : 0);
            if (o == MediaCodec.INFO_TRY_AGAIN_LATER) {
                if (untilEos) continue;
                return;
            } else if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                track = muxer.addTrack(codec.getOutputFormat());
                muxer.start();
                muxerStarted = true;
            } else if (o >= 0) {
                ByteBuffer b = codec.getOutputBuffer(o);
                if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) info.size = 0;
                if (info.size > 0 && muxerStarted) {
                    b.position(info.offset);
                    b.limit(info.offset + info.size);
                    muxer.writeSampleData(track, b, info);
                }
                codec.releaseOutputBuffer(o, false);
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) return;
            }
        }
    }

    /** Flushes the encoder and finalises the file. */
    void finish() {
        for (;;) {
            int i = codec.dequeueInputBuffer(5000);
            if (i >= 0) {
                codec.queueInputBuffer(i, 0, 0, samplesIn * 1_000_000L / RATE, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                break;
            }
            drain(false);
        }
        drain(true);
        release(true);
    }

    /** Gives everything back without finishing (cancel or failure). */
    void abort() {
        release(false);
    }

    private void release(boolean stopMuxer) {
        if (closed) return;
        closed = true;
        try {
            codec.stop();
        } catch (RuntimeException ignored) {
            // Not started or already stopped.
        }
        codec.release();
        try {
            if (muxerStarted && stopMuxer) muxer.stop();
        } catch (RuntimeException ignored) {
            // Nothing was written.
        }
        muxer.release();
    }

    /** Linear resample of mono samples. Fine for the 22 to 24 kHz voices going up to 44.1 kHz. */
    static short[] resample(short[] in, int from, int to) {
        if (from == to || in.length == 0) return in;
        int n = (int) ((long) in.length * to / from);
        short[] out = new short[n];
        double step = (double) from / to;
        for (int i = 0; i < n; i++) {
            double pos = i * step;
            int p = (int) pos;
            double fr = pos - p;
            int a = in[Math.min(p, in.length - 1)];
            int b = in[Math.min(p + 1, in.length - 1)];
            out[i] = (short) Math.round(a + (b - a) * fr);
        }
        return out;
    }
}
