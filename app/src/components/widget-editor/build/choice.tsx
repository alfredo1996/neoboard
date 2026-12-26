"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoboard/components";
import { cn } from "@/lib/utils";

export interface ChoiceOption {
  readonly value: string;
  readonly label: string;
}

export interface ChoiceProps {
  /** The accessible name: every list in the Build window has one. */
  readonly label: string;
  readonly value: string;
  readonly options: readonly ChoiceOption[];
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  /** The id of a line that says something about the value. */
  readonly describedBy?: string;
}

/** One labelled list, reachable and operable by keyboard (#2664, S6). */
export function Choice({
  label,
  value,
  options,
  onChange,
  placeholder = "Choose…",
  className,
  disabled,
  describedBy,
}: ChoiceProps) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        aria-label={label}
        aria-describedby={describedBy}
        className={cn("w-auto", className)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
