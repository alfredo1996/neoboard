import { measureTextWidth } from "./chart-utils";

// measureTextWidth measures the regular weight; a semibold figure runs wider.
const BOLD = 1.1;

/** The largest size, from `max` down to `min`, at which a bold figure fits `room`. */
export function fitFontSize(
  text: string,
  room: number,
  max: number,
  min: number,
): number {
  const width = measureTextWidth(text, max) * BOLD;
  if (width <= room) return max;
  return Math.max(min, Math.floor((max * room) / width));
}

/** `text` with an ellipsis, shortened until both fit `width`. */
function withEllipsis(text: string, width: number, fontSize: number): string {
  let kept = text.trimEnd();
  while (kept && measureTextWidth(`${kept}…`, fontSize) > width)
    kept = kept.slice(0, -1).trimEnd();
  return `${kept}…`;
}

/** How many characters of `text` fit `width`, never fewer than one. */
function fittingLength(text: string, width: number, fontSize: number): number {
  let n = text.length;
  while (n > 1 && measureTextWidth(text.slice(0, n), fontSize) > width) n--;
  return n;
}

/**
 * `text` broken at spaces (inside a word only when the word alone is wider)
 * into at most `maxLines` lines of `width` px; what is left over ends the last
 * line with an ellipsis. For canvas text, which ECharts cannot wrap and clamp.
 */
export function wrapLines(
  text: string,
  width: number,
  fontSize: number,
  maxLines: number,
): string {
  const lines: string[] = [];
  let rest = text.trim();
  while (rest && lines.length < maxLines) {
    let n = fittingLength(rest, width, fontSize);
    if (n < rest.length) {
      const space = rest.lastIndexOf(" ", n);
      if (space > 0) n = space;
    }
    lines.push(rest.slice(0, n).trimEnd());
    rest = rest.slice(n).trimStart();
  }
  if (rest) lines.push(withEllipsis(lines.pop()!, width, fontSize));
  return lines.join("\n");
}
