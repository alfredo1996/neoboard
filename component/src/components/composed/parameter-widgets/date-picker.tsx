"use client";

import * as React from "react";
import { Calendar as CalendarIcon, X } from "lucide-react";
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
  dateWords,
} from "../../../lib/date-utils";
import { useFormatLocale } from "../../../lib/format-locale";
import { PeriodGrid, dayPickerLocale } from "./period-grid";

export interface DatePickerParameterProps extends ExternalLabelProps {
  parameterName: string;
  /** ISO date string (YYYY-MM-DD) or empty string for no selection */
  value: string;
  onChange: (value: string) => void;
  className?: string;
  /**
   * Day (default) writes YYYY-MM-DD, Month YYYY-MM or a bare YYYY, Year YYYY.
   * The string is written as picked; the query decides what it means.
   */
  granularity?: DateGranularity;
}

/**
 * Single-date picker for a parameter widget.
 * The value is an ISO date string (YYYY-MM-DD).
 * Pure presentational — calls onChange with the new ISO string.
 */
function DatePickerParameter({
  parameterName,
  value,
  onChange,
  className,
  labelledBy,
  id,
  describedBy,
  invalid,
  granularity = "day",
}: DatePickerParameterProps) {
  const locale = useFormatLocale();
  const [open, setOpen] = React.useState(false);
  const labelId = labelledBy ?? `param-date-label-${parameterName}`;
  const clearId = React.useId();
  const { name, nameProps } = useTitledName(parameterName, labelledBy, labelId);

  const selected = parseIsoDate(value);
  const isDay = granularity === "day";
  const text = isDay
    ? (selected && formatDayText(selected, locale)) || value // old shape: as given
    : value && formatPeriod(value, granularity, locale);

  const handleSelect = (date: Date | undefined) => {
    onChange(date ? formatIsoDate(date) : "");
    setOpen(false);
  };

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
                value && "pr-9",
                !text && "text-muted-foreground",
              )}
            >
              <CalendarIcon className="mr-2 h-4 w-4 shrink-0" />
              <span className="truncate">
                {text || dateWords(locale).pickDate}
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start" {...nameProps}>
            {isDay ? (
              <Calendar
                mode="single"
                selected={selected}
                onSelect={handleSelect}
                locale={dayPickerLocale(locale)}
                autoFocus
              />
            ) : (
              <PeriodGrid
                granularity={granularity}
                selected={value ? [value] : []}
                locale={locale}
                onPick={(v) => {
                  onChange(v);
                  setOpen(false);
                }}
              />
            )}
          </PopoverContent>
        </Popover>
        {value && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute right-1 h-6 w-6 text-muted-foreground hover:text-foreground"
            onClick={() => onChange("")}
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

export { DatePickerParameter };
