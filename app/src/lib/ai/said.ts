/**
 * Whether a sentence says some words, on whole words (#2663). The server reads
 * a misfit's part with it, the browser a filter's value. Imports nothing.
 */

/** A letter or digit of a script that puts gaps between its words. */
const IN_WORD = String.raw`(?:(?![\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Thai}])[\p{L}\p{M}\p{N}])`;
/** Not between two characters of one word. */
const AT_WORD_EDGE = `(?<!${IN_WORD}(?=${IN_WORD}))`;

const literal = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/**
 * `part` as the sentence has it, on whole words, or null: case and runs of
 * spaces aside.
 */
export function wordsIn(sentence: string, part: string): string | null {
  const words = part.trim().split(/\s+/);
  const joined = words.join(" ");
  // Longer than the sentence cannot be in it, and would be a huge pattern.
  if (!joined || joined.length > sentence.length) return null;
  const body = words.map(literal).join(String.raw`\s+`);
  const pattern = AT_WORD_EDGE + body + AT_WORD_EDGE;
  return new RegExp(pattern, "iu").exec(sentence)?.[0] ?? null;
}

/**
 * Is `value` in the sentence as it will be compared: capitals, spaces and all,
 * NFC aside? On whole words, and a number is taken whole, sign included: the
 * sentence's "7.5" says neither 7 nor 5, "-5" does not say 5 ("1990-1995", a
 * range, does say 1995). "1.000" may be a thousand while the value is one, so
 * a number of that shape is never said: a mark too many harms nobody.
 */
export function saidIn(sentence: string, value: string): boolean {
  const [text, words] = [sentence, value].map((s) => s.normalize("NFC"));
  if (words === "" || words !== words.trim() || /^-?\d+\.\d{3}$/.test(words)) {
    return false;
  }
  let before = AT_WORD_EDGE;
  // Neither the number's other half nor its minus sign may be left behind.
  if (/^\d/.test(words)) {
    before += String.raw`(?<!\d[.,])(?<!(?<!${IN_WORD})[-\u2212\u2013])`;
  }
  // And a range's hyphen is not a minus sign.
  if (/^[-\u2212\u2013]\d/.test(words)) before += `(?<!${IN_WORD})`;
  const after = /\d$/.test(words) ? String.raw`(?![.,]\d)` : "";
  const pattern = before + literal(words) + AT_WORD_EDGE + after;
  return new RegExp(pattern, "u").test(text);
}
