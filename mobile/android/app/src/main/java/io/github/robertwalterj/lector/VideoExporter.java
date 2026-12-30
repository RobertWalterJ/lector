// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.view.Surface;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Draws the quote video: frames go to an H.264 encoder through its input Surface (Canvas.lockCanvas),
 * and the already-encoded AAC track of the .m4a is copied across untouched. The clip gets 0.4 s of
 * picture before the voice starts and 0.4 s after it ends, with a fade in and out over those.
 *
 * Presentation times: a Canvas drawn into the encoder's Surface is stamped with the wall clock, not with
 * the frame's place in the video, so the writer below replaces each time with frameNumber / 30 s.
 */
final class VideoExporter {
    interface Progress {
        void on(int done, int total);
    }

    static final long LEAD_MS = 400;
    static final long TAIL_MS = 400;
    static final long MAX_AUDIO_MS = 95_000;

    private VideoExporter() {}

    static void run(Context ctx, CardSpec spec, File audio, File out, AtomicBoolean cancel, Progress progress) throws Exception {
        long durMs = AudioEnvelope.durationMs(audio);
        if (durMs <= 0) throw new ExportError("bad-audio", "That audio file could not be read.");
        if (durMs > MAX_AUDIO_MS) throw new ExportError("too-long", "Videos are limited to about 90 seconds.");

        float[] env = AudioEnvelope.rmsPerFrame(audio, CardRenderer.FPS, durMs);
        float ref = CardRenderer.reference(env);
        if (cancel.get()) throw ExportError.cancelled();

        CardRenderer r = new CardRenderer(ctx, spec);
        r.assignTimings(durMs);
        Bitmap base = r.renderBase();

        final int fps = CardRenderer.FPS;
        long totalMs = LEAD_MS + durMs + TAIL_MS;
        final int frames = (int) Math.ceil(totalMs * fps / 1000.0);

        MediaFormat vf = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, r.W, r.H);
        vf.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        vf.setInteger(MediaFormat.KEY_BIT_RATE, r.W == r.H ? 5_000_000 : 7_000_000);
        vf.setInteger(MediaFormat.KEY_FRAME_RATE, fps);
        vf.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);

        MediaCodec enc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        MediaMuxer muxer = null;
        Surface surface = null;
        Thread drain = null;
        final AtomicReference<Throwable> failure = new AtomicReference<>();
        boolean ok = false;
        try {
            enc.configure(vf, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            surface = enc.createInputSurface();
            enc.start();
            muxer = new MediaMuxer(out.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            final MediaMuxer mux = muxer;
            final MediaCodec encoder = enc;
            drain = new Thread(() -> {
                try {
                    drainLoop(encoder, mux, audio);
                } catch (Throwable t) {
                    failure.set(t);
                }
            }, "lector-video-mux");
            drain.start();

            for (int f = 0; f < frames; f++) {
                if (cancel.get()) throw ExportError.cancelled();
                if (!drain.isAlive()) break;
                long t = f * 1000L / fps - LEAD_MS;
                long sinceStart = f * 1000L / fps;
                float fade = Math.min(1f, Math.min(sinceStart / (float) LEAD_MS, (totalMs - sinceStart) / (float) TAIL_MS));
                fade = Math.max(0f, fade);
                Canvas c = surface.lockCanvas(null);
                try {
                    r.drawVideoFrame(c, base, t, durMs, env, ref, fade);
                } finally {
                    surface.unlockCanvasAndPost(c);
                }
                if (f % 6 == 0 || f == frames - 1) progress.on(f + 1, frames);
            }
            if (failure.get() == null && drain.isAlive()) enc.signalEndOfInputStream();
            drain.join(60_000);
            if (drain.isAlive()) throw new ExportError("failed", "The video encoder did not finish.");
            Throwable t = failure.get();
            if (t != null) throw new ExportError("failed", "The video encoder stopped: " + t.getMessage());
            ok = true;
        } finally {
            if (!ok) {
                try {
                    enc.stop();
                } catch (RuntimeException ignored) {
                    // Not running.
                }
                if (drain != null) {
                    try {
                        drain.join(5000);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                    }
                }
            }
            try {
                enc.release();
            } catch (RuntimeException ignored) {
                // Already released.
            }
            if (surface != null) surface.release();
            if (muxer != null) {
                try {
                    if (ok) muxer.stop();
                } catch (RuntimeException e) {
                    if (ok) throw new ExportError("failed", "The video file could not be finished.");
                } finally {
                    muxer.release();
                }
            }
            base.recycle();
        }
    }

    /** Pulls encoded frames, starts the muxer when the format is known, copies the audio track in. */
    private static void drainLoop(MediaCodec enc, MediaMuxer mux, File audio) throws IOException {
        MediaCodec.BufferInfo bi = new MediaCodec.BufferInfo();
        int vTrack = -1;
        boolean started = false;
        long n = 0;
        for (;;) {
            int i = enc.dequeueOutputBuffer(bi, 20_000);
            if (i == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                if (started) throw new IllegalStateException("format changed twice");
                vTrack = mux.addTrack(enc.getOutputFormat());
                copyAudioAndStart(mux, audio);
                started = true;
            } else if (i >= 0) {
                ByteBuffer b = enc.getOutputBuffer(i);
                boolean eos = (bi.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                if ((bi.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) bi.size = 0;
                if (bi.size > 0 && started) {
                    b.position(bi.offset);
                    b.limit(bi.offset + bi.size);
                    bi.presentationTimeUs = n * 1_000_000L / CardRenderer.FPS;
                    n++;
                    mux.writeSampleData(vTrack, b, bi);
                }
                enc.releaseOutputBuffer(i, false);
                if (eos) return;
            }
        }
    }

    /** Adds the audio track, starts the muxer, and writes every audio sample, shifted by the lead-in. */
    private static void copyAudioAndStart(MediaMuxer mux, File audio) throws IOException {
        MediaExtractor ex = new MediaExtractor();
        try {
            ex.setDataSource(audio.getPath());
            int t = AudioEnvelope.audioTrack(ex);
            if (t < 0) throw new IOException("no audio track");
            ex.selectTrack(t);
            int aTrack = mux.addTrack(ex.getTrackFormat(t));
            mux.start();
            ByteBuffer buf = ByteBuffer.allocate(1 << 18);
            MediaCodec.BufferInfo ai = new MediaCodec.BufferInfo();
            for (;;) {
                int n = ex.readSampleData(buf, 0);
                if (n < 0) break;
                int flags = (ex.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0 ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
                ai.set(0, n, ex.getSampleTime() + LEAD_MS * 1000, flags);
                mux.writeSampleData(aTrack, buf, ai);
                ex.advance();
            }
        } finally {
            ex.release();
        }
    }
}
