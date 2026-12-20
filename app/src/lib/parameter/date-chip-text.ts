import {
  dateWords,
  dayRangeLabel,
  formatDayText,
  formatPeriod,
  parseIsoDate,
  periodRangeLabel,
  type DateGranularity,
} from "@neoboard/components/date-utils";
import type { ParameterEntry } from "@/stores/parameter-store";

/** What an optional selector reads while empty: a date "Any time", the rest "All" (#2628). */
export function emptyChipWord(parameterType: unknown, locale?: string): string {
  const words = dateWords(locale);
  return typeof parameterType === "string" && parameterType.startsWith("date")
    ? words.anyTime
    : words.all;
}

/** A day as the field writes it; one that is no day (an old link) as given. */
function dayText(raw: string, locale: string | undefined): string {
  const date = parseIsoDate(raw);
  return date ? formatDayText(date, locale) : raw;
}

function singleDateText(
  value: string,
  granularity: DateGranularity,
  locale: string | undefined,
): string {
  return granularity === "day"
    ? dayText(value, locale)
    : formatPeriod(value, granularity, locale);
}

/** A range as the field writes it; one bound reads "from <bound>" or "until <bound>". */
function rangeText(
  lo: string,
  hi: string,
  granularity: DateGranularity,
  locale: string | undefined,
): string | undefined {
  if (!lo && !hi) return undefined;
  const label = (a: string, b: string) =>
    granularity === "day"
      ? dayRangeLabel(a, b, locale)
      : periodRangeLabel(a, b, granularity, locale);
  if (lo && hi) return label(lo, hi);
  return lo ? `from ${label(lo, "")}` : `until ${label("", hi)}`;
}

/**
 * A date selector's chip text, written the way its field writes it: the
 * dashboard locale, at the selector's granularity (#2628). Undefined for
 * anything that is not a single date or a date range, or has no value.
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
    return singleDateText(value, granularity, locale);
  }
  if (entry.type !== "date-range" || typeof value !== "object" || !value) {
    return undefined;
  }
  const { from, to } = value as { from?: unknown; to?: unknown };
  return rangeText(
    typeof from === "string" ? from : "",
    typeof to === "string" ? to : "",
    granularity,
    locale,
  );
}
