// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

/**
 * The judgement calls the reader makes when something goes quiet or fails, kept free of Android classes so they
 * are unit tested (ReaderGuardsTest). ReaderService supplies the clock and the state; these say what it means.
 */
final class ReaderGuards {
    /** A neural chunk that has not come back after this long on the first chunk of a run (the model may be loading) is given up. */
    static final long FIRST_CHUNK_LIMIT_MS = 120_000;
    /** The same for every later chunk: a chunk is a few seconds of speech, so this is a voice that has hung. */
    static final long CHUNK_LIMIT_MS = 60_000;
    /** The phone's own engine sends no callback for this long beyond the time its text should take: it has died. */
    static final long SYSTEM_GRACE_MS = 20_000;
    /** About how many characters a phone voice speaks in a second at normal speed (a slow, careful pace). */
    static final double CHARS_PER_SECOND = 12.0;

    private ReaderGuards() {}

    /** True when the wait for a chunk has gone on too long. `first` is true until the run has made any sound. */
    static boolean chunkExpired(long waitedMs, boolean first) {
        return waitedMs > (first ? FIRST_CHUNK_LIMIT_MS : CHUNK_LIMIT_MS);
    }

    /**
     * True when the engine said it had no sound for this text (a line of symbols, say). That chunk is skipped as
     * silence rather than ending the whole reading.
     */
    static boolean isNoAudio(Throwable t) {
        for (int depth = 0; t != null && depth < 8; depth++, t = t.getCause()) {
            String m = t.getMessage();
            if (m != null && m.contains("no-audio")) return true;
        }
        return false;
    }

    /** True when a failure message from the speaker means the audio output itself broke (the audio server restarted, say). */
    static boolean isAudioFailure(Throwable t) {
        for (int depth = 0; t != null && depth < 8; depth++, t = t.getCause()) {
            String m = t.getMessage();
            if (m != null && m.startsWith("audio-write")) return true;
        }
        return false;
    }

    /**
     * How long the phone engine may stay silent (no start, word or done callback) while it should be speaking
     * `chars` characters at `rate`, before it is treated as dead.
     */
    static long systemSilenceLimitMs(int chars, float rate) {
        double r = Math.max(0.5, rate);
        long speaking = (long) (Math.max(0, chars) / (CHARS_PER_SECOND * r) * 1000.0);
        return speaking * 2 + SYSTEM_GRACE_MS;
    }
}
