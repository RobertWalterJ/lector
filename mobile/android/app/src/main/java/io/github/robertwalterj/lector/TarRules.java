// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * What a voice pack archive may contain. Plain Java with no Android classes, so it is unit tested on a
 * desktop (TarRulesTest). A pack is hash-checked before it is unpacked; these rules are the second line.
 */
final class TarRules {
    private TarRules() {}

    /** Entries in one voice pack. The largest real one has under 100. */
    static final int MAX_ENTRIES = 2000;

    /** Unpacked bytes allowed for an archive of the given size: four times it, plus 64 MB. */
    static long maxUnpackedBytes(long archiveBytes) {
        return archiveBytes * 4 + 64L * 1024 * 1024;
    }

    /**
     * The path of an entry inside the pack folder, with the archive's one top-level folder taken off.
     * Returns null for the top folder itself (nothing to make). Throws IOException("bad-archive") for a
     * name that is absolute, goes up with "..", uses a backslash or a drive letter, or holds a control character.
     */
    static String relativeName(String entryName) throws IOException {
        if (entryName == null || entryName.isEmpty() || entryName.length() > 512) throw new IOException("bad-archive");
        for (int i = 0; i < entryName.length(); i++) {
            char c = entryName.charAt(i);
            if (c < 0x20 || c == 0x7f || c == '\\') throw new IOException("bad-archive");
        }
        if (entryName.startsWith("/") || entryName.matches("^[A-Za-z]:.*")) throw new IOException("bad-archive");
        List<String> parts = new ArrayList<>();
        for (String p : entryName.split("/")) {
            if (p.isEmpty() || p.equals(".")) continue;
            if (p.equals("..")) throw new IOException("bad-archive");
            parts.add(p);
        }
        if (parts.size() < 2) return null; // the top folder itself
        return String.join("/", parts.subList(1, parts.size()));
    }
}
