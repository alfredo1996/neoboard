"use client";

import * as React from "react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "lucide-react";
import {
  DayButton,
  DayPicker,
  defaultDateLib,
  getDefaultClassNames,
} from "react-day-picker";

import { cn } from "@/lib/utils";
import { yearMenuWindow } from "@/lib/date-utils";
import { Button, buttonVariants } from "@/components/ui/button";

type CalendarProps = React.ComponentProps<typeof DayPicker>;

/** The selected dates, in picking order. */
function selectedDates(props: CalendarProps): unknown[] {
  const { selected } = props as {
    selected?: Date | Date[] | { from?: Date; to?: Date };
  };
  if (selected instanceof Date) return [selected];
  if (Array.isArray(selected)) return selected;
  return selected ? [selected.from, selected.to] : [];
}

/** The dates the caller already shows or bounds with, in picking order. */
function shownDates(props: CalendarProps): unknown[] {
  const { month, defaultMonth, startMonth, endMonth } = props as {
    month?: Date;
    defaultMonth?: Date;
    startMonth?: Date;
    endMonth?: Date;
  };
  return [...selectedDates(props), month, defaultMonth, startMonth, endMonth];
}

// Module-level, so a re-render does not remount the calendar (and drop the
// focus of the menu the keyboard user just changed).
const CalendarRoot: NonNullable<
  React.ComponentProps<typeof DayPicker>["components"]
>["Root"] = ({ className, rootRef, ...props }) => (
  <div
    data-slot="calendar"
    ref={rootRef}
    className={cn(className)}
    {...props}
  />
);

// v3.4: `has-[:focus]:` (the v4 `has-focus:` shorthand + `shadow-xs` silently
// no-op under 3.4, leaving the dropdown with no keyboard-focus ring). Shared
// with the Month grid's year menu, so the two read as one chip.
export const DROPDOWN_ROOT_CLASS =
  "has-[:focus]:border-ring border-input shadow-sm has-[:focus]:ring-ring has-[:focus]:ring-2 relative rounded-md border";
export const DROPDOWN_CLASS = "bg-popover absolute inset-0 opacity-0";
export const DROPDOWN_LABEL_CLASS =
  "[&>svg]:text-muted-foreground flex h-8 items-center gap-1 rounded-md pl-2 pr-1 text-sm [&>svg]:size-3.5";

const CalendarChevron: NonNullable<
  React.ComponentProps<typeof DayPicker>["components"]
>["Chevron"] = ({ className, orientation, ...props }) => {
  if (orientation === "left") {
    return <ChevronLeftIcon className={cn("size-4", className)} {...props} />;
  }
  if (orientation === "right") {
    return <ChevronRightIcon className={cn("size-4", className)} {...props} />;
  }
  return <ChevronDownIcon className={cn("size-4", className)} {...props} />;
};

const CalendarWeekNumber: NonNullable<
  React.ComponentProps<typeof DayPicker>["components"]
>["WeekNumber"] = ({ children, ...props }) => (
  <td {...props}>
    <div className="flex size-[--cell-size] items-center justify-center text-center">
      {children}
    </div>
  </td>
);

/**
 * Themed react-day-picker month grid supporting single-date and range
 * selection, dropdown caption layouts, and week numbers.
 * When to use: date and date-range picking — e.g. a dashboard date-range
 * parameter widget filtering queries; usually inside a Popover.
 * When not to: freeform date entry where typing is faster — use Input with
 * validation; picking from a short fixed list of periods — use Select.
 */
function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "dropdown",
  buttonVariant = "ghost",
  formatters,
  components,
  ...props
}: React.ComponentProps<typeof DayPicker> & {
  buttonVariant?: React.ComponentProps<typeof Button>["variant"];
}) {
  const defaultClassNames = getDefaultClassNames();
  const {
    month: controlledMonth,
    defaultMonth,
    onMonthChange,
    ...rest
  } = props;
  // Opens on the stored date, not today, when the caller names no month.
  const firstValid = selectedDates(props).find(
    (d): d is Date => d instanceof Date && !Number.isNaN(d.getTime()),
  );
  // The wrapper holds the displayed month (uncontrolled callers) so the menu
  // window can always include it and navigation can stay inside it.
  const [held, setHeld] = React.useState<Date>(
    () => defaultMonth ?? firstValid ?? props.today ?? new Date(),
  );
  const shown = controlledMonth ?? held;
  const menus: { startMonth?: Date; endMonth?: Date } =
    captionLayout === "label"
      ? {}
      : yearMenuWindow([...shownDates(props), shown]);
  // The first month never sits so late that a multi-month view runs past the
  // last menu month (December of the last year).
  // ponytail: the window and the clamp use local-time Dates; a caller passing
  // DayPicker's `timeZone` needs zone-aware bounds through the dateLib.
  const startMonth = rest.startMonth ?? menus.startMonth;
  const endMonth = rest.endMonth ?? menus.endMonth;
  const last = endMonth;
  const n = props.numberOfMonths ?? 1;
  const latestFirst =
    last && new Date(last.getFullYear(), last.getMonth() - (n - 1), 1);
  const month = latestFirst && shown > latestFirst ? latestFirst : shown;

  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn(
        "bg-background group/calendar p-3 [--cell-size:2rem] [[data-slot=card-content]_&]:bg-transparent [[data-slot=popover-content]_&]:bg-transparent",
        // v3.4 arbitrary variant (the v4 `**:` universal variant no-ops here).
        String.raw`rtl:[&_.rdp-button\_next>svg]:rotate-180`,
        String.raw`rtl:[&_.rdp-button\_previous>svg]:rotate-180`,
        className,
      )}
      captionLayout={captionLayout}
      formatters={{
        formatMonthDropdown: (date, dateLib) =>
          (dateLib ?? defaultDateLib).format(date, "LLL"),
        ...formatters,
      }}
      classNames={{
        root: cn("w-fit", defaultClassNames.root),
        months: cn(
          "relative flex flex-col gap-4 md:flex-row",
          defaultClassNames.months,
        ),
        month: cn("flex w-full flex-col gap-4", defaultClassNames.month),
        nav: cn(
          "absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1",
          defaultClassNames.nav,
        ),
        button_previous: cn(
          buttonVariants({ variant: buttonVariant }),
          "h-[--cell-size] w-[--cell-size] select-none p-0 aria-disabled:opacity-50",
          defaultClassNames.button_previous,
        ),
        button_next: cn(
          buttonVariants({ variant: buttonVariant }),
          "h-[--cell-size] w-[--cell-size] select-none p-0 aria-disabled:opacity-50",
          defaultClassNames.button_next,
        ),
        month_caption: cn(
          "flex h-[--cell-size] w-full items-center justify-center px-[--cell-size]",
          defaultClassNames.month_caption,
        ),
        dropdowns: cn(
          "flex h-[--cell-size] w-full items-center justify-center gap-1.5 text-sm font-medium",
          defaultClassNames.dropdowns,
        ),
        dropdown_root: cn(DROPDOWN_ROOT_CLASS, defaultClassNames.dropdown_root),
        dropdown: cn(DROPDOWN_CLASS, defaultClassNames.dropdown),
        caption_label: cn(
          "select-none font-medium",
          captionLayout === "label" ? "text-sm" : DROPDOWN_LABEL_CLASS,
          defaultClassNames.caption_label,
        ),
        month_grid: "w-full",
        weekdays: cn("flex", defaultClassNames.weekdays),
        weekday: cn(
          "text-muted-foreground flex-1 select-none rounded-md text-[0.8rem] font-normal",
          defaultClassNames.weekday,
        ),
        week: cn("mt-2 flex w-full", defaultClassNames.week),
        week_number_header: cn(
          "w-[--cell-size] select-none",
          defaultClassNames.week_number_header,
        ),
        week_number: cn(
          "text-muted-foreground select-none text-[0.8rem]",
          defaultClassNames.week_number,
        ),
        day: cn(
          "group/day relative aspect-square h-full w-full select-none p-0 text-center [&:first-child[data-selected=true]_button]:rounded-l-md [&:last-child[data-selected=true]_button]:rounded-r-md",
          defaultClassNames.day,
        ),
        range_start: cn(
          "bg-accent rounded-l-md",
          defaultClassNames.range_start,
        ),
        range_middle: cn("rounded-none", defaultClassNames.range_middle),
        range_end: cn("bg-accent rounded-r-md", defaultClassNames.range_end),
        today: cn(
          "bg-accent text-accent-foreground rounded-md data-[selected=true]:rounded-none",
          defaultClassNames.today,
        ),
        outside: cn(
          "text-muted-foreground aria-selected:text-muted-foreground",
          defaultClassNames.outside,
        ),
        disabled: cn(
          "text-muted-foreground opacity-50",
          defaultClassNames.disabled,
        ),
        hidden: cn("invisible", defaultClassNames.hidden),
        ...classNames,
      }}
      components={{
        Root: CalendarRoot,
        Chevron: CalendarChevron,
        DayButton: CalendarDayButton,
        WeekNumber: CalendarWeekNumber,
        ...components,
      }}
      {...rest}
      startMonth={startMonth}
      endMonth={endMonth}
      month={month}
      onMonthChange={(m) => {
        setHeld(m);
        onMonthChange?.(m);
      }}
    />
  );
}

function CalendarDayButton({
  className,
  day,
  modifiers,
  ...props
}: React.ComponentProps<typeof DayButton>) {
  const defaultClassNames = getDefaultClassNames();

  const ref = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);

  return (
    <Button
      ref={ref}
      variant="ghost"
      size="default"
      data-day={day.date.toLocaleDateString()}
      data-selected-single={
        modifiers.selected &&
        !modifiers.range_start &&
        !modifiers.range_end &&
        !modifiers.range_middle
      }
      data-range-start={modifiers.range_start}
      data-range-end={modifiers.range_end}
      data-range-middle={modifiers.range_middle}
      className={cn(
        "data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground group-data-[focused=true]/day:border-ring group-data-[focused=true]/day:ring-ring px-0 flex aspect-square h-auto w-full min-w-[--cell-size] flex-col gap-1 font-normal leading-none data-[range-end=true]:rounded-md data-[range-middle=true]:rounded-none data-[range-start=true]:rounded-md group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:ring-2 [&>span]:text-xs [&>span]:opacity-70",
        defaultClassNames.day,
        className,
      )}
      {...props}
    />
  );
}

export { Calendar, CalendarDayButton };
