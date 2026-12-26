"use client";

import { SlidersHorizontal } from "lucide-react";
import { Button, DatePickerParameter, Input } from "@neoboard/components";
import type { ValueType } from "@neoboard/connection";
import { typedValueProblem } from "@neoboard/connector-sdk/values";
import {
  sentValue,
  type FilterDraft,
  type Selector,
} from "@/lib/query-builder/build-state";
import { cn } from "@/lib/utils";
import { Choice } from "./choice";

export interface ValueBoxProps {
  /** The filter's number, for the controls' names. */
  readonly n: number;
  /** What the creator may type; absent: only a selector can be chosen. */
  readonly valueType: ValueType | undefined;
  readonly filter: FilterDraft;
  readonly fits: Selector[];
  readonly onSet: (next: FilterDraft, typing?: boolean) => void;
  /** The id of a line about the value, read out with its control. */
  readonly describedBy?: string;
}

const TRUTHS = [
  { value: "true", label: "True" },
  { value: "false", label: "False" },
];

/** The control a value of this type is typed or picked in. */
function ValueField({
  n,
  valueType,
  filter,
  onSet,
  describedBy,
}: Readonly<Omit<ValueBoxProps, "fits"> & { valueType: ValueType }>) {
  const name = `Filter ${n} value`;
  const value = filter.value ?? "";
  if (valueType === "boolean") {
    return (
      <Choice
        label={name}
        className="w-full"
        value={value}
        placeholder="True or false"
        describedBy={describedBy}
        options={TRUTHS}
        onChange={(v) => onSet({ ...filter, value: v })}
      />
    );
  }
  if (valueType === "date") {
    const labelId = `build-filter-${n}-value`;
    return (
      <>
        <span id={labelId} className="sr-only">
          {name}
        </span>
        <DatePickerParameter
          parameterName={labelId}
          labelledBy={labelId}
          describedBy={describedBy}
          className="w-full"
          value={value}
          onChange={(v) => onSet({ ...filter, value: v })}
        />
      </>
    );
  }
  const invalid =
    value !== "" &&
    typedValueProblem(valueType, sentValue(valueType, value)) !== undefined;
  return (
    <Input
      aria-label={name}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      placeholder={valueType === "number" ? "Type a number" : "Type a text"}
      value={value}
      onChange={(e) => onSet({ ...filter, value: e.target.value }, true)}
    />
  );
}

/**
 * What a filter compares with (#2837): one value field, with a button beside it
 * that switches the same field to the dashboard's selectors.
 */
export function ValueBox({
  n,
  valueType,
  filter,
  fits,
  onSet,
  describedBy,
}: ValueBoxProps) {
  const selecting = !valueType || !!filter.selector || !!filter.parameter;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div className="min-w-0 flex-1">
        {selecting ? (
          <Choice
            label={`Filter ${n} selector`}
            className="w-full"
            value={filter.parameter}
            placeholder="A selector"
            options={fits.map((s) => ({
              value: s.name,
              label: `Selector: ${s.title}`,
            }))}
            onChange={(v) =>
              onSet({ ...filter, parameter: v, value: undefined })
            }
          />
        ) : (
          <ValueField
            n={n}
            valueType={valueType}
            filter={filter}
            onSet={onSet}
            describedBy={describedBy}
          />
        )}
      </div>
      {valueType && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn("shrink-0", selecting && "bg-active")}
          aria-pressed={selecting}
          aria-label={`Filter ${n}: follow a selector`}
          title="Follow a selector"
          disabled={!selecting && fits.length === 0}
          onClick={() =>
            // Either a selector or a value: switching drops both.
            onSet({
              ...filter,
              parameter: "",
              value: undefined,
              selector: !selecting,
            })
          }
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      )}
    </div>
  );
}
