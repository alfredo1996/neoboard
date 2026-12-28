import * as React from "react";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ChoiceChip {
  value: string;
  label: string;
  icon: LucideIcon;
}

export interface ChoiceChipsProps {
  /** Shown before the chips; names the radio group. */
  readonly label: string;
  readonly options: readonly ChoiceChip[];
  /** The selected chip; none is marked when it is not in the list. */
  readonly value: string;
  /** Also called for the chip already selected: picking it is a choice. */
  readonly onChange?: (value: string) => void;
  readonly className?: string;
}

/**
 * A short row of named chips with an icon, one of them selected (#2847).
 * Renders nothing for an empty list, and wraps when narrow.
 * When to use: a few suggestions the author can switch between.
 * When not to: the full list of choices — use Combobox.
 */
export function ChoiceChips({
  label,
  options,
  value,
  onChange,
  className,
}: ChoiceChipsProps) {
  const labelId = React.useId();
  if (options.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <span id={labelId} className="text-xs text-muted-foreground">
        {label}
      </span>
      <RadioGroupPrimitive.Root
        aria-labelledby={labelId}
        value={value}
        className="flex flex-wrap gap-2"
      >
        {options.map(({ value: option, label: name, icon: Icon }) => (
          <RadioGroupPrimitive.Item
            key={option}
            value={option}
            // onClick, not onValueChange: it also fires for the selected chip,
            // and Radix clicks the chip an arrow key moves to.
            onClick={() => onChange?.(option)}
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-sm border border-input bg-card px-3 text-[13px] font-medium text-foreground-2 transition-[color,background-color,border-color] [transition-duration:var(--duration-fast)] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[state=checked]:border-ring data-[state=checked]:text-foreground data-[state=checked]:ring-1 data-[state=checked]:ring-ring data-[state=checked]:focus-visible:ring-2"
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {name}
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
    </div>
  );
}
