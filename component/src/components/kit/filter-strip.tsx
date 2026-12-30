"use client";

import * as React from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  FilterEditorPopover,
  type FilterEditor,
} from "./filter-editor-popover";

export interface FilterStripFilter {
  id: string;
  /** The selector's title, e.g. "Decade". */
  label: string;
  /** Left out while the filter has no value: the chip reads "not set" (#2625). */
  value?: string;
  /** Still on the value its selector was configured with: no × (#2625). */
  isDefault?: boolean;
  /** Hover text on the chip, e.g. where the value came from. */
  title?: string;
  /** Makes the chip text a button, e.g. to jump to what set the filter. */
  onSelect?: () => void;
  /** Opens in a popover under the chip text instead of `onSelect` (#2626). */
  editor?: FilterEditor;
}

export interface FilterStripProps {
  filters: readonly FilterStripFilter[];
  onRemove: (id: string) => void;
  onClearAll: () => void;
  /** The bar is open; false folds it to one thin line (#2625). */
  expanded?: boolean;
  /** Given: a chevron folds the bar and the thin line opens it. */
  onExpandedChange?: (expanded: boolean) => void;
  className?: string;
}

/** A value that differs from the default carries a ×; the others do not. */
const isSet = (f: FilterStripFilter) => f.value !== undefined && !f.isDefault;

const MAX_VALUE = 24;

function cut(value: string): string {
  return value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value;
}

const arrowClass =
  "inline-flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full border border-rule-strong bg-card text-foreground-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** The fade marks the edge that has more to see. */
function fadeMask(more: { before: boolean; after: boolean }): string {
  if (more.after && more.before) {
    return "[mask-image:linear-gradient(90deg,transparent,#000_40px,#000_calc(100%-40px),transparent)]";
  }
  if (more.after) {
    return "[mask-image:linear-gradient(90deg,#000_calc(100%-40px),transparent)]";
  }
  if (more.before)
    return "[mask-image:linear-gradient(90deg,transparent,#000_40px)]";
  return "";
}

const chipButtonClass =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function StripChip({
  filter: f,
  onRemove,
}: Readonly<{ filter: FilterStripFilter; onRemove: (id: string) => void }>) {
  const name = <span className="text-muted-foreground">{f.label}:</span>;
  const text = (
    <>
      {name} {f.value === undefined ? "not set" : cut(f.value)}
    </>
  );
  const shown = f.value ?? "not set";
  const textClass = `rounded-full hover:underline underline-offset-[3px] ${chipButtonClass}`;
  let chipText = <span>{text}</span>;
  if (f.editor) {
    chipText = (
      <FilterEditorPopover label={f.label} editor={f.editor}>
        <button type="button" className={textClass}>
          {text}
        </button>
      </FilterEditorPopover>
    );
  } else if (f.onSelect) {
    chipText = (
      <button type="button" onClick={f.onSelect} className={textClass}>
        {text}
      </button>
    );
  }
  return (
    <li
      data-strip-filter-id={f.id}
      title={
        f.title ? `${f.label}: ${shown}\n${f.title}` : `${f.label}: ${shown}`
      }
      className={cn(
        "inline-flex h-[26px] flex-none items-center gap-1 whitespace-nowrap rounded-full border pl-2.5 text-foreground",
        f.value === undefined
          ? "border-dashed border-rule-strong bg-transparent pr-2.5 text-muted-foreground"
          : "border-rule-strong bg-card",
        isSet(f) && "pr-1",
        f.value !== undefined && !isSet(f) && "pr-2.5",
      )}
    >
      {chipText}
      {isSet(f) && (
        <button
          type="button"
          aria-label={`Remove ${f.label} filter`}
          onClick={() => onRemove(f.id)}
          className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:bg-active hover:text-foreground ${chipButtonClass}`}
        >
          <X className="h-3 w-3" aria-hidden />
        </button>
      )}
    </li>
  );
}

type FocusTarget = () => HTMLElement | null | undefined;

/**
 * A control that disappears when it is used takes focus with it. The caller
 * names where focus goes next; it lands once the change has rendered, and only
 * if focus was dropped (a stale request never steals it) (#2625).
 */
function useFocusAfterChange(deps: React.DependencyList) {
  const pending = React.useRef<FocusTarget | null>(null);
  React.useLayoutEffect(() => {
    const target = pending.current;
    pending.current = null;
    const active = document.activeElement;
    if (target && (!active || active === document.body)) {
      target()?.focus({ preventScroll: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps: the caller's list, not an array literal; the effect reads only a ref, so nothing is omitted
  }, deps);
  return React.useCallback((target: FocusTarget) => {
    pending.current = target;
  }, []);
}

// The chip's own hook, not `data-filter-id`: the Filters menu finds its rows by
// that one document-wide, and a chip earlier on the page would answer first.
const chipOf = (list: HTMLElement | null, id?: string) =>
  Array.from(list?.children ?? []).find(
    (li): li is HTMLElement =>
      li instanceof HTMLElement && li.dataset.stripFilterId === id,
  );

const firstButton = (li?: Element | null) =>
  li?.querySelector<HTMLElement>("button");

/** The bar folded to one thin line that names what is set and opens it. */
function FoldedStrip({
  setFilters,
  buttonRef,
  onOpen,
  className,
}: Readonly<{
  setFilters: readonly FilterStripFilter[];
  buttonRef: React.Ref<HTMLButtonElement>;
  onOpen: () => void;
  className?: string;
}>) {
  const values = setFilters.map((f) => `${f.label}: ${f.value}`).join(", ");
  const summary =
    setFilters.length > 0 ? `${setFilters.length} set · ${values}` : "none set";
  return (
    <section
      aria-label="Active filters"
      className={cn("border-b border-card-edge", className)}
    >
      <button
        type="button"
        ref={buttonRef}
        aria-expanded="false"
        onClick={onOpen}
        className="flex h-6 w-full items-center justify-between gap-2 rounded text-left text-caption text-foreground-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="min-w-0 truncate">{`Filters · ${summary}`}</span>
        <ChevronDown className="h-3.5 w-3.5 flex-none" aria-hidden />
      </button>
    </section>
  );
}

/**
 * Active filters as one 44px line under the page header (#2297): "Name: value"
 * chips that scroll sideways instead of wrapping, ‹ › arrows only while there
 * is more to see in that direction, "Clear all" pinned on the right.
 */
function FilterStrip({
  filters,
  onRemove,
  onClearAll,
  expanded = true,
  onExpandedChange,
  className,
}: Readonly<FilterStripProps>) {
  const scroller = React.useRef<HTMLUListElement>(null);
  const [more, setMore] = React.useState({ before: false, after: false });
  const listId = React.useId();
  const thinLine = React.useRef<HTMLButtonElement>(null);
  const chevron = React.useRef<HTMLButtonElement>(null);
  const focusAfter = useFocusAfterChange([filters, expanded]);

  // The chip stays (back to its default, or "not set") or goes: focus follows it.
  const remove = (id: string) => {
    const i = filters.findIndex((f) => f.id === id);
    const neighbour = (filters[i + 1] ?? filters[i - 1])?.id;
    focusAfter(
      () =>
        firstButton(chipOf(scroller.current, id)) ??
        firstButton(chipOf(scroller.current, neighbour)),
    );
    onRemove(id);
  };
  const clearAll = () => {
    focusAfter(() => firstButton(scroller.current?.firstElementChild));
    onClearAll();
  };
  const setExpanded = (next: boolean) => {
    focusAfter(() => (next ? chevron.current : thinLine.current));
    onExpandedChange?.(next);
  };

  const measure = React.useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const before = el.scrollLeft > 1;
    const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((m) =>
      m.before === before && m.after === after ? m : { before, after },
    );
  }, []);

  // Re-measure when the chips change and when the strip is resized.
  React.useLayoutEffect(() => {
    measure();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, filters, expanded]);

  if (filters.length === 0) return null;
  const setFilters = filters.filter(isSet);

  if (!expanded) {
    return (
      <FoldedStrip
        setFilters={setFilters}
        buttonRef={thinLine}
        onOpen={() => setExpanded(true)}
        className={className}
      />
    );
  }

  const scrollBy = (dir: 1 | -1) =>
    scroller.current?.scrollBy({
      left: dir * Math.round(scroller.current.clientWidth * 0.8),
      behavior: "smooth",
    });

  return (
    <section
      aria-label="Active filters"
      className={cn(
        "flex h-11 items-center gap-2 border-b border-card-edge text-caption text-foreground-2",
        className,
      )}
    >
      <span className="flex-none">Filters</span>
      {more.before && (
        <button
          type="button"
          aria-label="Earlier filters"
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => scrollBy(-1)}
          className={arrowClass}
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
      <ul
        id={listId}
        ref={scroller}
        onScroll={measure}
        className={cn(
          "m-0 flex min-w-0 flex-1 list-none flex-nowrap gap-1.5 overflow-x-auto p-0 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          fadeMask(more),
        )}
      >
        {filters.map((f) => (
          <StripChip key={f.id} filter={f} onRemove={remove} />
        ))}
      </ul>
      {more.after && (
        <button
          type="button"
          aria-label="More filters"
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => scrollBy(1)}
          className={arrowClass}
        >
          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
      {setFilters.length > 0 && (
        <button
          type="button"
          onClick={clearAll}
          className="flex-none rounded px-1 text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Clear all
        </button>
      )}
      {onExpandedChange && (
        <button
          type="button"
          aria-label="Hide the filter bar"
          ref={chevron}
          aria-expanded="true"
          aria-controls={listId}
          onClick={() => setExpanded(false)}
          className={arrowClass}
        >
          <ChevronUp className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </section>
  );
}

export { FilterStrip };
