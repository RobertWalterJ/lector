// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.IOException;
import org.junit.Test;

public class TarRulesTest {

    private static void refuses(String name) {
        try {
            TarRules.relativeName(name);
            fail("should refuse: " + name);
        } catch (IOException e) {
            assertEquals("bad-archive", e.getMessage());
        }
    }

    @Test
    public void dropsTheTopFolder() throws IOException {
        assertEquals("model.onnx", TarRules.relativeName("vits-piper-en_US-joe-medium/model.onnx"));
        assertEquals("espeak-ng-data/lang/en", TarRules.relativeName("pack/espeak-ng-data/lang/en"));
        assertEquals("a/b", TarRules.relativeName("./pack/./a//b"));
        assertNull(TarRules.relativeName("pack/"));
        assertNull(TarRules.relativeName("pack"));
    }

    @Test
    public void refusesTraversalAndAbsolutePaths() {
        refuses("pack/../../etc/passwd");
        refuses("../x");
        refuses("pack/a/../../../x");
        refuses("/etc/passwd");
        refuses("/pack/x");
        refuses("C:/Windows/x");
        refuses("pack\\..\\x");
        refuses("pack/x\0y");
        refuses("pack/x\ny");
        refuses("");
        StringBuilder long1 = new StringBuilder("pack/");
        for (int i = 0; i < 600; i++) long1.append('a');
        refuses(long1.toString());
    }

    @Test
    public void unpackedSizeIsBoundedByTheArchiveSize() {
        long limit = TarRules.maxUnpackedBytes(100_000_000L);
        assertTrue(limit >= 100_000_000L * 4);
        assertTrue(limit < 100_000_000L * 5);
    }
}
