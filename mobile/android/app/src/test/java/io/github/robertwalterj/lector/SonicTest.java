// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Sonic speeds speech up without changing the pitch: the output should be shorter by the factor. */
public class SonicTest {
    private static short[] tone(int sr, double secs) {
        short[] s = new short[(int) (sr * secs)];
        for (int i = 0; i < s.length; i++) s[i] = (short) (8000 * Math.sin(2 * Math.PI * 180 * i / sr));
        return s;
    }

    private static int stretched(short[] in, int sr, float speed) {
        Sonic s = new Sonic(sr, 1);
        s.setSpeed(speed);
        s.setPitch(1f);
        s.setRate(1f);
        s.setQuality(1);
        s.writeShortToStream(in, in.length);
        s.flushStream();
        short[] out = new short[s.samplesAvailable()];
        return s.readShortFromStream(out, out.length);
    }

    @Test
    public void speedsUpByTheFactor() {
        int sr = 22050;
        short[] in = tone(sr, 3);
        for (float f : new float[] {1.25f, 1.5f, 2f}) {
            double ratio = (double) in.length / stretched(in, sr, f);
            assertTrue("speed " + f + " gave " + ratio, Math.abs(ratio - f) < 0.08 * f);
        }
    }
}
