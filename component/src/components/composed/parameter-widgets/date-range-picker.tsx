"use client";

import * as React from "react";
import {
  subDays,
  startOfMonth,
  endOfMonth,
  startOfYear,
  endOfYear,
} from "date-fns";
import { Calendar as CalendarIcon, X } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { ParamLabel, useTitledName } from "./param-label";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  invalidControlClasses,
  pickerTriggerClasses,
} from "@/components/ui/control-sizes";
import { cn } from "@/lib/utils";
import { qualifiedName, type ExternalLabelProps } from "./external-label";
import {
  parseIsoDate,
  formatIsoDate,
  formatDayText,
  formatPeriod,
  type DateGranularity,
} from "../../../lib/date-utils";
import { useFormatLocale } from "../../../lib/format-locale";
import { PeriodGrid, dayPickerLocale } from "./period-grid";

export interface DateRangeParameterProps extends ExternalLabelProps {
  parameterName: string;
  /** ISO date string (YYYY-MM-DD) for the start of the range */
  from: string;
  /** ISO date string (YYYY-MM-DD) for the end of the range */
  to: string;
  /** Called when either bound changes. Empty strings mean no selection. */
  onChange: (from: string, to: string) => void;
  className?: string;
  /** Day (default), Month (YYYY-MM or a bare YYYY) or Year (YYYY) bounds. */
  granularity?: DateGranularity;
}

const DATE_PRESETS = [
  {
    label: "Today",
    getValue: (): { from: Date; to: Date } => {
      const today = new Date();
      return { from: today, to: today };
    },
  },
  {
    label: "Last 7 days",
    getValue: () => ({ from: subDays(new Date(), 6), to: new Date() }),
  },
  {
    label: "Last 30 days",
    getValue: () => ({ from: subDays(new Date(), 29), to: new Date() }),
  },
  {
    label: "This month",
    getValue: () => ({
      from: startOfMonth(new Date()),
      to: endOfMonth(new Date()),
    }),
  },
  {
    label: "This year",
    getValue: () => ({
      from: startOfYear(new Date()),
      to: endOfYear(new Date()),
    }),
  },
];

const toIso = formatIsoDate;

const PLACEHOLDER = "Pick a date range…";

function dayRangeLabel(
  fromDate: Date | undefined,
  toDate: Date | undefined,
  locale: string | undefined,
): string {
  if (!fromDate) return PLACEHOLDER;
  const start = formatDayText(fromDate, locale);
  return toDate ? `${start} – ${formatDayText(toDate, locale)}` : start;
}

function periodRangeLabel(
  from: string,
  to: string,
  granularity: DateGranularity,
  locale: string | undefined,
): string {
  if (!from) return PLACEHOLDER;
  const start = formatPeriod(from, granularity, locale, "short");
  if (!to || to === from) return start;
  return `${start} – ${formatPeriod(to, granularity, locale, "short")}`;
}

/**
 * Date range picker parameter widget.
 * Sets two ISO date string parameters: {parameterName}_from and {parameterName}_to.
 * Pure presentational — calls onChange with (from, to) ISO strings.
 */
function DateRangeParameter({
  parameterName,
  from,
  to,
  onChange,
  className,
  labelledBy,
  id,
  describedBy,
  invalid,
  granularity = "day",
}: DateRangeParameterProps) {
  const locale = useFormatLocale();
  const isDay = granularity === "day";
  // A Month or Year range is two clicks on one grid: From, then To.
  const [pendingFrom, setPendingFrom] = React.useState<string>();
  const [open, setOpen] = React.useState(false);
  const labelId = labelledBy ?? `param-daterange-label-${parameterName}`;
  const clearId = React.useId();
  const { name, nameProps } = useTitledName(parameterName, labelledBy, labelId);

  const fromDate = parseIsoDate(from);
  const toDate = parseIsoDate(to);
  const rangeValue: DateRange | undefined =
    fromDate || toDate ? { from: fromDate, to: toDate } : undefined;

  const hasValue = !!(from || to);

  const handleCalendarSelect = (range: DateRange | undefined) => {
    const newFrom = range?.from ? toIso(range.from) : "";
    const newTo = range?.to ? toIso(range.to) : "";
    onChange(newFrom, newTo);
    if (range?.from && range?.to) setOpen(false);
  };

  const handlePeriod = (v: string) => {
    if (pendingFrom === undefined) {
      onChange(v, "");
      setPendingFrom(v);
      return;
    }
    // The strings sort in time order, so a To before the From swaps them.
    if (v < pendingFrom) onChange(v, pendingFrom);
    else onChange(pendingFrom, v);
    setPendingFrom(undefined);
    setOpen(false);
  };

  const handleWhole = (v: string) => {
    onChange(v, v);
    setPendingFrom(undefined);
    setOpen(false);
  };

  const handlePreset = (preset: (typeof DATE_PRESETS)[0]) => {
    const { from: pFrom, to: pTo } = preset.getValue();
    onChange(toIso(pFrom), toIso(pTo));
    setOpen(false);
  };

  const rangeLabel = isDay
    ? dayRangeLabel(fromDate, toDate, locale)
    : periodRangeLabel(from, to, granularity, locale);

  return (
    <div className={cn("space-y-1.5", className)}>
      {!labelledBy && <ParamLabel parameterName={parameterName} id={labelId} />}
      <div className="relative flex items-center">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              id={id}
              variant="secondary"
              {...nameProps}
              aria-describedby={describedBy}
              aria-invalid={invalid || undefined}
              className={cn(
                pickerTriggerClasses,
                invalidControlClasses,
                "min-w-0 justify-start text-left",
                hasValue && "pr-9",
                !hasValue && "text-muted-foreground",
              )}
            >
              <CalendarIcon className="mr-2 h-4 w-4 shrink-0" />
              <span className="truncate">{rangeLabel}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent
            className="w-auto p-0"
            align="start"
            aria-label={name}
          >
            {isDay ? (
              <div className="flex">
                <div className="border-r p-2 space-y-1">
                  {DATE_PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="w-full justify-start text-sm"
                      onClick={() => handlePreset(preset)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <Calendar
                  autoFocus
                  mode="range"
                  defaultMonth={fromDate}
                  selected={rangeValue}
                  onSelect={handleCalendarSelect}
                  locale={dayPickerLocale(locale)}
                  numberOfMonths={2}
                />
              </div>
            ) : (
              <PeriodGrid
                granularity={granularity}
                selected={[from, to].filter(Boolean)}
                locale={locale}
                onPick={handlePeriod}
                onPickWhole={handleWhole}
              />
            )}
          </PopoverContent>
        </Popover>
        {hasValue && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute right-1 h-6 w-6 text-muted-foreground hover:text-foreground"
            onClick={() => onChange("", "")}
            {...qualifiedName(labelledBy, clearId, `Clear ${name}`, true)}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
        {labelledBy && (
          <span id={clearId} hidden>
            Clear
          </span>
        )}
      </div>
    </div>
  );
}

export { DateRangeParameter };
