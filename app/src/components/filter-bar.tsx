"use client";

import { FilterStrip } from "@neoboard/components/kit";
import { useFilterBarShown } from "@/hooks/use-filter-bar-shown";
import { useFilterItems } from "@/hooks/use-filter-items";
import {
  buildFilterBar,
  type DashboardFilter,
} from "@/lib/parameter/dashboard-filters";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";

const barExtra = (f: DashboardFilter) => ({ title: f.title });

interface FilterBarProps {
  parameterSourceMap: ParameterSourceMap;
  /** Jumps to a filter's selector, switching page first when it sits on another. */
  onJump: (pageId: string | undefined, widgetId: string) => void;
}

/**
 * The filter bar the workspace pins under the page tabs (#2625): a chip for
 * every selector, set or not. Subscribes to the parameter store itself, so the
 * workspace does not re-render on every parameter change. The fold is the
 * Filters menu's "Show filter bar" switch: one preference, one toggle.
 */
export function FilterBar({
  parameterSourceMap,
  onJump,
}: Readonly<FilterBarProps>) {
  const { items, resetFilter, clearAll } = useFilterItems(
    buildFilterBar,
    barExtra,
    parameterSourceMap,
    onJump,
  );
  const [expanded, setExpanded] = useFilterBarShown();
  return (
    <FilterStrip
      className="border-b-0 px-4 md:px-7"
      filters={items}
      expanded={expanded}
      onExpandedChange={setExpanded}
      onRemove={resetFilter}
      onClearAll={clearAll}
    />
  );
}
