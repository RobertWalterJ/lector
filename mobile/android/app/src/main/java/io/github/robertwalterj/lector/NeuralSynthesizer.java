// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import java.io.IOException;

/** The exporter's view of workstream A's neural voices ({@link Synth}). */
final class NeuralSynthesizer implements ExportSynth {
    private final Synth synth;
    private final String voiceId;
    private final float rate;

    NeuralSynthesizer(Context ctx, String voiceId, float rate) throws ExportError {
        if (!Synth.isInstalled(ctx, voiceId)) throw new ExportError("not-installed", "That voice is not downloaded yet.");
        this.synth = Synth.get(ctx);
        this.voiceId = voiceId;
        this.rate = rate > 0 ? rate : 1f;
    }

    @Override
    public Pcm synth(String text) throws Exception {
        try {
            Synth.Pcm p = synth.synthesizeAtSpeed(text, voiceId, rate);
            return new Pcm(p.samples, p.sampleRate);
        } catch (IOException e) {
            String m = e.getMessage() == null ? "" : e.getMessage();
            if (m.startsWith("not-installed")) throw new ExportError("not-installed", "That voice is not downloaded yet.");
            throw new ExportError("tts-failed", "The voice could not speak that.");
        }
    }

    @Override
    public int maxChars() {
        return 1500;
    }

    @Override
    public void close() {
        // The shared engine stays loaded for the reader.
    }
}
