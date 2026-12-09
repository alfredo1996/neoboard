"use client";

import { FiltersButton } from "@neoboard/components/kit";
import { useFilterBarShown } from "@/hooks/use-filter-bar-shown";
import { useFilterItems } from "@/hooks/use-filter-items";
import {
  buildDashboardFilters,
  type DashboardFilter,
} from "@/lib/parameter/dashboard-filters";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";

const headerExtra = (f: DashboardFilter) => ({ where: f.where });

interface HeaderFiltersProps {
  parameterSourceMap: ParameterSourceMap;
  /** Jumps to a filter's selector, switching page first when it sits on another. */
  onJump: (pageId: string | undefined, widgetId: string) => void;
  /** Icon and count only below xl, for the crowded edit header (#2353). */
  compact?: boolean;
}

/**
 * The header's Filters button (#2297). Subscribes to the parameter store
 * itself, so the workspace does not re-render on every parameter change.
 */
export function HeaderFilters({
  parameterSourceMap,
  onJump,
  compact,
}: Readonly<HeaderFiltersProps>) {
  const { items, resetFilter, clearAll } = useFilterItems(
    buildDashboardFilters,
    headerExtra,
    parameterSourceMap,
    onJump,
  );
  const [barShown, setBarShown] = useFilterBarShown();
  return (
    <FiltersButton
      items={items}
      barShown={barShown}
      onShowChange={setBarShown}
      onClear={resetFilter}
      onClearAll={clearAll}
      compact={compact}
    />
  );
}
