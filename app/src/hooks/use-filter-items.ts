import { useMemo } from "react";
import { useFormatLocale } from "@neoboard/components/format-locale";
import {
  useParameterStore,
  type ParameterEntry,
} from "@/stores/parameter-store";
import { filterSelectorEditor } from "@/components/filter-selector-editor";
import type { DashboardFilter } from "@/lib/parameter/dashboard-filters";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";

/**
 * The filters a surface shows (the Filters menu, the pinned bar) as the items
 * the kit renders, with the store's two clear actions (#2625). `build` and
 * `extra` must be module-level, so the items only change with the parameters.
 */
export function useFilterItems<T extends object>(
  build: (
    map: ParameterSourceMap,
    parameters: Record<string, ParameterEntry>,
    locale?: string,
  ) => DashboardFilter[],
  extra: (f: DashboardFilter) => T,
  parameterSourceMap: ParameterSourceMap,
  onJump: (pageId: string | undefined, widgetId: string) => void,
) {
  const parameters = useParameterStore((s) => s.parameters);
  const locale = useFormatLocale();
  const resetFilter = useParameterStore((s) => s.resetFilter);
  const clearAll = useParameterStore((s) => s.clearAll);
  const items = useMemo(
    () =>
      build(parameterSourceMap, parameters, locale).map((f) => ({
        id: f.id,
        label: f.label,
        value: f.value,
        isDefault: f.isDefault,
        noTag: f.noFilter,
        editor: filterSelectorEditor(f.selector, onJump, parameterSourceMap),
        onSelect: f.sourceWidgetId
          ? () => onJump(f.pageId, f.sourceWidgetId!)
          : undefined,
        ...extra(f),
      })),
    [build, extra, parameterSourceMap, parameters, locale, onJump],
  );
  return { items, resetFilter, clearAll };
}
