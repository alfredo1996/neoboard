import { useMemo } from "react";
import { useResolvedParameterValues } from "@/hooks/use-widget-query";
import { formatParameterValue } from "@/lib/parameter/format-parameter-value";

/** A value as readable text, never "[object Object]". */
function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(toText).join(",");
  return typeof value === "object" && "from" in value && "to" in value
    ? formatParameterValue(value)
    : JSON.stringify(value);
}

/**
 * The dashboard's parameters as markdown and iframe cards substitute them
 * (#2723): the values a query binds, an empty optional selector included,
 * keyed `param_<name>`.
 */
export function useCardParams(): Record<string, string> {
  const values = useResolvedParameterValues();
  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries(values).map(([name, value]) => [
          `param_${name}`,
          // A lone surrogate would make encodeURIComponent throw.
          toText(value).replace(/\p{Surrogate}/gu, "\ufffd"),
        ]),
      ),
    [values],
  );
}

const PLACEHOLDER = /\$(param_\w+)/g;

/** A line the card draws as a heading, a quote, a list or a rule. */
const BLOCK_LINE = /^(?:(?:#{1,6}|[-*+]|\d+\.)\s|> |(?:-{3,}|\*{3,}|_{3,})$)/;

/** Parentheses would end a link's address, and a "!" that meets a "[" would start an image. */
const encodeMarks = (s: string) =>
  s
    .replace(/!(?=\[|$)/g, "%21")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");

/**
 * A link's or image's address. A value that starts it is a whole address and
 * stays as written, bar what would end it; any other is percent-encoded, so it
 * cannot name another host.
 */
function fillAddress(address: string, params: Record<string, string>): string {
  const filled = address.replace(
    PLACEHOLDER,
    (placeholder, key: string, at: number) => {
      if (!Object.hasOwn(params, key)) return placeholder;
      return encodeMarks(
        at === 0
          ? params[key].replace(/[\s\p{Cc}]/gu, encodeURIComponent)
          : encodeURIComponent(params[key]),
      );
    },
  );
  // "/$param_a/$param_b" with an empty first value must not become "//host".
  return /^\s*\/(?!\/)/.test(address)
    ? filled.replace(/^(\s*\/)\/+/, "$1")
    : filled;
}

/**
 * Outside an address a value is one line of text that cannot complete a link or
 * turn one into an image ("!["): a zero-width space goes where it would, and
 * only there, so that copied text is what it shows.
 */
function fillText(text: string, params: Record<string, string>): string {
  let out = "";
  const add = (piece: string) => {
    if (/^(\]\(|!\[)$/.test(out.slice(-1) + piece.slice(0, 1))) out += "\u200b";
    out += piece;
  };
  let from = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    const [placeholder, key] = match;
    add(text.slice(from, match.index));
    add(
      Object.hasOwn(params, key)
        ? params[key]
            .replace(/[\r\n]+/g, " ")
            .replace(/\](?=\()|!(?=\[)/g, "$&\u200b")
        : placeholder,
    );
    from = match.index + placeholder.length;
  }
  add(text.slice(from));
  return out;
}

/**
 * A zero-width space before each line that opens a block, or a code fence, only
 * since it was filled in. Values hold no line break, so the lines pair up.
 */
function guardLines(template: string, filled: string): string {
  const own = template.split("\n");
  let inFence = false;
  return filled
    .split("\n")
    .map((line, i) => {
      if (own[i].startsWith("```")) {
        inFence = !inFence;
        return line;
      }
      const opens =
        line.startsWith("```") ||
        (!inFence && BLOCK_LINE.test(line) && !BLOCK_LINE.test(own[i]));
      return opens ? "\u200b" + line : line;
    })
    .join("\n");
}

/** Substitute into markdown; a value adds no markup of its own to a link. */
export function substituteMarkdownParams(
  content: string,
  params: Record<string, string>,
): string {
  // Split, not a regex over the whole link: linear on unclosed ones.
  const parts = content.split("](");
  const filled = parts
    .map((part, i) => {
      if (i === 0) return fillText(part, params);
      // An address runs to ")" or the line's end. Unclosed counts too: a
      // value's own ")" would close it.
      const at = part.search(/[)\n]/);
      const end = at < 0 ? part.length : at;
      return (
        fillAddress(part.slice(0, end), params) +
        fillText(part.slice(end), params)
      );
    })
    .join("](");
  return guardLines(content, filled);
}
