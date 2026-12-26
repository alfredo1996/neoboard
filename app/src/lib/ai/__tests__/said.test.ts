import { describe, it, expect } from "vitest";
import { saidIn } from "@/lib/ai/said";

describe("saidIn: is a filter's value in the sentence? (#2663)", () => {
  it.each<[string, string, string]>([
    ["as written", "Movies with Keanu Reeves in them", "Keanu Reeves"],
    ["ignoring case", "movies with keanu reeves", "Keanu Reeves"],
    ["ignoring runs of spaces", "with Keanu    Reeves", "Keanu Reeves"],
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
    ["capital accented letters", "chi è NICOLÒ?", "Nicolò"],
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
    ["an empty value", "anything", "  "],
  ])("no: %s", (_n, sentence, value) => {
    expect(saidIn(sentence, value)).toBe(false);
  });
});
