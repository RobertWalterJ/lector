// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public class ChunkerTest {

    private static List<String> chunks(String text, int first, int later) {
        List<String> out = new ArrayList<>();
        for (int[] s : Chunker.spans(text, first, later)) out.add(text.substring(s[0], s[1]));
        return out;
    }

    private static int words(String s) {
        return s.trim().isEmpty() ? 0 : s.trim().split("\\s+").length;
    }

    @Test
    public void blankTextGivesNoChunks() {
        assertTrue(Chunker.spans("", 6, 20).isEmpty());
        assertTrue(Chunker.spans("  \n\t ", 6, 20).isEmpty());
        assertTrue(Chunker.spans(null, 6, 20).isEmpty());
    }

    @Test
    public void shortSentenceIsOneChunk() {
        assertEquals(List.of("Hello there, friend."), chunks("  Hello there, friend. ", 6, 20));
    }

    @Test
    public void firstChunkIsShortAndTheRestAreLonger() {
        StringBuilder sb = new StringBuilder();
        for (int i = 1; i <= 50; i++) sb.append("w").append(i).append(i < 50 ? " " : "");
        List<String> c = chunks(sb.toString(), 6, 20);
        assertEquals(6, words(c.get(0)));
        for (int i = 1; i < c.size(); i++) assertTrue(words(c.get(i)) <= 20);
        assertEquals(50, c.stream().mapToInt(ChunkerTest::words).sum());
    }

    @Test
    public void cutsAfterAClauseMarkWhenOneIsInReach() {
        String t = "When the river finally turned, the crews pulled harder and the wind eased off a little more";
        List<String> c = chunks(t, 6, 20);
        assertEquals("When the river finally turned,", c.get(0));
        assertEquals("the crews pulled harder and the wind eased off a little more", c.get(1));
    }

    @Test
    public void ignoresAClauseMarkThatLeavesTooFewWords() {
        List<String> c = chunks("Well, one two three four five six seven eight", 6, 20);
        assertEquals("Well, one two three four five", c.get(0));
    }

    @Test
    public void neverSplitsInsideAWordAndKeepsEveryCharacterOnce() {
        String t = "A well-known state-of-the-art thing—really—is, however, rarely seen: ever; so rare that nobody counts them at all";
        List<int[]> spans = Chunker.spans(t, 4, 5);
        StringBuilder joined = new StringBuilder();
        int prevEnd = 0;
        for (int[] s : spans) {
            assertTrue(s[0] >= prevEnd);
            assertTrue(s[0] == 0 || Character.isWhitespace(t.charAt(s[0] - 1)));
            assertTrue(s[1] == t.length() || Character.isWhitespace(t.charAt(s[1])));
            joined.append(t, s[0], s[1]).append(' ');
            prevEnd = s[1];
        }
        assertEquals(t.trim().replaceAll("\\s+", " "), joined.toString().trim());
    }
}
