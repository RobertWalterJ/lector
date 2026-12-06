// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

/**
 * The seam between the exporter and whatever speaks. The exporter asks for one sentence at a time and
 * gets mono 16-bit samples back at the voice's own rate; it resamples. {@link SystemSynthesizer} is the
 * Android TextToSpeech back end. A neural voice back end (workstream A) only has to implement this.
 */
interface ExportSynth extends AutoCloseable {
    /** Mono 16-bit samples. */
    final class Pcm {
        final short[] samples;
        final int sampleRate;

        Pcm(short[] samples, int sampleRate) {
            this.samples = samples;
            this.sampleRate = sampleRate;
        }
    }

    /** Speaks one sentence (at most a few thousand characters) and returns its audio. Blocks. */
    Pcm synth(String text) throws Exception;

    /** The longest text one call to {@link #synth} takes; longer sentences are split by the caller. */
    int maxChars();

    @Override
    void close();
}
