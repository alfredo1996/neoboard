"use client";

import * as React from "react";
import {
  ParamLabel,
  useCardTitle,
  useInlineScope,
  useParentLabelScope,
  useTitledName,
} from "./param-label";
import { parentHintName } from "@/lib/humanize-param-name";
import { MultiSelectField } from "../multi-select-field";
import {
  Command,
  CommandEmpty,
  CommandLoadingStatus,
  CommandGroup,
  CommandInput,
  CommandList,
  filterOnLabel,
  toCmdkValue,
} from "@/components/ui/command";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  joinIds,
  qualifiedName,
  type ExternalLabelProps,
} from "./external-label";
import { ParamWidgetSkeleton } from "./param-widget-skeleton";
import { MultiSelectItem } from "../multi-select-item";

export interface ParamMultiSelectorOption {
  label: string;
  value: string;
}

export interface ParamMultiSelectorProps extends ExternalLabelProps {
  parameterName: string;
  options: ParamMultiSelectorOption[];
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  loading?: boolean;
  /** The options query is running while the previous options stay on screen (#2675). */
  fetching?: boolean;
  maxDisplay?: number;
  /** Enable search-as-you-type (triggers onSearch for server-side filtering). */
  searchable?: boolean;
  /** Called with the search term as the user types (for server-side filtering). */
  onSearch?: (term: string) => void;
  /**
   * The options already come back filtered by the server (the seed query uses
   * `$param_search`). cmdk then renders them as given: a server match on a
   * column other than the label would otherwise be hidden again (#1411).
   */
  serverFiltered?: boolean;
  /**
   * Current value of the parent parameter this multi-select cascades from.
   * Absent while `parentParameterName` is set = the cascade is not ready yet.
   */
  parentValue?: string;
  /**
   * Name of the parent parameter whose value seeds this multi-select's
   * options. Setting it makes the widget cascading: it stays disabled until
   * the parent has a value. Mirrors `ParamSelector` — cascading is a
   * configuration of select, single or multi, not a widget type (#1360).
   */
  parentParameterName?: string;
  /**
   * Another required parameter the cascade is still waiting on. Names that
   * one in the hints instead of the scope's parent label, which names the
   * cascade parent that may already be set.
   */
  waitingFor?: string;
  /** Marks the trigger `aria-required`. */
  required?: boolean;
  className?: string;
}

/**
 * Multi-select dropdown for a parameter widget seeded from a DB query.
 * Pure presentational — receives options as props, calls onChange.
 */
function ParamMultiSelector({
  parameterName,
  options,
  values,
  onChange,
  placeholder,
  loading = false,
  fetching = false,
  maxDisplay = 3,
  searchable = false,
  onSearch,
  serverFiltered = false,
  parentValue,
  parentParameterName,
  waitingFor,
  required,
  className,
  labelledBy,
  id,
  describedBy,
  invalid,
}: Readonly<ParamMultiSelectorProps>) {
  const inline = useInlineScope();
  const [open, setOpen] = React.useState(false);
  const listId = React.useId();
  const labelId = labelledBy ?? `param-multi-label-${parameterName}`;
  const clearId = React.useId();
  const titled = useCardTitle() !== undefined;
  const { name, nameProps } = useTitledName(parameterName, labelledBy, labelId);

  // Closing unmounts the search box without cmdk reporting its value going
  // empty, so the caller would keep filtering on a term nobody can see (#1743).
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) onSearch?.("");
  };

  // Truthiness, not `!== undefined`: the editor's parent-name input writes ""
  // when cleared, and an empty name is no parent (#1360).
  const isWaitingForParent = !!parentParameterName && !parentValue;
  const parentScopeLabel = useParentLabelScope();
  const parentName = parentHintName(
    waitingFor,
    parentScopeLabel,
    parentParameterName,
  );

  // The parent was cleared while the popover was open — close it so the typed
  // search term dies with the CommandInput instead of surviving as a stale
  // filter over the next parent's option set.
  if (open && isWaitingForParent) setOpen(false);

  const resolvedPlaceholder =
    placeholder ??
    (isWaitingForParent ? `Select ${parentName} first…` : "Select values…");

  // The dependency hint is a DESCRIPTION, not part of the name — putting it in
  // the <Label> would embed another control's name in this one's (#1360).
  const hintId = parentParameterName ? `${labelId}-hint` : undefined;
  const hint = parentParameterName && (
    <p id={hintId} className="text-xs text-muted-foreground">
      Filtered by {parentName}
    </p>
  );

  // A value past the seed's LIMIT has no loaded option: badge it as is (#2159).
  const selectedOptions = values.map(
    (v) => options.find((opt) => opt.value === v) ?? { value: v, label: v },
  );

  const handleToggle = (optionValue: string) => {
    const next = values.includes(optionValue)
      ? values.filter((v) => v !== optionValue)
      : [...values, optionValue];
    onChange(next);
  };

  const handleRemove = (optionValue: string) => {
    onChange(values.filter((v) => v !== optionValue));
  };

  const list = (
    <Command
      filter={filterOnLabel}
      shouldFilter={!serverFiltered}
      label={searchable || inline ? "Search…" : undefined}
    >
      {/*
        CommandInput only renders when `searchable` is true, or inside a filter's
        popover, where cmdk's input is what announces the active option. The
        previous version always rendered the input but stripped its
        `onValueChange` when non-searchable — leaving a visible-but-
        inert search field that did nothing to the option list.
      */}
      {(searchable || inline) && (
        <CommandInput
          placeholder="Search…"
          onValueChange={(term) => onSearch?.(term)}
        />
      )}
      {/* #1283: options carry aria-checked, so the listbox must say
          multiple may be checked at once. */}
      <CommandLoadingStatus fetching={fetching} />
      <CommandList
        aria-multiselectable="true"
        aria-busy={fetching || undefined}
      >
        {!fetching && <CommandEmpty>No options found.</CommandEmpty>}
        <CommandGroup>
          {options.map((opt) => (
            <MultiSelectItem
              key={opt.value}
              value={toCmdkValue(opt.value)}
              keywords={[opt.label]}
              isSelected={values.includes(opt.value)}
              onToggle={() => handleToggle(opt.value)}
            >
              {opt.label}
            </MultiSelectItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );

  if (loading) {
    return <ParamWidgetSkeleton labelWidth="w-24" className={className} />;
  }

  // Inside a filter's popover (#2626): the list itself, no field to open first.
  if (inline) {
    return (
      <div className={cn("space-y-1.5", className)}>
        {isWaitingForParent ? (
          <p className="text-sm text-muted-foreground">
            Select {parentName} first…
          </p>
        ) : (
          list
        )}
        {hint}
      </div>
    );
  }

  return (
    <div className={cn("space-y-1.5", className)}>
      {/* A block row keeps the untitled label line at its own height (#2645) */}
      {!labelledBy && !titled && (
        <div className="flex items-center">
          <ParamLabel parameterName={parameterName} id={labelId} />
        </div>
      )}
      {labelledBy && (
        <span id={clearId} hidden>
          Clear
        </span>
      )}
      <Popover open={open} onOpenChange={handleOpenChange}>
        <MultiSelectField
          id={id}
          aria-expanded={open}
          aria-controls={listId}
          aria-required={required || undefined}
          {...nameProps}
          aria-describedby={joinIds(hintId, describedBy)}
          aria-invalid={invalid || undefined}
          disabled={isWaitingForParent}
          selected={selectedOptions}
          maxDisplay={maxDisplay}
          placeholder={resolvedPlaceholder}
          onRemove={handleRemove}
          onClear={() => onChange([])}
          clearProps={qualifiedName(labelledBy, clearId, `Clear ${name}`, true)}
          padX="px-2.5"
          className="w-full border-input hover:border-input-hover has-[[role=combobox]:disabled]:hover:border-input has-[[role=combobox]:focus-visible]:border-ring has-[[role=combobox]:focus-visible]:ring-offset-1"
        />
        <PopoverContent
          id={listId}
          className="w-full min-w-[200px] p-0"
          align="start"
        >
          {list}
        </PopoverContent>
      </Popover>
      {hint}
    </div>
  );
}

export { ParamMultiSelector };
