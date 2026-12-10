"use client";

import * as React from "react";
import { ArrowRight, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tag } from "@/components/ui/tag";
import { Switch } from "@/components/ui/switch";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  FilterEditorPopover,
  type FilterEditor,
} from "./filter-editor-popover";

export interface FiltersButtonItem {
  id: string;
  /** The selector's title. */
  label: string;
  /** The value that is set; left out when the filter is unset ("Not set"). */
  value?: string;
  /** The value is the one the selector was configured with, untouched. */
  isDefault?: boolean;
  /** The value is "no filter" (an empty optional selector), not a configured default: no "default" tag. */
  noTag?: boolean;
  /** Where the filter is set, e.g. "on Overview". */
  where?: string;
  /** Jumps to the selector that sets the filter. */
  onSelect?: () => void;
  /** Opens beside the row, the menu staying open, instead of `onSelect` (#2626). */
  editor?: FilterEditor;
}

export interface FiltersButtonProps {
  /** Every filter on the dashboard, set or not. */
  items: readonly FiltersButtonItem[];
  onClear: (id: string) => void;
  onClearAll: () => void;
  /** Whether the filter bar under the header is shown; defaults to shown. */
  barShown?: boolean;
  /** Called by the "Show filter bar" switch; without it the switch is left out. */
  onShowChange?: (shown: boolean) => void;
  /**
   * Icon and count only below xl; the word stays for screen readers. For a
   * header whose actions would otherwise wrap it taller (#2353).
   */
  compact?: boolean;
}

/** More filters than this and the list gets a search box. */
const SEARCH_ABOVE = 8;

function FilterRow({
  item: i,
  onClose,
  onClear,
  editing,
  onEditingChange,
}: Readonly<{
  item: FiltersButtonItem;
  editing: boolean;
  onEditingChange: (open: boolean) => void;
  onClose: () => void;
  onClear: (id: string) => void;
}>) {
  const value = i.value ?? "Not set";
  const valueId = React.useId();
  const whereId = React.useId();
  const labelClass =
    "truncate text-left text-sm font-medium focus-visible:outline-none";
  const rowButtonClass = `${labelClass} after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring`;
  let label = (
    <span data-filter-id={i.id} tabIndex={-1} className={labelClass}>
      {i.label}
    </span>
  );
  if (i.editor) {
    label = (
      <FilterEditorPopover
        label={i.label}
        editor={i.editor}
        side="left"
        onCloseAll={onClose}
        open={editing}
        onOpenChange={onEditingChange}
      >
        <button
          type="button"
          data-filter-id={i.id}
          aria-label={`Change ${i.label}`}
          aria-describedby={`${valueId} ${whereId}`}
          title={`${i.label}: ${value}`}
          className={rowButtonClass}
        >
          {i.label}
        </button>
      </FilterEditorPopover>
    );
  } else if (i.onSelect) {
    label = (
      <button
        type="button"
        data-filter-id={i.id}
        aria-label={`Go to ${i.label} selector`}
        aria-describedby={`${valueId} ${whereId}`}
        // The ::after covers the row, so hovering the value hits this button.
        title={`${i.label}: ${value}`}
        onClick={() => {
          onClose();
          i.onSelect?.();
        }}
        className={rowButtonClass}
      >
        {i.label}
      </button>
    );
  }
  return (
    <li
      key={i.id}
      // One fixed value column in every row, so values line up; the jump
      // button is stretched over the row (its ::after) and the × sits above it.
      className="relative grid grid-cols-[minmax(0,1fr)_8.5rem_1.25rem_1rem] items-center gap-x-2 border-b border-card-edge px-3 py-2 hover:bg-active"
    >
      {label}
      <span
        id={valueId}
        data-filter-value
        // A selectable row carries the title on its button instead.
        title={i.onSelect || i.editor ? undefined : `${i.label}: ${value}`}
        className={`truncate text-sm${i.value === undefined ? " text-muted-foreground" : ""}`}
      >
        {value}
      </span>
      {i.value !== undefined && !i.isDefault && (
        <button
          type="button"
          aria-label={`Clear ${i.label}`}
          onClick={(e) => {
            // The row turns into "Not set" and may move to another group, which
            // remounts it: the parent refocuses it once the items change.
            e.currentTarget.parentElement
              ?.querySelector<HTMLElement>("[data-filter-id]")
              ?.focus();
            onClear(i.id);
          }}
          className="relative z-10 col-start-3 inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3 w-3" aria-hidden />
        </button>
      )}
      {i.onSelect && !i.editor && (
        <ArrowRight
          data-filter-arrow
          aria-hidden
          className="col-start-4 h-4 w-4 text-muted-foreground"
        />
      )}
      {(i.where || (i.isDefault && !i.noTag)) && (
        <span
          id={whereId}
          className="col-span-4 flex items-center gap-2 text-xs text-muted-foreground"
        >
          {i.isDefault && !i.noTag && <Tag>default</Tag>}
          {i.where}
        </span>
      )}
    </li>
  );
}

/**
 * The header's Filters button (#2297): a count of the filters that are set and
 * a list of every filter on the dashboard, set ones first, unset ones as "Not set".
 * The list scrolls past about seven rows.
 */
function FiltersButton({
  items,
  onClear,
  onClearAll,
  barShown = true,
  onShowChange,
  compact = false,
}: Readonly<FiltersButtonProps>) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const clearedId = React.useRef<string | null>(null);
  // The row whose editor is open, and the group it was in when it opened: an
  // edit moves a row to another group, which would remount it and shut the
  // editor, so it stays put until the editor closes.
  const [editing, setEditing] = React.useState<{
    id: string;
    group: string;
  } | null>(null);
  const refocusId = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (editing !== null || refocusId.current === null) return;
    document
      .querySelector<HTMLElement>(
        `[data-filter-id="${CSS.escape(refocusId.current)}"]`,
      )
      ?.focus();
    refocusId.current = null;
  }, [editing]);
  const headingId = React.useId();
  React.useEffect(() => {
    if (clearedId.current === null) return;
    document
      .querySelector<HTMLElement>(
        `[data-filter-id="${CSS.escape(clearedId.current)}"]`,
      )
      ?.focus();
    clearedId.current = null;
  }, [items]);
  if (items.length === 0) return null;

  // An untouched default is neither counted nor listed under Set (#1851).
  const isSet = (i: FiltersButtonItem) => i.value !== undefined && !i.isDefault;
  const setCount = items.filter(isSet).length;
  const needle = query.trim().toLowerCase();
  const matches = items.filter(
    (i) =>
      !needle ||
      editing?.id === i.id || // its editor must not unmount under the reader
      `${i.label} ${i.value ?? ""}`.toLowerCase().includes(needle),
  );
  const groupOf = (i: FiltersButtonItem) => {
    if (editing?.id === i.id) return editing.group;
    if (isSet(i)) return "set";
    return i.value === undefined ? "unset" : "default";
  };
  const groups = [
    { key: "set", name: "Set" },
    { key: "default", name: "Default" },
    { key: "unset", name: "Not set" },
  ]
    .map((g) => ({ ...g, rows: matches.filter((i) => groupOf(i) === g.key) }))
    .filter((g) => g.rows.length > 0);

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setQuery("");
          setEditing(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm">
          <SlidersHorizontal
            className={compact ? "h-4 w-4 xl:mr-2" : "mr-2 h-4 w-4"}
            aria-hidden
          />
          {compact ? (
            <span className="sr-only xl:not-sr-only">Filters</span>
          ) : (
            "Filters"
          )}
          {setCount > 0 && (
            <span
              aria-label={`${setCount} set`}
              className="ml-2 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-foreground px-1.5 text-[11px] font-semibold text-card"
            >
              {setCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Filters"
        className="w-[380px] max-w-[calc(100vw-48px)] p-0"
      >
        <div className="flex items-baseline justify-between px-3 pb-2 pt-2.5">
          <b className="text-sm">Filters</b>
          <span className="text-xs text-muted-foreground">
            {setCount} of {items.length} set
          </span>
        </div>
        {items.length > SEARCH_ABOVE && (
          <Input
            type="search"
            aria-label="Find a filter"
            placeholder="Find a filter"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="mx-3 mb-2 h-[30px] w-[calc(100%-24px)]"
          />
        )}
        <div
          data-testid="filters-scroll"
          className="max-h-[300px] overflow-y-auto border-t border-card-edge"
        >
          {groups.map((g) => (
            <React.Fragment key={g.key}>
              <p
                id={`${headingId}-${g.key}`}
                className="m-0 px-3 pb-0.5 pt-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground"
              >
                {g.name}
              </p>
              <ul
                aria-labelledby={`${headingId}-${g.key}`}
                className="m-0 list-none p-0"
              >
                {g.rows.map((i) => (
                  <FilterRow
                    key={i.id}
                    item={i}
                    editing={editing?.id === i.id}
                    onEditingChange={(o) => {
                      if (o) setEditing({ id: i.id, group: groupOf(i) });
                      else {
                        refocusId.current = i.id;
                        setEditing(null);
                      }
                    }}
                    onClose={() => setOpen(false)}
                    onClear={(id) => {
                      clearedId.current = id;
                      onClear(id);
                    }}
                  />
                ))}
              </ul>
            </React.Fragment>
          ))}
          {groups.length === 0 && (
            <p className="m-0 px-3 py-2 text-sm text-muted-foreground">
              No filter matches
            </p>
          )}
        </div>
        <div className="flex items-center justify-between px-3 py-2 text-xs text-muted-foreground">
          {onShowChange ? (
            <label className="flex items-center gap-2">
              <Switch checked={barShown} onCheckedChange={onShowChange} />
              Show filter bar
            </label>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClearAll}
            className="text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Clear all
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export { FiltersButton };
