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
  dateWords,
  dayRangeLabel,
  periodRangeLabel,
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
    key: "today" as const,
    getValue: (): { from: Date; to: Date } => {
      const today = new Date();
      return { from: today, to: today };
    },
  },
  {
    key: "last_7_days" as const,
    getValue: () => ({ from: subDays(new Date(), 6), to: new Date() }),
  },
  {
    key: "last_30_days" as const,
    getValue: () => ({ from: subDays(new Date(), 29), to: new Date() }),
  },
  {
    key: "this_month" as const,
    getValue: () => ({
      from: startOfMonth(new Date()),
      to: endOfMonth(new Date()),
    }),
  },
  {
    key: "this_year" as const,
    getValue: () => ({
      from: startOfYear(new Date()),
      to: endOfYear(new Date()),
    }),
  },
];

const toIso = formatIsoDate;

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
  const [open, setOpen] = React.useState(false);
  const labelId = labelledBy ?? `param-daterange-label-${parameterName}`;
  const clearId = React.useId();
  const { name, nameProps } = useTitledName(parameterName, labelledBy, labelId);

  const fromDate = parseIsoDate(from);
  const toDate = parseIsoDate(to);
  const rangeValue: DateRange | undefined =
    fromDate || toDate ? { from: fromDate, to: toDate } : undefined;

  const hasValue = !!(from || to);

  // #2652: the first click only starts a range (the library would hand back a
  // one-day range at once); the second completes it and writes both bounds.
  const [anchor, setAnchor] = React.useState<Date | undefined>();
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    setAnchor(undefined);
  };
  const handleDayClick = (day: Date) => {
    if (!anchor) {
      setAnchor(day);
      return;
    }
    const [a, b] = day < anchor ? [day, anchor] : [anchor, day];
    onChange(toIso(a), toIso(b));
    handleOpenChange(false);
  };

  // A Month or Year range is two clicks on one grid: From, then To. The step
  // is read off the value, so a clear or a link from outside resets it.
  const handlePeriod = (v: string) => {
    if (!from || to) {
      onChange(v, "");
      return;
    }
    // The strings sort in time order, so a To before the From swaps them.
    if (v < from) onChange(v, from);
    else onChange(from, v);
    setOpen(false);
  };

  const handleWhole = (v: string) => {
    onChange(v, v);
    setOpen(false);
  };

  const handlePreset = (preset: (typeof DATE_PRESETS)[0]) => {
    const { from: pFrom, to: pTo } = preset.getValue();
    onChange(toIso(pFrom), toIso(pTo));
    handleOpenChange(false);
  };

  const rangeLabel = isDay
    ? dayRangeLabel(from, to, locale)
    : periodRangeLabel(from, to, granularity, locale);

  return (
    <div className={cn("space-y-1.5", className)}>
      {!labelledBy && <ParamLabel parameterName={parameterName} id={labelId} />}
      <div className="relative flex items-center">
        <Popover open={open} onOpenChange={handleOpenChange}>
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
          <PopoverContent className="w-auto p-0" align="start" {...nameProps}>
            {isDay ? (
              <div className="flex">
                <div className="flex flex-col gap-1 border-r p-2">
                  {DATE_PRESETS.map((preset) => (
                    <Button
                      key={preset.key}
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="w-full justify-start text-sm"
                      onClick={() => handlePreset(preset)}
                    >
                      {dateWords(locale).presets[preset.key]}
                    </Button>
                  ))}
                </div>
                <Calendar
                  autoFocus
                  mode="range"
                  defaultMonth={fromDate}
                  selected={anchor ? { from: anchor } : rangeValue}
                  // onSelect keeps the calendar controlled, so `selected` is honoured
                  onSelect={(_range, day) => handleDayClick(day)}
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
