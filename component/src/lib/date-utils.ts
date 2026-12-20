import { format } from "date-fns";

/**
 * Parse a "YYYY-MM-DD" string into a Date in local time.
 * Returns undefined if the string is empty, malformed, or produces an invalid date.
 */
export function parseIsoDate(value: string): Date | undefined {
  if (!value) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  // Reject overflow dates (e.g. 2024-02-30 → Mar 1): the Date constructor rolls
  // them over silently and getTime() is not NaN, so verify the fields survived.
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return undefined;
  }
  return date;
}

/**
 * Format a Date as "YYYY-MM-DD" using local time.
 * Avoids UTC midnight shift that Date.toISOString() can cause in west-of-UTC timezones.
 */
export function formatIsoDate(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export type DateGranularity = "day" | "month" | "year";

const PERIOD = /^(\d{4})(?:-(\d{2}))?$/;

/** `YYYY` or `YYYY-MM` split into numbers (month 1-12); undefined for any other shape. */
export function parsePeriod(
  value: string,
): { year: number; month?: number } | undefined {
  const m = PERIOD.exec(value);
  if (!m) return undefined;
  const month = m[2] === undefined ? undefined : Number(m[2]);
  if (month !== undefined && (month < 1 || month > 12)) return undefined;
  return { year: Number(m[1]), month };
}

/** The value a Month or Year pick writes: `YYYY`, or `YYYY-MM` for a month (1-12). */
export function periodValue(year: number, month?: number): string {
  const y = String(year).padStart(4, "0");
  return month === undefined ? y : `${y}-${String(month).padStart(2, "0")}`;
}

/** The month's name in the dashboard locale (English US when none). */
export function monthName(
  month: number,
  style: "long" | "short",
  locale?: string,
  year?: number,
): string {
  return new Intl.DateTimeFormat(locale ?? "en-US", {
    month: style,
    year: year === undefined ? undefined : "numeric",
  }).format(new Date(year ?? 2000, month - 1, 1));
}

/**
 * Text of a Month or Year value in the dashboard locale. A value of any other
 * shape (an old link, #2159) is returned as given. "long" is the single
 * field's text, "short" the range's.
 */
export function formatPeriod(
  value: string,
  granularity: DateGranularity,
  locale?: string,
  style: "long" | "short" = "long",
): string {
  const p = parsePeriod(value);
  if (!p) return value;
  if (p.month === undefined) return String(p.year);
  if (granularity === "year") return value;
  return monthName(p.month, style, locale, p.year);
}

/** A day's text: the historic "Mar 15, 2019" without a locale, `Intl` with one. */
export function formatDayText(date: Date, locale?: string): string {
  return locale
    ? new Intl.DateTimeFormat(locale, {
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(date)
    : format(date, "MMM d, yyyy");
}

export const YEARS_BACK = 30;
export const YEARS_AHEAD = 5;

/**
 * Month/year menu window: YEARS_BACK before to YEARS_AHEAD after today,
 * widened to every valid Date in `dates` so a stored value stays reachable.
 * Both ends are whole years (January to December).
 */
export function yearMenuWindow(
  dates: readonly unknown[],
  today = new Date(),
): { startMonth: Date; endMonth: Date } {
  const year = today.getFullYear();
  const years = [year - YEARS_BACK, year + YEARS_AHEAD];
  for (const d of dates) {
    if (d instanceof Date && !Number.isNaN(d.getTime())) {
      years.push(d.getFullYear());
    }
  }
  return {
    startMonth: new Date(Math.min(...years), 0, 1),
    endMonth: new Date(Math.max(...years), 11, 1),
  };
}

/** The date selectors' own words (#2668), picked by the locale's language. */
export type DatePresetKey =
  | "today"
  | "yesterday"
  | "last_7_days"
  | "last_30_days"
  | "this_month"
  | "this_year";
interface DateWords {
  presets: Record<DatePresetKey, string>;
  anyTime: string;
  all: string;
  pickDate: string;
  pickRange: string;
  allOf: (year: string) => string;
}
const ENGLISH_WORDS: DateWords = {
  presets: {
    today: "Today",
    yesterday: "Yesterday",
    last_7_days: "Last 7 days",
    last_30_days: "Last 30 days",
    this_month: "This month",
    this_year: "This year",
  },
  anyTime: "Any time",
  all: "All",
  pickDate: "Pick a date…",
  pickRange: "Pick a date range…",
  allOf: (year) => `All of ${year}`,
};
// ponytail: one row per language; add a row when a dashboard asks for it.
const WORDS_BY_LANGUAGE: Record<string, DateWords> = {
  it: {
    presets: {
      today: "Oggi",
      yesterday: "Ieri",
      last_7_days: "Ultimi 7 giorni",
      last_30_days: "Ultimi 30 giorni",
      this_month: "Questo mese",
      this_year: "Quest'anno",
    },
    anyTime: "Qualsiasi data",
    all: "Tutti",
    pickDate: "Scegli una data…",
    pickRange: "Scegli un intervallo…",
    allOf: (year) => `Tutto il ${year}`,
  },
};

export function dateWords(locale: string | undefined): DateWords {
  const language = locale?.split("-")[0].toLowerCase() ?? "";
  // Own keys only: "constructor" or "__proto__" must not reach Object's.
  return Object.hasOwn(WORDS_BY_LANGUAGE, language)
    ? WORDS_BY_LANGUAGE[language]
    : ENGLISH_WORDS;
}

/** The field's own text for a range, shared with the filter bar chips (#2628). */
// A bound that is no day (an old shape from a link) is shown as given (#2159).
function dayBound(raw: string, locale: string | undefined): string {
  const date = parseIsoDate(raw);
  return date ? formatDayText(date, locale) : raw;
}

export function dayRangeLabel(
  from: string,
  to: string,
  locale: string | undefined,
): string {
  if (!from) return to ? dayBound(to, locale) : dateWords(locale).pickRange;
  const start = dayBound(from, locale);
  return to ? `${start} – ${dayBound(to, locale)}` : start;
}

export function periodRangeLabel(
  from: string,
  to: string,
  granularity: DateGranularity,
  locale: string | undefined,
): string {
  if (!from)
    return to
      ? formatPeriod(to, granularity, locale, "short")
      : dateWords(locale).pickRange;
  const start = formatPeriod(from, granularity, locale, "short");
  if (!to || to === from) return start;
  return `${start} – ${formatPeriod(to, granularity, locale, "short")}`;
}
