"use client";

import * as React from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { Locale } from "date-fns";
import { de } from "date-fns/locale/de";
import { enGB } from "date-fns/locale/en-GB";
import { es } from "date-fns/locale/es";
import { fr } from "date-fns/locale/fr";
import { it } from "date-fns/locale/it";
import { Button } from "@/components/ui/button";
import {
  DROPDOWN_CLASS,
  DROPDOWN_LABEL_CLASS,
  DROPDOWN_ROOT_CLASS,
} from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import {
  monthName,
  parsePeriod,
  periodValue,
  yearMenuWindow,
  type DateGranularity,
  dateWords,
} from "../../../lib/date-utils";

// ponytail: covers the dashboard's Numbers and dates select (en-US, en-GB,
// it-IT, de-DE, fr-FR, es-ES); a stored or imported tag outside it (pt-BR)
// shows English weekday and month names in the Day calendar. Add the date-fns
// locale here when the select offers the language.
const DAY_PICKER_LOCALES: Record<string, Locale> = {
  "en-GB": enGB,
  it,
  de,
  fr,
  es,
};

/**
 * The date-fns locale for a dashboard locale tag: the tag itself, else its
 * language ("de-AT" reads German); undefined (English US) otherwise.
 */
export function dayPickerLocale(tag: string | undefined): Locale | undefined {
  if (!tag) return undefined;
  return DAY_PICKER_LOCALES[tag] ?? DAY_PICKER_LOCALES[tag.split("-")[0]];
}

const YEARS_PER_PAGE = 12;
const cellClasses = "h-9 w-full justify-center px-0 font-normal";

/** The ordinal of a bound, for the in-between highlight: bare years span the year. */
function ordinal(value: string, end: boolean): number | undefined {
  const p = parsePeriod(value);
  if (!p) return undefined;
  return p.year * 12 + (p.month ?? (end ? 12 : 1)) - 1;
}

type CellState = "selected" | "between" | "idle";

/** Whether a cell is a picked bound, between the bounds (a bare year spans its months), or neither. */
function cellState(selected: readonly string[], v: string): CellState {
  if (selected.includes(v)) return "selected";
  const lo = ordinal(selected[0] ?? "", false);
  const hi = ordinal(selected.at(-1) ?? "", true);
  const o = ordinal(v, false);
  const between =
    lo !== undefined &&
    hi !== undefined &&
    o !== undefined &&
    o >= lo &&
    o <= hi;
  return between ? "between" : "idle";
}

// Each fill names its hover too, or the ghost Button's `hover:bg-active` takes
// its place under the pointer and leaves the text unreadable (#2787).
const STATE_CLASSES: Record<CellState, string | undefined> = {
  selected:
    "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground",
  between:
    "bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground",
  idle: undefined,
};

function PeriodCell({
  label,
  text,
  state,
  onClick,
}: Readonly<{
  label: string;
  text: string;
  state: CellState;
  onClick: () => void;
}>) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={label}
      aria-pressed={state === "selected"}
      data-state={state}
      className={cn(cellClasses, STATE_CLASSES[state])}
      onClick={onClick}
    >
      {text}
    </Button>
  );
}

interface PeriodGridProps {
  granularity: Exclude<DateGranularity, "day">;
  /** The stored value, or the From and To of a range. */
  selected: readonly string[];
  locale?: string;
  onPick: (value: string) => void;
  /** "All of 2019": a range sets both bounds to it. Defaults to `onPick`. */
  onPickWhole?: (value: string) => void;
}

/**
 * Month grid (one year per page) or Year grid (twelve years per page) for the
 * date selectors. Writes `YYYY-MM`, or a bare `YYYY` ("All of 2019" and Year).
 */
export function PeriodGrid({
  granularity,
  selected,
  locale,
  onPick,
  onPickWhole = onPick,
}: Readonly<PeriodGridProps>) {
  const years = React.useMemo(() => {
    const dates = selected.map((v) => {
      const p = parsePeriod(v);
      return p ? new Date(p.year, 0, 1) : undefined;
    });
    const { startMonth, endMonth } = yearMenuWindow(dates);
    const first = startMonth.getFullYear();
    return Array.from(
      { length: endMonth.getFullYear() - first + 1 },
      (_, i) => first + i,
    );
  }, [selected]);
  const anchor =
    selected.map((v) => parsePeriod(v)?.year).find((y) => y !== undefined) ??
    new Date().getFullYear();
  const [year, setYear] = React.useState(anchor);
  const [pageStart, setPageStart] = React.useState(
    () =>
      years[0] +
      Math.floor((anchor - years[0]) / YEARS_PER_PAGE) * YEARS_PER_PAGE,
  );
  // The first shown year is absolute, so a window that shrinks under a pick
  // keeps the same twelve years; clamped so it never leaves an empty grid.
  const lastYear = years[years.length - 1];
  const start = Math.min(Math.max(pageStart, years[0]), lastYear);
  const cell = (v: string, label: string, text: string) => (
    <PeriodCell
      key={v}
      label={label}
      text={text}
      state={cellState(selected, v)}
      onClick={() => onPick(v)}
    />
  );

  if (granularity === "year") {
    const shown = years.filter((y) => y >= start && y < start + YEARS_PER_PAGE);
    return (
      <div className="w-[15.5rem] p-3" data-slot="period-grid">
        <div className="mb-2 flex items-center justify-between">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Previous years"
            disabled={start <= years[0]}
            onClick={() =>
              setPageStart(Math.max(start - YEARS_PER_PAGE, years[0]))
            }
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="text-sm font-medium">
            {shown[0]} – {shown[shown.length - 1]}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Next years"
            disabled={start + YEARS_PER_PAGE > lastYear}
            onClick={() => setPageStart(start + YEARS_PER_PAGE)}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {shown.map((y) => cell(periodValue(y), String(y), String(y)))}
        </div>
      </div>
    );
  }

  const index = years.indexOf(year);
  return (
    <div className="w-[15.5rem] p-3" data-slot="period-grid">
      <div className="mb-2 flex items-center justify-between">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Previous year"
          disabled={index <= 0}
          onClick={() => setYear(years[index - 1])}
        >
          <ChevronLeft className="size-4" />
        </Button>
        <span className={DROPDOWN_ROOT_CLASS}>
          <select
            aria-label="Choose the year"
            className={DROPDOWN_CLASS}
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <span aria-hidden="true" className={DROPDOWN_LABEL_CLASS}>
            {year}
            <ChevronDown />
          </span>
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Next year"
          disabled={index >= years.length - 1}
          onClick={() => setYear(years[index + 1])}
        >
          <ChevronRight className="size-4" />
        </Button>
      </div>
      <Button
        type="button"
        variant="ghost"
        aria-pressed={selected.includes(periodValue(year))}
        className={cn(
          "mb-2 h-8 w-full border border-dashed border-input font-normal",
          selected.includes(periodValue(year)) && [
            "border-0",
            STATE_CLASSES.selected,
          ],
        )}
        onClick={() => onPickWhole(periodValue(year))}
      >
        {dateWords(locale).allOf(String(year))}
      </Button>
      <div className="grid grid-cols-3 gap-1.5">
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) =>
          cell(
            periodValue(year, m),
            monthName(m, "long", locale, year),
            monthName(m, "short", locale),
          ),
        )}
      </div>
    </div>
  );
}
