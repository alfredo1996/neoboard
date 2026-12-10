import {
  useParameterStore,
  type ParameterEntry,
} from "@/stores/parameter-store";
import { humanizeParamName } from "@neoboard/components/humanize-param-name";
import { isParamUnset } from "@/lib/parameter/is-param-unset";
import { formatParameterValue } from "@/lib/parameter/format-parameter-value";

const PARAM_REGEX = /\$param_(\w+)/g;

/**
 * Replaces `$param_xxx` tokens in a widget title with the current parameter values.
 * When a parameter is not set (missing, null, or undefined), the name is shown in words, in brackets (`[Gallery region]`), never the raw token. An optional one left empty reads its chip's word instead ("All", "Any time").
 * Uses `formatParameterValue` for consistent formatting (handles arrays, date ranges, etc.).
 */
export function interpolateTitle(
  title: string,
  parameters: Record<string, ParameterEntry>,
  labelOf: (name: string) => string = humanizeParamName,
  optional: ReadonlyMap<string, string> = useParameterStore.getState()
    .optionalNames,
): string {
  if (!title) return title;
  return title.replace(PARAM_REGEX, (_match, name: string) => {
    const entry = parameters[name];
    if (!entry || isParamUnset(entry.value)) {
      // An optional selector left empty is a value, not a wait (#2628).
      return optional.get(name) ?? `[${labelOf(name)}]`;
    }
    return formatParameterValue(entry.value);
  });
}
