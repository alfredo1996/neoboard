/**
 * Whether a sentence says some words, on whole words (#2663). The server reads
 * a misfit's part with it, the browser a filter's value. Imports nothing.
 */

/** A letter or digit of a script that puts gaps between its words. */
const IN_WORD = String.raw`(?:(?![\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Thai}])[\p{L}\p{M}\p{N}])`;
/** Not between two characters of one word. */
const AT_WORD_EDGE = `(?<!${IN_WORD}(?=${IN_WORD}))`;

/**
 * `part` as the sentence has it, on whole words, or null: case and runs of
 * spaces aside.
 */
export function wordsIn(sentence: string, part: string): string | null {
  const words = part.trim().split(/\s+/);
  const joined = words.join(" ");
  // Longer than the sentence cannot be in it, and would be a huge pattern.
  if (!joined || joined.length > sentence.length) return null;
  const body = words
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  const pattern = AT_WORD_EDGE + body + AT_WORD_EDGE;
  return new RegExp(pattern, "iu").exec(sentence)?.[0] ?? null;
}

/** A point or comma with a digit on its far side joins one number's halves. */
const HALF_OF_A_NUMBER = /(\d)[.,](?=\d)/g;

/**
 * Is `value` in the sentence? As `wordsIn`, and a number is taken whole: the
 * sentence's "7.5" says neither 7 nor 5.
 */
export function saidIn(sentence: string, value: string): boolean {
  // Halves are glued with a letter, so no edge falls inside the number.
  const [text, words] = [sentence, value].map((s) =>
    s.normalize("NFC").replace(HALF_OF_A_NUMBER, "$1d"),
  );
  return wordsIn(text, words) !== null;
}
