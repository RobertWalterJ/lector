// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;

/**
 * Adds Nero-style chapters (moov/udta/chpl) to an .m4a that MediaMuxer wrote. MediaMuxer cannot write
 * chapters itself. The box is appended at the end of the file and the moov size is raised, which is only
 * safe when moov is the last box (MediaMuxer's usual layout: sample data first, moov last), because then
 * no sample offset moves. In any other layout nothing is touched and false is returned.
 */
final class Mp4Chapters {
    private Mp4Chapters() {}

    private static final int MOOV = 0x6D6F6F76;
    private static final int UDTA = 0x75647461;
    private static final int CHPL = 0x6368706C;

    static boolean inject(File f, long[] startsMs, String[] titles) throws IOException {
        int n = Math.min(Math.min(startsMs.length, titles.length), 255);
        if (n == 0) return false;
        try (RandomAccessFile raf = new RandomAccessFile(f, "rw")) {
            long len = raf.length();
            long pos = 0, moovPos = -1, moovSize = 0;
            while (pos + 8 <= len) {
                raf.seek(pos);
                long size = raf.readInt() & 0xFFFFFFFFL;
                int type = raf.readInt();
                if (size == 1) {
                    size = raf.readLong();
                    if (type == MOOV) return false; // 64-bit moov: leave alone
                } else if (size == 0) {
                    size = len - pos;
                }
                if (size < 8 || pos + size > len) return false;
                if (type == MOOV) {
                    moovPos = pos;
                    moovSize = size;
                }
                pos += size;
            }
            if (moovPos < 0 || moovPos + moovSize != len) return false;
            // An existing udta would need merging; not worth the risk.
            long c = moovPos + 8;
            while (c + 8 <= len) {
                raf.seek(c);
                long size = raf.readInt() & 0xFFFFFFFFL;
                int type = raf.readInt();
                if (type == UDTA) return false;
                if (size < 8) return false;
                c += size;
            }
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            DataOutputStream d = new DataOutputStream(body);
            d.writeInt(0x01000000); // version 1, flags 0
            d.writeInt(0); // reserved
            d.writeByte(n);
            for (int i = 0; i < n; i++) {
                d.writeLong(Math.max(0, startsMs[i]) * 10000L); // 100 ns units
                byte[] t = clip(titles[i] == null ? "" : titles[i].trim());
                d.writeByte(t.length);
                d.write(t);
            }
            byte[] chplBody = body.toByteArray();
            int chplSize = 8 + chplBody.length;
            int udtaSize = 8 + chplSize;
            ByteArrayOutputStream box = new ByteArrayOutputStream();
            DataOutputStream o = new DataOutputStream(box);
            o.writeInt(udtaSize);
            o.writeInt(UDTA);
            o.writeInt(chplSize);
            o.writeInt(CHPL);
            o.write(chplBody);
            raf.seek(len);
            raf.write(box.toByteArray());
            raf.seek(moovPos);
            raf.writeInt((int) (moovSize + udtaSize));
            return true;
        }
    }

    /** UTF-8, at most 255 bytes, never cutting a character in half. */
    private static byte[] clip(String s) {
        byte[] b = s.getBytes(StandardCharsets.UTF_8);
        while (b.length > 255 && !s.isEmpty()) {
            s = s.substring(0, s.offsetByCodePoints(s.length(), -1));
            b = s.getBytes(StandardCharsets.UTF_8);
        }
        return b;
    }
}
