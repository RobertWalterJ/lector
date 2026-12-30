// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.util.concurrent.ExecutionException;
import org.junit.Test;

public class ReaderGuardsTest {

    @Test
    public void aChunkIsGivenMoreTimeWhileTheModelLoads() {
        assertFalse(ReaderGuards.chunkExpired(30_000, true));
        assertFalse(ReaderGuards.chunkExpired(119_000, true));
        assertTrue(ReaderGuards.chunkExpired(121_000, true));
        assertFalse(ReaderGuards.chunkExpired(59_000, false));
        assertTrue(ReaderGuards.chunkExpired(61_000, false));
    }

    @Test
    public void noAudioIsFoundThroughTheWrappingException() {
        Throwable t = new ExecutionException(new IOException("no-audio"));
        assertTrue(ReaderGuards.isNoAudio(t));
        assertFalse(ReaderGuards.isNoAudio(new ExecutionException(new IOException("engine-failed: gone"))));
        assertFalse(ReaderGuards.isNoAudio(null));
        assertFalse(ReaderGuards.isNoAudio(new RuntimeException()));
    }

    @Test
    public void aBrokenAudioOutputIsToldApartFromABrokenVoice() {
        assertTrue(ReaderGuards.isAudioFailure(new IllegalStateException("audio-write-6")));
        assertFalse(ReaderGuards.isAudioFailure(new IOException("no-audio")));
        assertFalse(ReaderGuards.isAudioFailure(null));
    }

    @Test
    public void aCauseLoopCannotHangTheCheck() {
        Exception a = new Exception("a");
        Exception b = new Exception("b", a);
        a.initCause(b);
        assertFalse(ReaderGuards.isNoAudio(a));
    }

    @Test
    public void theSystemEngineGetsTimeInProportionToTheText() {
        long shortOne = ReaderGuards.systemSilenceLimitMs(100, 1f);
        long longOne = ReaderGuards.systemSilenceLimitMs(3500, 1f);
        long slow = ReaderGuards.systemSilenceLimitMs(3500, 0.5f);
        assertTrue(shortOne > ReaderGuards.SYSTEM_GRACE_MS);
        assertTrue(shortOne < 60_000);
        assertTrue(longOne > shortOne);
        assertTrue(slow > longOne);
        assertTrue(ReaderGuards.systemSilenceLimitMs(-5, 0f) >= ReaderGuards.SYSTEM_GRACE_MS);
    }
}
