import { humanizeParamName } from "@neoboard/components/humanize-param-name";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";

/** The companions each range selector sets beside its own parameter. */
const RANGE_COMPANIONS: Partial<Record<string, readonly string[]>> = {
  "date-range": ["_from", "_to"],
  "date-relative": ["_from", "_to"],
  "number-range": ["_min", "_max"],
};

/**
 * The parameter a filter on the page goes by: a range's `_from`/`_to` or
 * `_min`/`_max` is its selector's parameter (#2799). Any other name is its own.
 */
export function filterNameOf(
  name: string,
  sourceMap?: ParameterSourceMap,
): string {
  const parent = name.replace(/_(from|to|min|max)$/, "");
  // Only a selector of its own makes the name a filter; a click action does not.
  if (parent === name || sourceMap?.[name]?.some((s) => s.selector))
    return name;
  const suffix = name.slice(parent.length);
  const fromRange = sourceMap?.[parent]?.some((s) =>
    RANGE_COMPANIONS[
      s.selector?.chartOptions.parameterType as string
    ]?.includes(suffix),
  );
  return fromRange ? parent : name;
}

/**
 * One name for a parameter (#2232): its selector widget's title, else the key
 * as words, never the raw key.
 */
export function paramLabel(
  name: string,
  sourceMap?: ParameterSourceMap,
): string {
  return (
    sourceMap?.[name]?.find((s) => s.label)?.label ?? humanizeParamName(name)
  );
}
