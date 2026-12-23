import { useMemo } from "react";
import { substituteParams } from "@neoboard/components";
import { resolveParameterValues } from "@/hooks/use-widget-query";
import { formatParameterValue } from "@/lib/parameter/format-parameter-value";
import { useParameterStore } from "@/stores/parameter-store";

/** A value as readable text, never "[object Object]". */
function toText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(toText).join(",");
  if (typeof value !== "object") return String(value);
  return "from" in value && "to" in value
    ? formatParameterValue(value)
    : JSON.stringify(value);
}

/**
 * The dashboard's parameters as markdown and iframe cards substitute them
 * (#2723): the values a query binds, an empty optional selector included,
 * keyed `param_<name>`.
 */
export function useCardParams(): Record<string, string> {
  const parameters = useParameterStore((s) => s.parameters);
  const optional = useParameterStore((s) => s.optionalNames);
  const empties = useParameterStore((s) => s.optionalEmpties);
  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries(
          resolveParameterValues(parameters, optional, empties),
        ).map(([name, value]) => [`param_${name}`, toText(value)]),
      ),
    [parameters, optional, empties],
  );
}

/** A markdown link's or image's address, split where its query starts. */
const LINK_QUERY = /(\]\([^()\s?]*\?)([^)\s]*\))/g;

/**
 * Substitute into markdown. A value is text there, so it cannot open a link or
 * image of its own, and in a link's query it is percent-encoded, so a space or
 * `&` neither breaks the link nor adds to it.
 */
export function substituteMarkdownParams(
  content: string,
  params: Record<string, string>,
): string {
  const linked = content.replace(
    LINK_QUERY,
    (_link, address: string, query: string) =>
      address +
      query.replace(/\$(param_\w+)/g, (placeholder, key: string) =>
        Object.hasOwn(params, key)
          ? // encodeURIComponent leaves parentheses, which would end the link.
            encodeURIComponent(params[key])
              .replaceAll("(", "%28")
              .replaceAll(")", "%29")
          : placeholder,
      ),
  );
  // A zero-width space between "]" and "(": no link is parsed there.
  const asText = Object.entries(params).map(([key, value]) => [
    key,
    value.replaceAll("](", "]\u200b("),
  ]);
  return substituteParams(linked, Object.fromEntries(asText));
}
