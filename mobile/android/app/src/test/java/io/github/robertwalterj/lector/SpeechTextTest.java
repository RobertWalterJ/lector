// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class SpeechTextTest {

    private static String say(String s) {
        return SpeechText.forSupertonic(s);
    }

    @Test
    public void plainTextIsUntouched() {
        assertEquals("", say(null));
        assertEquals("", say(""));
        assertEquals("Residents on the island cheered, loudly.", say("Residents on the island cheered, loudly."));
    }

    @Test
    public void wholeNumbers() {
        assertEquals("two hundred fifteen units", say("215 units"));
        assertEquals("zero", say("0"));
        assertEquals("one thousand two hundred people", say("1,200 people"));
        assertEquals("one million", say("1000000"));
        assertEquals("one billion two hundred thirty-four million", say("1234000000"));
        assertEquals("one hundred", say("100"));
        assertEquals("twenty-one", say("21"));
    }

    @Test
    public void decimalsAreReadDigitByDigitAfterThePoint() {
        assertEquals("four point five", say("4.5"));
        assertEquals("three point one four", say("3.14"));
        assertEquals("a point of order.", say("a point of order."));
    }

    @Test
    public void sentenceFinalNumberKeepsItsPeriod() {
        assertEquals("There were two hundred fifteen.", say("There were 215."));
    }

    @Test
    public void years() {
        assertEquals("In twenty twenty-three it rained.", say("In 2023 it rained."));
        assertEquals("since nineteen oh five", say("since 1905"));
        assertEquals("by nineteen hundred", say("by 1900"));
        assertEquals("in two thousand", say("in 2000"));
        assertEquals("in two thousand five", say("in 2005"));
        assertEquals("in twenty ten", say("in 2010"));
        assertEquals("the nineteen nineties", say("the 1990s"));
        assertEquals("On March third, twenty twenty-three, it ended.", say("On March 3, 2023, it ended."));
        assertEquals("fiscal year twenty twenty-four", say("fiscal year 2024"));
    }

    @Test
    public void aFourDigitCountIsNotAYearWithoutAClue() {
        assertEquals("one thousand five hundred units", say("1500 units"));
        assertEquals("two thousand twenty-three", say("2,023"));
    }

    @Test
    public void percent() {
        assertEquals("twelve percent more", say("12% more"));
        assertEquals("three point five percent", say("3.5%"));
    }

    @Test
    public void money() {
        assertEquals("four point five million dollars", say("$4.5 million"));
        assertEquals("twelve dollars", say("$12"));
        assertEquals("one dollar", say("$1"));
        assertEquals("one dollar fifty cents", say("$1.50"));
        assertEquals("three dollars", say("$3.00"));
        assertEquals("two million euros", say("€2 million"));
        assertEquals("five pounds", say("£5"));
        assertEquals("one thousand two hundred dollars", say("$1,200"));
    }

    @Test
    public void ordinals() {
        assertEquals("the first, second and third", say("the 1st, 2nd and 3rd"));
        assertEquals("twenty-first", say("21st"));
        assertEquals("eleventh", say("11th"));
        assertEquals("twelfth", say("12th"));
        assertEquals("twentieth", say("20th"));
        assertEquals("one hundred fifth", say("105th"));
    }

    @Test
    public void times() {
        assertEquals("three thirty P M", say("3:30 p.m."));
        assertEquals("nine A M", say("9:00 a.m."));
        assertEquals("seven oh five", say("7:05"));
        assertEquals("noon at twelve o'clock", say("noon at 12:00"));
    }

    @Test
    public void rangesAndLongDigitStrings() {
        assertEquals("ten to twelve", say("10-12"));
        assertEquals("from twenty twenty to twenty twenty-three", say("from 2020-2023"));
        assertEquals("zero zero seven", say("007"));
        assertEquals("one two three four five six seven eight nine zero one two three four five six", say("1234567890123456"));
    }

    @Test
    public void abbreviations() {
        assertEquals("Mister Smith and Doctor Jones", say("Mr. Smith and Dr. Jones"));
        assertEquals("on King Street West", say("on King St. W."));
        assertEquals("Saint Lawrence", say("St. Lawrence"));
        assertEquals("Lake Shore Drive East", say("Lake Shore Dr. E."));
        assertEquals("for example this, that is that", say("e.g. this, i.e. that"));
        assertEquals("number five", say("No. 5"));
        assertEquals("cats versus dogs", say("cats vs. dogs"));
    }

    @Test
    public void lettersNextToDigitsAreLeftAlone() {
        assertEquals("A4 paper", say("A4 paper"));
        assertEquals("the B2 route", say("the B2 route"));
    }

    @Test
    public void fullExampleSentence() {
        assertEquals(
            "On March third, twenty twenty-three, the city approved two hundred fifteen units at forty-one King Street West, about four point five million dollars, or twelve percent more than planned.",
            say("On March 3, 2023, the city approved 215 units at 41 King St. W., about $4.5 million, or 12% more than planned."));
    }
}
