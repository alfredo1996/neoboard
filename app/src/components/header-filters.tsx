"use client";

import { useMemo } from "react";
import { FiltersButton } from "@neoboard/components/kit";
import { useFilterBarShown } from "@/hooks/use-filter-bar-shown";
import { useParameterStore } from "@/stores/parameter-store";
import { filterSelectorEditor } from "@/components/filter-selector-editor";
import { buildDashboardFilters } from "@/lib/parameter/dashboard-filters";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";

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
  const parameters = useParameterStore((s) => s.parameters);
  const resetFilter = useParameterStore((s) => s.resetFilter);
  const clearAll = useParameterStore((s) => s.clearAll);
  const items = useMemo(
    () =>
      buildDashboardFilters(parameterSourceMap, parameters).map((f) => ({
        id: f.id,
        label: f.label,
        value: f.value,
        isDefault: f.isDefault,
        where: f.where,
        editor: filterSelectorEditor(f.id, f.selector, onJump),
        onSelect: f.sourceWidgetId
          ? () => onJump(f.pageId, f.sourceWidgetId!)
          : undefined,
      })),
    [parameterSourceMap, parameters, onJump],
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
