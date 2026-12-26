import { describe, it, expect } from "vitest";
import { saidIn } from "@/lib/ai/said";

describe("saidIn: is a filter's value in the sentence? (#2663)", () => {
  it.each<[string, string, string]>([
    ["as written", "Movies with Keanu Reeves in them", "Keanu Reeves"],
    ["a code in its own capitals", "people who DIRECTED it", "DIRECTED"],
    ["between quotes", 'called "The Matrix"?', "The Matrix"],
    ["a number", "released before 1990.", "1990"],
    ["a decimal", "rated above 7.5 stars", "7.5"],
    [
      "a word with an accent",
      "i film girati a Città di Castello",
      "Città di Castello",
    ],
    [
      "an accent written in two code points",
      "nati a Forli\u0300",
      "Forl\u00ec",
    ],
    ["the end of a range", "films of 1990-1995", "1995"],
    ["the start of a range", "films of 1990-1995", "1990"],
    ["a word after a hyphen", "the pre-war films", "war"],
    ["a negative number", "colder than -5 degrees", "-5"],
    ["before an apostrophe", "i film dell'Aquila", "Aquila"],
  ])("yes: %s", (_n, sentence, value) => {
    expect(saidIn(sentence, value)).toBe(true);
  });

  it.each<[string, string, string]>([
    ["not there", "who directed movies?", "DIRECTED_BY"],
    ["only the start of a word", "who directed movies?", "direct"],
    ["only the end of a word", "who directed movies?", "rected"],
    ["a word cut at an accent", "nella città", "citt"],
    ["part of a longer number", "released in 19900", "1990"],
    ["the decimals of a number", "rated above 7.5", "5"],
    ["the units of a decimal", "rated above 7,5", "7"],
    ["the plural", "the actors of it", "actor"],
    ["a code in other capitals", "who directed it?", "DIRECTED"],
    ["a name in other capitals", "movies with keanu reeves", "Keanu Reeves"],
    ["other runs of spaces", "with Keanu    Reeves", "Keanu Reeves"],
    ["a space in front", "called Jaws", " Jaws"],
    ["a space behind", "called Jaws today", "Jaws "],
    ["a letter for a point", "code A1d2", "A1.2"],
    ["a point for a letter", "code A1.2", "A1d2"],
    ["a minus number without its sign", "below -5", "5"],
    ["a minus sign of the other kind", "below \u22125", "5"],
    ["a range read as a minus", "films of 1990-1995", "-1995"],
    ["a comma for a point", "over 1,000 votes", "1.000"],
    ["a number that may be a thousand", "oltre 1.000 voti", "1.000"],
    ["an empty value", "anything", "  "],
  ])("no: %s", (_n, sentence, value) => {
    expect(saidIn(sentence, value)).toBe(false);
  });
});
