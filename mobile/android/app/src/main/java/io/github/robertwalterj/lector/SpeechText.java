// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Turns digits, symbols and common abbreviations into words for the Supertonic voices.
 *
 * Kokoro and Piper run text through espeak-ng, which says "215" as a number. Supertonic has no such front end:
 * it reads the characters it is given, so "215 units" comes out as "two one five units" and "12%" loses its
 * percent sign (checked with sherpa-onnx 1.13.8 by comparing audio lengths). This is a small, deliberate
 * subset: whole numbers, decimals, years, ordinals, money, percent, clock times and a few abbreviations.
 * Anything it does not recognise is passed through untouched. Pure Java, so it is unit tested without a phone.
 */
final class SpeechText {

    private SpeechText() {}

    private static final String[] ONES = {
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
        "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"};
    private static final String[] TENS = {"", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"};
    private static final String[] SCALES = {"", "thousand", "million", "billion", "trillion"};

    private static final String MONTHS =
        "(?:january|february|march|april|may|june|july|august|september|october|november|december"
            + "|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)";
    private static final Pattern YEAR_BEFORE = Pattern.compile(
        "(?i)(?:\\b(?:1[1-9]|20)\\d\\d\\s+to|\\b(?:in|since|by|until|till|from|before|after|during|of|circa|year|early|late|mid)"
            + "|\\b" + MONTHS + "\\.?(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?,?)\\s*$");
    private static final Pattern MONTH_BEFORE = Pattern.compile("(?i)\\b" + MONTHS + "\\.?\\s*$");

    private static final Pattern TIME = Pattern.compile("(?<![\\d:.])(\\d{1,2}):(\\d{2})(?![\\d:])(\\s*[ap]\\.?m\\b\\.?)?", Pattern.CASE_INSENSITIVE);
    private static final Pattern MERIDIEM = Pattern.compile("\\b([AaPp])\\.[Mm]\\.?");
    private static final Pattern RANGE = Pattern.compile("(?<![\\d-])(\\d+)\\s?[-–]\\s?(\\d+)(?![\\d-])");
    private static final Pattern NUMBER = Pattern.compile(
        "([$£€])?(?<![\\p{L}\\d])(\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(\\d+))?"
            + "(?:(st|nd|rd|th)\\b|(%)|(s)\\b|(\\s+(?:thousand|million|billion|trillion)\\b))?");
    private static final Pattern ABBREVIATION = Pattern.compile("\\b(Mr|Mrs|Dr|Prof|St|Ave|Blvd|Rd|Jr|Sr|Mt|vs|etc|approx)\\.");
    private static final Pattern NUMBER_SIGN = Pattern.compile("\\bNo\\.\\s*(?=\\d)");
    private static final Pattern LATIN = Pattern.compile("\\b(e\\.g\\.|i\\.e\\.)");
    private static final Pattern DIRECTION = Pattern.compile("\\b(Street|Avenue|Boulevard|Road|Drive)\\s+([NSEW])\\.");

    /** The text as it should be spoken by Supertonic. Never null. */
    static String forSupertonic(String text) {
        if (text == null || text.isEmpty()) return "";
        String s = sub(LATIN, text, m -> m.group(1).startsWith("e") ? "for example" : "that is");
        s = abbreviations(s);
        s = sub(NUMBER_SIGN, s, m -> "number ");
        s = times(s);
        s = sub(MERIDIEM, s, m -> m.group(1).toUpperCase(java.util.Locale.ROOT) + " M");
        s = sub(RANGE, s, m -> m.group(1) + " to " + m.group(2));
        s = numbers(s);
        return s;
    }

    /** Replaces every match with what the function returns (taken literally). Matcher.replaceAll(Function) needs API 34; minSdk is 26. */
    private static String sub(Pattern p, String s, java.util.function.Function<Matcher, String> f) {
        Matcher m = p.matcher(s);
        StringBuilder out = new StringBuilder();
        int last = 0;
        while (m.find()) {
            out.append(s, last, m.start()).append(f.apply(m));
            last = m.end();
        }
        return out.append(s, last, s.length()).toString();
    }

    // ---- abbreviations ------------------------------------------------------------------------

    private static String abbreviations(String s) {
        Matcher m = ABBREVIATION.matcher(s);
        StringBuilder out = new StringBuilder();
        int last = 0;
        while (m.find()) {
            out.append(s, last, m.start());
            String after = s.substring(m.end());
            boolean nameNext = Pattern.compile("^\\s+\\p{Lu}\\p{L}").matcher(after).find();
            boolean capitalBefore = Pattern.compile("\\p{Lu}\\p{L}*\\s+$").matcher(s.substring(0, m.start())).find();
            String w;
            switch (m.group(1)) {
                case "Mr": w = "Mister"; break;
                case "Mrs": w = "Missus"; break;
                case "Prof": w = "Professor"; break;
                case "Jr": w = "Junior"; break;
                case "Sr": w = "Senior"; break;
                case "Mt": w = "Mount"; break;
                case "vs": w = "versus"; break;
                case "etc": w = "et cetera"; break;
                case "approx": w = "approximately"; break;
                case "Ave": w = "Avenue"; break;
                case "Blvd": w = "Boulevard"; break;
                case "Rd": w = "Road"; break;
                case "St": w = nameNext ? "Saint" : "Street"; break;
                default: // "Dr": Drive after a street name (King Dr. W.), otherwise the title
                    w = capitalBefore && !nameNext ? "Drive" : "Doctor";
            }
            out.append(w);
            last = m.end();
        }
        out.append(s, last, s.length());
        return sub(DIRECTION, out.toString(), m2 -> m2.group(1) + " " + direction(m2.group(2)));
    }

    private static String direction(String d) {
        switch (d) {
            case "N": return "North";
            case "S": return "South";
            case "E": return "East";
            default: return "West";
        }
    }

    // ---- clock times --------------------------------------------------------------------------

    private static String times(String s) {
        return sub(TIME, s, m -> {
            int h = Integer.parseInt(m.group(1));
            int min = Integer.parseInt(m.group(2));
            if (h > 24 || min > 59) return m.group();
            boolean meridiem = m.group(3) != null;
            String hour = below100(h);
            String tail;
            if (min == 0) tail = meridiem ? "" : " o'clock";
            else if (min < 10) tail = " oh " + ONES[min];
            else tail = " " + below100(min);
            // The a.m./p.m. that followed stays in the text for the next step to say as letters.
            String rest = meridiem ? " " + m.group(3).trim() : "";
            return hour + tail + rest;
        });
    }

    // ---- numbers ------------------------------------------------------------------------------

    private static String numbers(String s) {
        Matcher m = NUMBER.matcher(s);
        StringBuilder out = new StringBuilder();
        int last = 0;
        while (m.find()) {
            out.append(s, last, m.start());
            out.append(one(s, m));
            last = m.end();
        }
        out.append(s, last, s.length());
        return out.toString();
    }

    private static String one(String s, Matcher m) {
        String cur = m.group(1);
        String intPart = m.group(2);
        String frac = m.group(3);
        boolean grouped = intPart.indexOf(',') >= 0;
        String digits = intPart.replace(",", "");
        String before = s.substring(Math.max(0, m.start() - 40), m.start());
        String scale = m.group(7);

        if (cur != null) {
            String amount = amount(digits, frac);
            if (scale != null) return amount + " " + scale.trim() + " " + currencyWord(cur, true);
            if (frac != null && frac.length() == 2 && !grouped) {
                int cents = Integer.parseInt(frac);
                String main = cardinal(digits) + " " + currencyWord(cur, !digits.equals("1"));
                if (cents == 0) return main;
                return main + " " + cardinal(Integer.toString(cents)) + " " + centWord(cur, cents != 1);
            }
            boolean one = digits.equals("1") && frac == null;
            return amount + " " + currencyWord(cur, !one);
        }
        if (m.group(5) != null) return amount(digits, frac) + " percent";
        if (m.group(4) != null && frac == null) return ordinal(cardinal(digits));

        boolean yearShaped = frac == null && !grouped && digits.length() == 4 && digits.charAt(0) != '0';
        int value = yearShaped ? Integer.parseInt(digits) : -1;
        if (m.group(6) != null && yearShaped && value >= 1100 && value <= 2099 && value % 10 == 0) {
            return decade(value); // 1990s, 2000s
        }
        String tail = m.group(6) != null ? "s" : scale != null ? scale : "";
        if (yearShaped && value >= 1100 && value <= 2099 && YEAR_BEFORE.matcher(before).find()) {
            return year(value) + tail;
        }
        if (frac == null && !grouped && digits.length() <= 2 && MONTH_BEFORE.matcher(before).find()) {
            int day = Integer.parseInt(digits);
            if (day >= 1 && day <= 31) return ordinal(cardinal(digits)) + tail;
        }
        return amount(digits, frac) + tail;
    }

    /** "4.5" gives "four point five"; "215" gives "two hundred fifteen". */
    private static String amount(String digits, String frac) {
        String whole = cardinal(digits);
        if (frac == null) return whole;
        return whole + " point " + spell(frac);
    }

    private static String currencyWord(String cur, boolean plural) {
        switch (cur) {
            case "£": return plural ? "pounds" : "pound";
            case "€": return plural ? "euros" : "euro";
            default: return plural ? "dollars" : "dollar";
        }
    }

    private static String centWord(String cur, boolean plural) {
        if ("£".equals(cur)) return "pence";
        return plural ? "cents" : "cent";
    }

    /** Digit by digit: "05" gives "zero five". */
    private static String spell(String digits) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < digits.length(); i++) {
            if (i > 0) sb.append(' ');
            sb.append(ONES[digits.charAt(i) - '0']);
        }
        return sb.toString();
    }

    /** Whole number in words. Leading zeros and anything over fifteen digits (card and phone numbers) are read digit by digit. */
    static String cardinal(String digits) {
        if (digits.length() > 15 || (digits.length() > 1 && digits.charAt(0) == '0')) return spell(digits);
        long n = Long.parseLong(digits);
        if (n == 0) return "zero";
        StringBuilder sb = new StringBuilder();
        int scale = 0;
        String[] groups = new String[5];
        while (n > 0) {
            int g = (int) (n % 1000);
            n /= 1000;
            groups[scale++] = g == 0 ? null : below1000(g) + (SCALES[scale - 1].isEmpty() ? "" : " " + SCALES[scale - 1]);
        }
        for (int i = scale - 1; i >= 0; i--) {
            if (groups[i] == null) continue;
            if (sb.length() > 0) sb.append(' ');
            sb.append(groups[i]);
        }
        return sb.toString();
    }

    private static String below1000(int n) {
        if (n < 100) return below100(n);
        String h = ONES[n / 100] + " hundred";
        return n % 100 == 0 ? h : h + " " + below100(n % 100);
    }

    private static String below100(int n) {
        if (n < 20) return ONES[n];
        return n % 10 == 0 ? TENS[n / 10] : TENS[n / 10] + "-" + ONES[n % 10];
    }

    /** "twenty-one" gives "twenty-first". */
    static String ordinal(String words) {
        int cut = Math.max(words.lastIndexOf(' '), words.lastIndexOf('-')) + 1;
        String head = words.substring(0, cut);
        String w = words.substring(cut);
        String o;
        switch (w) {
            case "one": o = "first"; break;
            case "two": o = "second"; break;
            case "three": o = "third"; break;
            case "five": o = "fifth"; break;
            case "eight": o = "eighth"; break;
            case "nine": o = "ninth"; break;
            case "twelve": o = "twelfth"; break;
            default:
                o = w.endsWith("y") ? w.substring(0, w.length() - 1) + "ieth" : w + "th";
        }
        return head + o;
    }

    /** 2023 gives "twenty twenty-three"; 1905 gives "nineteen oh five"; 1900 gives "nineteen hundred"; 2005 gives "two thousand five". */
    static String year(int y) {
        if (y >= 2000 && y < 2010) return y == 2000 ? "two thousand" : "two thousand " + ONES[y - 2000];
        int hi = y / 100;
        int lo = y % 100;
        if (lo == 0) return below100(hi) + " hundred";
        if (lo < 10) return below100(hi) + " oh " + ONES[lo];
        return below100(hi) + " " + below100(lo);
    }

    /** 1990 gives "nineteen nineties"; 2000 gives "two thousands". */
    private static String decade(int y) {
        String w = year(y);
        if (w.endsWith("y")) return w.substring(0, w.length() - 1) + "ies";
        return w + "s";
    }
}
