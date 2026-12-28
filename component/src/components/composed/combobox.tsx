"use client";

import * as React from "react";
import { Check, ChevronsUpDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  filterOnLabel,
  HighlightMatch,
  toCmdkValue,
} from "@/components/ui/command";
import {
  invalidControlClasses,
  pickerTriggerClasses,
} from "@/components/ui/control-sizes";
import { useFieldControl } from "@/components/ui/field";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export interface ComboboxOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Muted text at the row's right edge (e.g. what kind of thing it is); searchable. */
  hint?: string;
  /** Optional icon rendered before the label */
  icon?: React.ComponentType<{ className?: string }>;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  value?: string;
  onChange?: (value: string) => void;
  /** The shown value was picked again: `onChange` stays quiet (#2326). */
  onReselect?: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
  disabled?: boolean;
  id?: string;
  /** Names the control when no visible label points at it (the editor header, #2388). */
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: React.AriaAttributes["aria-invalid"];
}

function Combobox({
  options,
  value,
  onChange,
  onReselect,
  placeholder = "Select option...",
  searchPlaceholder = "Search...",
  emptyText = "No option found.",
  className,
  disabled,
  ...fieldProps
}: ComboboxProps) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const controlProps = useFieldControl(fieldProps);

  const selectedOption = options.find((opt) => opt.value === value);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="secondary"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          {...controlProps}
          className={cn(
            pickerTriggerClasses,
            invalidControlClasses,
            "w-[200px]",
            className,
          )}
        >
          {selectedOption ? (
            <span className="flex min-w-0 items-center gap-2">
              {selectedOption.icon && (
                <selectedOption.icon className="h-4 w-4 shrink-0 opacity-70" />
              )}
              <span className="min-w-0 truncate">{selectedOption.label}</span>
            </span>
          ) : (
            <span className="min-w-0 truncate">{placeholder}</span>
          )}
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="p-0"
        style={{ width: "var(--radix-popover-trigger-width)" }}
      >
        <Command filter={filterOnLabel} label={searchPlaceholder}>
          <CommandInput
            placeholder={searchPlaceholder}
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  // Filter on the label so typing the connection name (not the
                  // UUID) finds the item; value stays unique (#1411).
                  value={toCmdkValue(option.value)}
                  keywords={
                    option.hint ? [option.label, option.hint] : [option.label]
                  }
                  disabled={option.disabled}
                  onSelect={() => {
                    // Re-selecting the shown value keeps it (#2326).
                    if (option.value === value) onReselect?.(option.value);
                    else onChange?.(option.value);
                    setOpen(false);
                    setSearch("");
                  }}
                >
                  <Check
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      value === option.value ? "opacity-100" : "opacity-0",
                    )}
                  />
                  {option.icon && (
                    <option.icon className="h-4 w-4 shrink-0 opacity-70" />
                  )}
                  <span
                    className={cn(value === option.value && "font-semibold")}
                  >
                    <HighlightMatch text={option.label} query={search} />
                  </span>
                  {option.hint && " "}
                  {option.hint && (
                    <span className="ml-auto pl-2 text-xs text-muted-foreground">
                      {option.hint}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export { Combobox };
