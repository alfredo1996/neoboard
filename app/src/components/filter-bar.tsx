"use client";

import { useMemo } from "react";
import { FilterStrip } from "@neoboard/components/kit";
import { useFilterBarShown } from "@/hooks/use-filter-bar-shown";
import { useParameterStore } from "@/stores/parameter-store";
import { filterSelectorEditor } from "@/components/filter-selector-editor";
import { buildFilterBar } from "@/lib/parameter/dashboard-filters";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";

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
  const parameters = useParameterStore((s) => s.parameters);
  const resetFilter = useParameterStore((s) => s.resetFilter);
  const clearAll = useParameterStore((s) => s.clearAll);
  const [expanded, setExpanded] = useFilterBarShown();
  const filters = useMemo(
    () =>
      buildFilterBar(parameterSourceMap, parameters).map((f) => ({
        id: f.id,
        label: f.label,
        value: f.value,
        isDefault: f.isDefault,
        title: f.title,
        editor: filterSelectorEditor(f.selector, onJump),
        onSelect: f.sourceWidgetId
          ? () => onJump(f.pageId, f.sourceWidgetId!)
          : undefined,
      })),
    [parameterSourceMap, parameters, onJump],
  );
  return (
    <FilterStrip
      className="border-b-0 px-4 md:px-7"
      filters={filters}
      expanded={expanded}
      onExpandedChange={setExpanded}
      onRemove={resetFilter}
      onClearAll={clearAll}
    />
  );
}
