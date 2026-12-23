"use client";

import * as React from "react";
import { X, Check, ChevronsUpDown } from "lucide-react";
import {
  ParamLabel,
  useInlineScope,
  useOnPick,
  useParamLabelScope,
  useParentLabelScope,
} from "./param-label";
import {
  humanizeParamName,
  parentHintName,
  pickPrompt,
} from "@/lib/humanize-param-name";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Command,
  CommandEmpty,
  CommandLoadingStatus,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  filterOnLabel,
  toCmdkValue,
} from "@/components/ui/command";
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
import {
  joinIds,
  qualifiedName,
  type ExternalLabelProps,
} from "./external-label";
import { ParamWidgetSkeleton } from "./param-widget-skeleton";

export interface ParamSelectorOption {
  label: string;
  value: string;
  /** Original typed value from the DB query, preserved for type-safe parameter passing. */
  rawValue?: unknown;
}

/**
 * Internal sentinel value used for the disabled "No options available"
 * placeholder. Namespaced so it cannot collide with a legitimate DB
 * value (compare with the previously-used bare `__empty__`, which a
 * real query could plausibly return). Exported for the collision check
 * in the render path.
 */
export const PARAM_SELECTOR_EMPTY_SENTINEL = "__nb_param_selector_empty__";

export interface ParamSelectorProps extends ExternalLabelProps {
  parameterName: string;
  options: ParamSelectorOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  loading?: boolean;
  /**
   * The options query is running while the previous options stay on screen (a
   * search term, #2675): a Loading row shows, and "No options found." waits.
   */
  fetching?: boolean;
  /** Enable search-as-you-type (shows a search input that triggers onSearch). */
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
   * Current value of the parent parameter this select cascades from.
   * Absent while `parentParameterName` is set = the cascade is not ready yet.
   */
  parentValue?: string;
  /**
   * Name of the parent parameter whose value seeds this select's options.
   * Setting it turns a plain select into a cascading one: the control is
   * disabled until the parent has a value.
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

function resolvePlaceholder(
  placeholder: string | undefined,
  isWaiting: boolean,
  parentName: string,
  scopedLabel: string | undefined,
) {
  if (placeholder !== undefined) return placeholder;
  if (isWaiting) return `Select ${parentName} first…`;
  if (scopedLabel) return `${pickPrompt(scopedLabel)}…`;
  return "Select a value…";
}

/**
 * The dependency hint, below the field as the kit's help text, so dependent
 * and independent fields start at the same height (#2523). No id means no
 * parent (an empty parent name included), so nothing renders.
 */
function DependencyHint({
  id,
  parentName,
}: Readonly<{ id: string | undefined; parentName: string }>) {
  if (!id) return null;
  return (
    <p id={id} className="text-xs text-muted-foreground">
      Filtered by {parentName}
    </p>
  );
}

/**
 * The search box and the options: inside the trigger's popover, or bare in a
 * filter's popover (#2626). Its own component so `ParamSelector` stays readable.
 */
function SelectorList({
  options,
  value,
  serverFiltered,
  fetching = false,
  onSearch,
  onChange,
  onPicked,
}: Readonly<{
  options: ParamSelectorOption[];
  value: string;
  serverFiltered: boolean;
  fetching?: boolean;
  onSearch?: (term: string) => void;
  onChange: (value: string) => void;
  /** After any pick, the shown value included. */
  onPicked: () => void;
}>) {
  return (
    <Command
      filter={filterOnLabel}
      shouldFilter={!serverFiltered}
      label="Search…"
    >
      <CommandInput
        placeholder="Search…"
        onValueChange={(term) => onSearch?.(term)}
      />
      <CommandLoadingStatus fetching={fetching} />
      <CommandList aria-busy={fetching || undefined}>
        {!fetching && <CommandEmpty>No options found.</CommandEmpty>}
        <CommandGroup>
          {options.map((opt) => (
            <CommandItem
              key={opt.value}
              value={toCmdkValue(opt.value)}
              keywords={[opt.label]}
              onSelect={() => {
                // Re-selecting the shown value keeps it; the X clears (#2326).
                if (opt.value !== value) onChange(opt.value);
                onPicked();
              }}
            >
              <div
                className={cn(
                  "mr-2 flex h-4 w-4 items-center justify-center shrink-0",
                  opt.value === value ? "opacity-100" : "opacity-0",
                )}
              >
                <Check className="h-3 w-3" />
              </div>
              {opt.label}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/**
 * Inside a filter's popover (#2626): the search box and the values themselves,
 * with no trigger to open first. A cascading select prompts for its parent
 * instead, as the dropdown does by staying disabled.
 */
function InlineSelector({
  parameterName,
  options,
  value,
  onChange,
  loading = false,
  fetching = false,
  onSearch,
  serverFiltered = false,
  parentValue,
  parentParameterName,
  waitingFor,
  className,
  labelledBy,
}: Readonly<ParamSelectorProps>) {
  const onPick = useOnPick();
  const scopedLabel = useParamLabelScope();
  const parentScopeLabel = useParentLabelScope();

  if (loading) {
    return <ParamWidgetSkeleton className={className} />;
  }

  const labelId = labelledBy ?? `param-select-label-${parameterName}`;
  const parentName = parentHintName(
    waitingFor,
    parentScopeLabel,
    parentParameterName,
  );
  const isWaitingForParent = !!parentParameterName && !parentValue;

  return (
    <div className={cn("space-y-1.5", className)}>
      {!labelledBy && !scopedLabel && (
        <ParamLabel parameterName={parameterName} id={labelId} />
      )}
      {isWaitingForParent ? (
        <p className="text-sm text-muted-foreground">
          Select {parentName} first…
        </p>
      ) : (
        <SelectorList
          options={options}
          value={value}
          serverFiltered={serverFiltered}
          fetching={fetching}
          onSearch={onSearch}
          onChange={onChange}
          onPicked={() => {
            // The search term dies with the pick, as when the dropdown closes (#1743).
            onSearch?.("");
            onPick?.();
          }}
        />
      )}
      <DependencyHint
        id={parentParameterName ? `${labelId}-hint` : undefined}
        parentName={parentName}
      />
    </div>
  );
}

/**
 * A parameter widget's single select: the dropdown on its card, or the bare
 * list inside a filter's popover. Two components, so neither carries the
 * other's branches.
 */
function ParamSelector(props: Readonly<ParamSelectorProps>) {
  return useInlineScope() ? (
    <InlineSelector {...props} />
  ) : (
    <DropdownSelector {...props} />
  );
}

/**
 * Single-select dropdown for a parameter widget seeded from a DB query.
 * Pure presentational — receives options as props, calls onChange.
 *
 * When `searchable` is true, renders a Command popover with a search input
 * that calls `onSearch` for server-side filtering.
 *
 * When `parentParameterName` is set the select is *cascading*: it stays
 * disabled, and prompts for the parent, until `parentValue` arrives. This
 * replaces the former separate `CascadingSelector`, which was the same
 * component minus the search input (#1360).
 */
function DropdownSelector({
  parameterName,
  options,
  value,
  onChange,
  placeholder,
  loading = false,
  fetching = false,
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
}: Readonly<ParamSelectorProps>) {
  const [open, setOpen] = React.useState(false);
  const scopedLabel = useParamLabelScope();
  const parentScopeLabel = useParentLabelScope();
  const labelId = labelledBy ?? `param-select-label-${parameterName}`;
  const clearId = React.useId();

  // Closing unmounts the search box without cmdk reporting its value going
  // empty, so the caller would keep filtering on a term nobody can see (#1743).
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) onSearch?.("");
  };

  // Truthiness, not `!== undefined`: the widget editor's parent-name input
  // writes "" when the user clears it, and an empty name is no parent — the
  // alternative is a select stuck asking for a parent with no name (#1360).
  const isWaitingForParent = !!parentParameterName && !parentValue;

  // The parent was cleared while the popover was open. Close it so the typed
  // search term dies with the CommandInput rather than surviving as a stale
  // filter over the option set that loads for the next parent.
  // Adjusting state during render, per
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
  if (open && isWaitingForParent) setOpen(false);

  if (loading) {
    return <ParamWidgetSkeleton className={className} />;
  }

  // A value past the seed's LIMIT has no loaded option: show it as is (#2159).
  const selectedLabel =
    options.find((o) => o.value === value)?.label ?? (value || undefined);

  const parentName = parentHintName(
    waitingFor,
    parentScopeLabel,
    parentParameterName,
  );
  const resolvedPlaceholder = resolvePlaceholder(
    placeholder,
    isWaitingForParent,
    parentName,
    scopedLabel,
  );

  // The dependency hint is a DESCRIPTION, not part of the name. Putting it
  // inside the <Label> made the child's accessible name "movie(depends on
  // year)" — which embeds another control's name, so the two were no longer
  // distinguishable by name, and a screen reader announced the dependency as
  // if it were part of the control's identity. aria-describedby is the right
  // split: the name identifies, the description explains (#1360).
  const hintId = parentParameterName ? `${labelId}-hint` : undefined;
  const label = !labelledBy && !scopedLabel && (
    <ParamLabel parameterName={parameterName} id={labelId} />
  );
  const hint = <DependencyHint id={hintId} parentName={parentName} />;

  const clearButton = value && (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        // right-[27px]: the 1px border, the 10px padding and the 16px chevron it sits beside.
        className="absolute right-[27px] h-6 w-6 text-muted-foreground hover:text-foreground"
        onClick={() => onChange("")}
        {...qualifiedName(
          labelledBy,
          clearId,
          `Clear ${scopedLabel ?? humanizeParamName(parameterName)}`,
          true,
        )}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
      {labelledBy && (
        <span id={clearId} hidden>
          Clear
        </span>
      )}
    </>
  );

  // Searchable mode: command popover with server-side search
  if (searchable) {
    return (
      <div className={cn("space-y-1.5", className)}>
        {label}
        <div className="relative flex items-center">
          <Popover open={open} onOpenChange={handleOpenChange}>
            <PopoverTrigger asChild>
              <Button
                variant="secondary"
                id={id}
                role="combobox"
                aria-expanded={open}
                aria-required={required || undefined}
                aria-labelledby={scopedLabel ? undefined : labelId}
                aria-label={scopedLabel}
                aria-describedby={joinIds(hintId, describedBy)}
                aria-invalid={invalid || undefined}
                disabled={isWaitingForParent}
                // min-w-0 + truncate: a long label ends in an ellipsis inside
                // its card; the value's mr-5 keeps it clear of the x.
                className={cn(
                  pickerTriggerClasses,
                  invalidControlClasses,
                  "min-w-0 flex-1",
                )}
              >
                <span
                  className={cn(
                    "truncate",
                    value && "mr-5",
                    selectedLabel === undefined &&
                      "text-muted-foreground font-normal",
                  )}
                >
                  {selectedLabel ?? resolvedPlaceholder}
                </span>
                <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-full min-w-[200px] p-0" align="start">
              <SelectorList
                options={options}
                value={value}
                serverFiltered={serverFiltered}
                fetching={fetching}
                onSearch={onSearch}
                onChange={onChange}
                onPicked={() => handleOpenChange(false)}
              />
            </PopoverContent>
          </Popover>
          {clearButton}
        </div>
        {hint}
      </div>
    );
  }

  // Default: standard radix Select
  return (
    <div className={cn("space-y-1.5", className)}>
      {label}
      <div className="relative flex items-center">
        <Select
          value={value}
          onValueChange={onChange}
          disabled={isWaitingForParent}
        >
          <SelectTrigger
            id={id}
            // Fits its card as the searchable trigger above does (#2056); the
            // value's mr-6 (no flex gap, unlike the Button above) clears the x.
            className={cn("min-w-0 flex-1", value && "[&>span]:mr-6")}
            aria-required={required || undefined}
            aria-labelledby={scopedLabel ? undefined : labelId}
            aria-label={scopedLabel}
            aria-describedby={joinIds(hintId, describedBy)}
            aria-invalid={invalid || undefined}
          >
            <SelectValue placeholder={resolvedPlaceholder}>
              {selectedLabel}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {fetching && (
              <SelectItem
                value={PARAM_SELECTOR_EMPTY_SENTINEL}
                disabled
                className="text-muted-foreground text-sm"
              >
                Loading…
              </SelectItem>
            )}
            {!loading && !fetching && options.length === 0 && (
              <SelectItem
                value={PARAM_SELECTOR_EMPTY_SENTINEL}
                disabled
                className="text-muted-foreground text-sm"
              >
                No options available
              </SelectItem>
            )}
            {options.map((opt) => {
              if (
                process.env.NODE_ENV !== "production" &&
                opt.value === PARAM_SELECTOR_EMPTY_SENTINEL
              ) {
                console.warn(
                  `[ParamSelector] option value collides with the internal ` +
                    `empty-placeholder sentinel (${PARAM_SELECTOR_EMPTY_SENTINEL}). ` +
                    `Rename your value to avoid undefined render behavior.`,
                );
              }
              return (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        {clearButton}
      </div>
      {hint}
    </div>
  );
}

export { ParamSelector };
