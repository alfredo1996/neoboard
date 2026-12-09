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

export const YEARS_BACK = 30;
export const YEARS_AHEAD = 5;

/**
 * Month/year menu window: YEARS_BACK before to YEARS_AHEAD after today,
 * widened to every valid Date in `dates` so a stored value stays reachable.
 * The end leaves room for `numberOfMonths` so a multi-month view can still
 * show all of its months from the last menu year.
 */
export function yearMenuWindow(
  dates: readonly unknown[],
  numberOfMonths = 1,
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
    endMonth: new Date(Math.max(...years), 11 + numberOfMonths - 1, 1),
  };
}
