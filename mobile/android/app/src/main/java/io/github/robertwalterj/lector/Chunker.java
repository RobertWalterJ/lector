// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Cuts a sentence into short chunks for neural synthesis, so the first sound comes quickly and a slow voice
 * never makes the listener wait for a whole long sentence. Pure Java: no Android classes, so it is unit tested.
 *
 * A chunk is a run of whole words. It never splits inside a word. When a sentence has to be cut, the cut goes
 * after the last clause mark (a comma, semicolon, colon or dash) that leaves a chunk of a few words or more;
 * with none, it goes at the word limit.
 */
final class Chunker {
    /** Words in the first chunk of a run: small, so the first sound is quick after play or a voice switch. */
    static final int FIRST_WORDS = 6;
    /** Words in every later chunk. */
    static final int LATER_WORDS = 20;
    /** First and later chunk sizes for a quick voice (Supertonic), which phrases short pieces slowly. */
    static final int QUICK_FIRST_WORDS = 12;
    static final int QUICK_LATER_WORDS = 32;
    /** A cut at a clause mark must leave at least this many words before it. */
    static final int MIN_CLAUSE_WORDS = 3;

    private static final Pattern WORD = Pattern.compile("\\S+");

    private Chunker() {}

    /**
     * The chunks of `text` as {start, end} character offsets into it (end exclusive), in order. The first chunk
     * holds at most `firstMax` words and the rest at most `laterMax`. Whitespace-only text gives no chunks.
     */
    static List<int[]> spans(String text, int firstMax, int laterMax) {
        List<int[]> words = new ArrayList<>();
        if (text != null) {
            Matcher m = WORD.matcher(text);
            while (m.find()) words.add(new int[] {m.start(), m.end()});
        }
        List<int[]> out = new ArrayList<>();
        int n = words.size();
        int i = 0;
        boolean first = true;
        while (i < n) {
            int limit = Math.max(1, first ? firstMax : laterMax);
            int end;
            if (n - i <= limit) {
                end = n;
            } else {
                end = i + limit; // the word limit, unless a clause mark gives a nicer cut
                for (int j = i + limit; j >= i + MIN_CLAUSE_WORDS; j--) {
                    if (endsClause(text, words.get(j - 1))) {
                        end = j;
                        break;
                    }
                }
            }
            out.add(new int[] {words.get(i)[0], words.get(end - 1)[1]});
            i = end;
            first = false;
        }
        return out;
    }

    /** True when the word ends with , ; : or a dash (hyphen, en dash, em dash). */
    private static boolean endsClause(String text, int[] word) {
        char c = text.charAt(word[1] - 1);
        return c == ',' || c == ';' || c == ':' || c == '-' || c == '–' || c == '—';
    }
}
