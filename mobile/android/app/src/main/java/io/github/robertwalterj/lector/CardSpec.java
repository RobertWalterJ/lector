// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import org.json.JSONArray;
import org.json.JSONObject;

/** The `spec` the web layer sends for a card or a video (see mobile/design/v0.7-plan.md, section B). */
final class CardSpec {
    String template = "lamp";
    String aspect = "square";
    String quote = "";
    String title = "";
    String author = "";
    String source = "";
    String page = "";
    int width = 1080;
    int height = 1080;
    /** Optional word timings, relative to the start of the audio. Empty when absent. */
    String[] wordText = new String[0];
    long[] wordStart = new long[0];
    long[] wordEnd = new long[0];

    static CardSpec parse(JSONObject o) throws ExportError {
        if (o == null) throw new ExportError("bad-spec", "Nothing to draw.");
        CardSpec s = new CardSpec();
        s.template = pick(o.optString("template", "lamp"), new String[] { "lamp", "ink", "night", "paper" }, "lamp");
        s.aspect = pick(o.optString("aspect", "square"), new String[] { "square", "story", "wide" }, "square");
        s.quote = o.optString("quote", "").trim();
        if (s.quote.isEmpty()) throw new ExportError("bad-spec", "There is no quote to draw.");
        s.title = o.optString("title", "").trim();
        s.author = o.optString("author", "").trim();
        s.source = o.optString("source", "").trim();
        Object pg = o.opt("page");
        s.page = pg == null || JSONObject.NULL.equals(pg) ? "" : String.valueOf(pg).trim();
        if (s.aspect.equals("story")) {
            s.width = 1080;
            s.height = 1920;
        } else if (s.aspect.equals("wide")) {
            s.width = 1920;
            s.height = 1080;
        }
        JSONArray w = o.optJSONArray("words");
        if (w != null && w.length() > 0) {
            int n = w.length();
            s.wordText = new String[n];
            s.wordStart = new long[n];
            s.wordEnd = new long[n];
            for (int i = 0; i < n; i++) {
                JSONObject x = w.optJSONObject(i);
                if (x == null) x = new JSONObject();
                s.wordText[i] = x.optString("text", "");
                s.wordStart[i] = (long) x.optDouble("startMs", 0);
                s.wordEnd[i] = (long) x.optDouble("endMs", s.wordStart[i]);
            }
        }
        return s;
    }

    private static String pick(String v, String[] allowed, String fallback) {
        for (String a : allowed) if (a.equals(v)) return v;
        return fallback;
    }
}
