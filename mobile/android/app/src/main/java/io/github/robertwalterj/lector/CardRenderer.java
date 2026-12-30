// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Draws the quote card and every frame of the quote video, so the two share one layout.
 *
 * Layout (all sizes scale with u = min(width, height) / 1080):
 *  - the quote, left-aligned, as large as fits, with a big opening quotation mark hanging in the left margin;
 *  - a hairline rule across the content width, with a short accent stroke at its left end; in the video the
 *    waveform grows out of this line;
 *  - below the rule, the title (bold) and the author, page or source (regular) in small caps;
 *  - "Read with Lector" at the bottom right, with a small lamp dot.
 * Text is fitted by shrinking the size until the block fits, then by dropping whole words (never mid-word).
 */
final class CardRenderer {
    static final int MAX_WORDS = 60;
    static final int FPS = 30;

    static final class Palette {
        int bg, text, accent, band;
        boolean dark;
    }

    static Palette palette(String t) {
        Palette p = new Palette();
        switch (t) {
            case "ink":
                p.bg = 0xFF1D2433; p.text = 0xFFFFFFFF; p.accent = 0xFFFFE2A1; p.band = 0xFFFFE2A1; p.dark = true;
                break;
            case "night":
                p.bg = 0xFF0B0F17; p.text = 0xFFDCE1EA; p.accent = 0xFFF2C14E; p.band = 0xFFF2C14E; p.dark = true;
                break;
            case "paper":
                p.bg = 0xFFF6EFE0; p.text = 0xFF2A2118; p.accent = 0xFFB0651C; p.band = 0xFFFFE2A1; p.dark = false;
                break;
            default:
                p.bg = 0xFFFFFFFF; p.text = 0xFF1D2433; p.accent = 0xFFC98A00; p.band = 0xFFFFE2A1; p.dark = false;
        }
        return p;
    }

    private final CardSpec spec;
    final Palette pal;
    final int W, H;
    private final float u;
    private final Typeface reg, bold;

    // geometry
    private float contentL, contentR, footBase, ruleY, quoteTop, quoteBottom;
    private boolean hasFooterText;

    // fitted quote
    private String[] disp;
    private StaticLayout layout;
    private TextPaint qp;
    private float qSize, textLeft, textTop;
    private float[] wx, wBase, wWid;
    private int[] wLine;
    private long[] wS, wE;
    private int[] sentFirst; // index of the first word of each sentence
    private float lineAscent, lineDescent;

    CardRenderer(Context ctx, CardSpec s) {
        spec = s;
        pal = palette(s.template);
        W = s.width;
        H = s.height;
        u = Math.min(W, H) / 1080f;
        Typeface r, b;
        try {
            r = Typeface.createFromAsset(ctx.getAssets(), "fonts/AtkinsonHyperlegibleNext-Regular.ttf");
            b = Typeface.createFromAsset(ctx.getAssets(), "fonts/AtkinsonHyperlegibleNext-Bold.ttf");
        } catch (RuntimeException e) {
            r = Typeface.SANS_SERIF;
            b = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD);
        }
        reg = r;
        bold = b;
        geometry();
        fit();
    }

    // ---------------------------------------------------------------- geometry

    private void geometry() {
        float mx, mt, mb, maxTextW;
        switch (spec.aspect) {
            case "story": mx = 110 * u; mt = 280 * u; mb = 300 * u; maxTextW = W - 2 * mx; break;
            case "wide": mx = 250 * u; mt = 100 * u; mb = 100 * u; maxTextW = W - 2 * mx; break;
            default: mx = 120 * u; mt = 120 * u; mb = 100 * u; maxTextW = W - 2 * mx;
        }
        contentL = mx;
        contentR = W - mx;
        textW = maxTextW;
        footBase = H - mb;
        hasFooterText = !spec.title.isEmpty() || !spec.author.isEmpty() || !spec.source.isEmpty() || !spec.page.isEmpty();
        boolean twoLines = !secondLine().isEmpty() && !spec.title.isEmpty();
        ruleY = footBase - (hasFooterText ? (twoLines ? 118 : 78) * u : 70 * u);
        quoteTop = mt;
        quoteBottom = ruleY - 78 * u; // room for the waveform (about 26u each side of the rule) and some air
    }

    private float textW;

    private String secondLine() {
        String a = !spec.author.isEmpty() ? spec.author : spec.source;
        String pg = spec.page.isEmpty() ? "" : "p. " + spec.page;
        if (!a.isEmpty() && !pg.isEmpty()) return a + "  ·  " + pg;
        return a.isEmpty() ? pg : a;
    }

    // ---------------------------------------------------------------- text fitting

    /** Quote text with typographic cleanup: no surrounding quote marks, curly apostrophes, single spaces. */
    static String cleanQuote(String q) {
        String s = q.replace('\n', ' ').replace('\r', ' ').replaceAll("\\s+", " ").trim();
        s = s.replaceAll("(?<=\\p{L})'(?=\\p{L})", "’");
        if (!s.isEmpty() && "\"“‘«".indexOf(s.charAt(0)) >= 0) {
            s = s.substring(1).trim();
            if (!s.isEmpty() && "\"”’»".indexOf(s.charAt(s.length() - 1)) >= 0) s = s.substring(0, s.length() - 1).trim();
        }
        return s;
    }

    private static String stripTrailingPunct(String w) {
        return w.replaceAll("[\\s,;:.\\-–—!?…]+$", "");
    }

    private void fit() {
        String[] all = cleanQuote(spec.quote).split(" ");
        int n = Math.min(all.length, MAX_WORDS);
        float availH = quoteBottom - quoteTop;
        float maxSize, minSize = 30 * u;
        switch (spec.aspect) {
            case "story": maxSize = 80 * u; break;
            case "wide": maxSize = 68 * u; break;
            default: maxSize = 76 * u;
        }
        qp = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        qp.setTypeface(reg);
        for (;;) {
            disp = display(all, n, n < all.length);
            String text = join(disp);
            for (float size = maxSize; ; size -= 2 * u) {
                if (size < minSize) size = minSize;
                layoutFor(text, size);
                if (layout.getHeight() <= availH || size <= minSize) break;
            }
            if (layout.getHeight() <= availH || n <= 6) break;
            n = Math.max(6, (int) (n * 0.85));
        }
        float top = quoteTop + (availH - layout.getHeight()) * 0.42f;
        textTop = Math.max(quoteTop * 0.6f, top);
        textLeft = contentL;
        mapWords();
    }

    private static String[] display(String[] all, int n, boolean truncated) {
        String[] d = new String[n];
        System.arraycopy(all, 0, d, 0, n);
        if (truncated) d[n - 1] = stripTrailingPunct(d[n - 1]) + "…";
        d[n - 1] = d[n - 1] + "”";
        return d;
    }

    private static String join(String[] w) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < w.length; i++) {
            if (i > 0) sb.append(' ');
            sb.append(w[i]);
        }
        return sb.toString();
    }

    private void layoutFor(String text, float size) {
        qSize = size;
        qp.setTextSize(size);
        layout = StaticLayout.Builder.obtain(text, 0, text.length(), qp, Math.round(textW))
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setLineSpacing(0, 1.3f)
            .setIncludePad(false)
            .setBreakStrategy(android.text.Layout.BREAK_STRATEGY_HIGH_QUALITY)
            .setHyphenationFrequency(android.text.Layout.HYPHENATION_FREQUENCY_NONE)
            .build();
    }

    private void mapWords() {
        int n = disp.length;
        wx = new float[n];
        wBase = new float[n];
        wWid = new float[n];
        wLine = new int[n];
        lineAscent = qp.ascent();
        lineDescent = qp.descent();
        int pos = 0;
        List<Integer> sf = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            int line = layout.getLineForOffset(pos);
            wLine[i] = line;
            wx[i] = layout.getPrimaryHorizontal(pos);
            wBase[i] = layout.getLineBaseline(line);
            wWid[i] = qp.measureText(disp[i]);
            pos += disp[i].length() + 1;
        }
        sf.add(0);
        for (int i = 0; i < n - 1; i++) if (disp[i].matches(".*[.!?…][\"'”’)]*$")) sf.add(i + 1);
        sentFirst = new int[sf.size()];
        for (int i = 0; i < sentFirst.length; i++) sentFirst[i] = sf.get(i);
        wS = new long[n];
        wE = new long[n];
        for (int i = 0; i < n; i++) wE[i] = -1;
    }

    /**
     * Sets the word timings for a clip of the given length. Uses the spec's words when they line up with
     * the displayed words; otherwise spreads the clip over the words in proportion to their length.
     */
    void assignTimings(long durationMs) {
        int n = disp.length;
        boolean have = spec.wordText.length >= n;
        if (have) {
            for (int i = 0; i < n; i++) {
                wS[i] = spec.wordStart[i];
                wE[i] = Math.max(spec.wordEnd[i], spec.wordStart[i] + 1);
            }
            return;
        }
        double total = 0;
        for (String w : disp) total += w.length() + 1;
        double at = 0;
        for (int i = 0; i < n; i++) {
            double span = (disp[i].length() + 1) / total * durationMs;
            wS[i] = Math.round(at);
            wE[i] = Math.round(at + span);
            at += span;
        }
    }

    // ---------------------------------------------------------------- drawing

    private Paint fill(int color) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(color);
        return p;
    }

    private static int alpha(int color, float a) {
        return (Math.round(Math.max(0f, Math.min(1f, a)) * 255) << 24) | (color & 0x00FFFFFF);
    }

    /** Background, hanging mark, rule, footer and wordmark: everything except the quote's words. */
    Bitmap renderBase() {
        Bitmap bmp = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);
        c.drawColor(pal.bg);
        if (pal.dark) {
            Paint g = new Paint(Paint.ANTI_ALIAS_FLAG);
            g.setShader(new RadialGradient(W * 0.2f, H * 0.12f, Math.max(W, H) * 0.8f,
                alpha(pal.accent, 0.09f), alpha(pal.accent, 0f), Shader.TileMode.CLAMP));
            c.drawRect(0, 0, W, H, g);
        } else {
            Paint g = new Paint(Paint.ANTI_ALIAS_FLAG);
            g.setShader(new LinearGradient(0, 0, 0, H, alpha(0xFFFFFFFF, 0.0f), alpha(0xFF000000, 0.035f), Shader.TileMode.CLAMP));
            c.drawRect(0, 0, W, H, g);
        }
        drawOpeningMark(c);
        drawRuleAndFooter(c);
        return bmp;
    }

    private void drawOpeningMark(Canvas c) {
        TextPaint mp = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        mp.setTypeface(bold);
        float big = qSize * 2.0f;
        mp.setTextSize(big);
        mp.setColor(pal.accent);
        float wMark = mp.measureText("“");
        float capFirst = textTop + layout.getLineBaseline(0) - 0.70f * qSize;
        float base = capFirst + 0.70f * big;
        float x = textLeft - wMark - 0.16f * qSize;
        c.drawText("“", Math.max(x, 18 * u), base, mp);
    }

    private void drawRuleAndFooter(Canvas c) {
        Paint hair = fill(alpha(pal.text, 0.16f));
        c.drawRect(contentL, ruleY - 1 * u, contentR, ruleY + 1 * u, hair);
        Paint accent = fill(pal.accent);
        c.drawRoundRect(new RectF(contentL, ruleY - 2.5f * u, contentL + 96 * u, ruleY + 2.5f * u), 2.5f * u, 2.5f * u, accent);

        // wordmark, bottom right
        TextPaint wm = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        wm.setTypeface(reg);
        wm.setTextSize(24 * u);
        wm.setColor(alpha(pal.text, 0.62f));
        String mark = "Read with Lector";
        float mw = wm.measureText(mark);
        float mxr = contentR;
        c.drawText(mark, mxr - mw, footBase, wm);
        c.drawCircle(mxr - mw - 16 * u, footBase - 8.5f * u, 5.5f * u, accent);

        if (!hasFooterText) return;
        float leftMax = (mxr - mw - 16 * u - 5.5f * u) - contentL - 36 * u;
        String second = secondLine();
        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        if (!spec.title.isEmpty()) {
            float baseTitle = second.isEmpty() ? footBase : footBase - 40 * u;
            tp.setTypeface(bold);
            tp.setColor(pal.text);
            smallCaps(c, spec.title, contentL, baseTitle, tp, 27 * u, 0.1f, 0.2f, leftMax);
        }
        if (!second.isEmpty()) {
            tp.setTypeface(reg);
            tp.setColor(alpha(pal.text, 0.72f));
            smallCaps(c, second, contentL, footBase, tp, 24 * u, 0.1f, 0.2f, leftMax);
        }
    }

    /**
     * Small capitals: capital letters at full size, lower-case letters as capitals at 80%, with tracking.
     * Cut with an ellipsis (between letters, never mid-glyph) if wider than maxW.
     */
    private void smallCaps(Canvas c, String text, float x, float y, TextPaint p, float size, float tracking, float unused, float maxW) {
        float small = size * 0.8f;
        float track = size * tracking;
        int n = text.length();
        String[] glyph = new String[n];
        float[] adv = new float[n];
        float[] sz = new float[n];
        for (int i = 0; i < n; i++) {
            char ch = text.charAt(i);
            boolean lower = Character.isLowerCase(ch);
            glyph[i] = lower ? String.valueOf(ch).toUpperCase(Locale.ROOT) : String.valueOf(ch);
            sz[i] = lower ? small : size;
            p.setTextSize(sz[i]);
            adv[i] = p.measureText(glyph[i]) + track;
        }
        p.setTextSize(size);
        float ell = p.measureText("…");
        float total = 0;
        for (float a : adv) total += a;
        int count = n;
        boolean cut = total > maxW;
        if (cut) {
            float run = 0;
            count = 0;
            while (count < n && run + adv[count] + ell <= maxW) run += adv[count++];
            // back up to a word boundary when there is one nearby
            int b = count;
            while (b > 0 && text.charAt(b - 1) != ' ') b--;
            if (b > count / 2) count = b;
            while (count > 0 && text.charAt(count - 1) == ' ') count--;
        }
        float cx = x;
        for (int i = 0; i < count; i++) {
            p.setTextSize(sz[i]);
            c.drawText(glyph[i], cx, y, p);
            cx += adv[i];
        }
        if (cut) {
            p.setTextSize(size);
            c.drawText("…", cx, y, p);
        }
    }

    /** The finished card: base plus the whole quote at full strength. */
    Bitmap renderCard() {
        Bitmap bmp = renderBase();
        Canvas c = new Canvas(bmp);
        for (int i = 0; i < disp.length; i++) drawWord(c, i, 1f);
        return bmp;
    }

    private void drawWord(Canvas c, int i, float a) {
        qp.setColor(alpha(pal.text, a));
        c.drawText(disp[i], textLeft + wx[i], textTop + wBase[i], qp);
    }

    /** One frame of the video at audio time tMs (negative during the lead-in). */
    void drawVideoFrame(Canvas c, Bitmap base, long tMs, long durMs, float[] env, float envRef, float fade) {
        c.drawBitmap(base, 0, 0, null);
        int n = disp.length;

        // current sentence: the last one that has started (a little early, so the band leads the voice)
        int cur = -1;
        for (int s = 0; s < sentFirst.length; s++) if (wS[sentFirst[s]] - 120 <= tMs) cur = s;
        if (cur >= 0) drawBand(c, cur);

        // words: dim until spoken, then full; the word being spoken is underlined
        for (int i = 0; i < n; i++) {
            float k = (tMs - (wS[i] - 140)) / 140f;
            float a = 0.38f + 0.62f * Math.max(0f, Math.min(1f, k));
            drawWord(c, i, a);
            if (tMs >= wS[i] && tMs < wE[i]) {
                float top = textTop + wBase[i] + lineDescent + 3 * u;
                c.drawRoundRect(new RectF(textLeft + wx[i], top, textLeft + wx[i] + wWid[i], top + 4 * u), 2 * u, 2 * u, fill(pal.accent));
            }
        }

        drawWaveform(c, tMs, env, envRef);

        // slim progress line along the bottom edge
        float prog = durMs <= 0 ? 0 : Math.max(0f, Math.min(1f, tMs / (float) durMs));
        c.drawRect(0, H - 8 * u, W, H, fill(alpha(pal.text, 0.12f)));
        c.drawRect(0, H - 8 * u, W * prog, H, fill(pal.accent));

        if (fade < 1f) c.drawColor(alpha(pal.bg, 1f - fade));
    }

    private void drawBand(Canvas c, int s) {
        int first = sentFirst[s];
        int last = (s + 1 < sentFirst.length ? sentFirst[s + 1] : disp.length) - 1;
        int i = first;
        while (i <= last) {
            int line = wLine[i];
            int j = i;
            while (j + 1 <= last && wLine[j + 1] == line) j++;
            float l = textLeft + wx[i];
            float r = textLeft + wx[j] + wWid[j];
            float base = textTop + wBase[i];
            float t = base + lineAscent - 0.10f * qSize;
            float b = base + lineDescent + 0.12f * qSize;
            if (pal.dark) {
                int[] pads = { 30, 21, 13, 6 };
                float[] al = { 0.05f, 0.07f, 0.09f, 0.12f };
                for (int k = 0; k < pads.length; k++) {
                    float pd = pads[k] * u;
                    c.drawRoundRect(new RectF(l - pd, t - pd, r + pd, b + pd), pd + 8 * u, pd + 8 * u, fill(alpha(pal.band, al[k])));
                }
            } else {
                float pd = 12 * u;
                c.drawRoundRect(new RectF(l - pd, t, r + pd, b), 12 * u, 12 * u, fill(alpha(pal.band, 0.55f)));
            }
            i = j + 1;
        }
    }

    private void drawWaveform(Canvas c, long tMs, float[] env, float ref) {
        float pitch = 9 * u;
        int bars = (int) ((contentR - contentL) / pitch);
        float x0 = contentL + ((contentR - contentL) - bars * pitch) / 2f + pitch / 2f;
        int curFrame = (int) Math.floor(tMs * FPS / 1000.0);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setStrokeWidth(4.5f * u);
        int mid = bars / 2;
        for (int i = 0; i < bars; i++) {
            int f = curFrame + (i - mid);
            float v = 0;
            int cnt = 0;
            for (int d = -1; d <= 1; d++) {
                int k = f + d;
                if (k >= 0 && k < env.length) { v += env[k]; cnt++; }
            }
            v = cnt == 0 ? 0 : v / cnt;
            float norm = ref <= 0 ? 0 : Math.min(1f, v / ref);
            float h = Math.max(2f * u, (float) Math.sqrt(norm) * 26f * u);
            p.setColor(alpha(pal.accent, i <= mid ? 0.95f : 0.38f));
            float x = x0 + i * pitch;
            c.drawLine(x, ruleY - h, x, ruleY + h, p);
        }
    }

    /** A loudness reference (the 95th percentile) so quiet and loud voices both fill the waveform. */
    static float reference(float[] env) {
        if (env.length == 0) return 0;
        float[] s = env.clone();
        java.util.Arrays.sort(s);
        float r = s[Math.min(s.length - 1, (int) (s.length * 0.95))];
        return r < 0.005f ? 0.005f : r;
    }
}
