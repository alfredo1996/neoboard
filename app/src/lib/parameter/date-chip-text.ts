import {
  dayRangeLabel,
  formatDayText,
  formatPeriod,
  parseIsoDate,
  periodRangeLabel,
  type DateGranularity,
} from "@neoboard/components/date-utils";
import type { ParameterEntry } from "@/stores/parameter-store";

/** A day bound as the field writes it; one that is no day (an old link) as given. */
function bound(
  raw: string,
  granularity: DateGranularity,
  locale: string | undefined,
): string {
  if (granularity !== "day")
    return formatPeriod(raw, granularity, locale, "short");
  const date = parseIsoDate(raw);
  return date ? formatDayText(date, locale) : raw;
}

/**
 * A date selector's chip text, written the way its field writes it: the
 * dashboard locale, at the selector's granularity (#2628). A range with one
 * bound reads "from <bound>" or "until <bound>". Undefined for anything that
 * is not a single date or a date range, or has no value.
 */
export function dateChipText(
  entry: ParameterEntry,
  granularityOption: unknown,
  locale: string | undefined,
): string | undefined {
  const granularity: DateGranularity =
    granularityOption === "month" || granularityOption === "year"
      ? granularityOption
      : "day";
  const { value } = entry;
  if (entry.type === "date" && typeof value === "string" && value) {
    if (granularity === "day") return bound(value, granularity, locale);
    return formatPeriod(value, granularity, locale);
  }
  if (entry.type !== "date-range" || typeof value !== "object" || !value) {
    return undefined;
  }
  const { from, to } = value as { from?: unknown; to?: unknown };
  const lo = typeof from === "string" ? from : "";
  const hi = typeof to === "string" ? to : "";
  if (!lo && !hi) return undefined;
  const label = (a: string, b: string) =>
    granularity === "day"
      ? dayRangeLabel(a, b, locale)
      : periodRangeLabel(a, b, granularity, locale);
  if (lo && hi) return label(lo, hi);
  return lo ? `from ${label(lo, "")}` : `until ${label("", hi)}`;
}
