"use client";

import { FilterStrip } from "@neoboard/components/kit";
import {
  useParamActions,
  useSeedQueryOptions,
  useTypedSelection,
} from "@/components/parameters";
import {
  useParameterStore,
  type ParameterType,
} from "@/stores/parameter-store";
import { useFilterBarShown } from "@/hooks/use-filter-bar-shown";
import { useFilterItems } from "@/hooks/use-filter-items";
import {
  buildFilterBar,
  type DashboardFilter,
} from "@/lib/parameter/dashboard-filters";
import type {
  ParameterSource,
  ParameterSourceMap,
} from "@/lib/parameter/collect-parameter-names";

const barExtra = (f: DashboardFilter) => ({ title: f.title });

/**
 * Writes the option label a chip shows for a selector whose page is not
 * mounted (#2655): the pair the selector runs itself, on the same seed query,
 * so a page that mounts later reuses the cache. Renders nothing.
 */
function ChipLabeler(
  props: Readonly<{ name: string; source: ParameterSource }>,
) {
  // Nothing to label until a value is set: no seed query for an unset selector.
  const isSet = useParameterStore(
    (s) => s.parameters[props.name] !== undefined,
  );
  return isSet ? <SeedLabeler {...props} /> : null;
}

function SeedLabeler({
  name,
  source,
}: Readonly<{ name: string; source: ParameterSource }>) {
  const { chartOptions: o, database } = source.selector!;
  const type = o.parameterType as ParameterType;
  const actions = useParamActions(name, type);
  const seed = useSeedQueryOptions(
    type,
    source.connectionId,
    o.seedQuery as string,
    o.parentParameterName as string | undefined,
    o.searchable as boolean | undefined,
    database,
    { savedId: source.widgetId, parameterName: name, interactive: true },
  );
  useTypedSelection(actions, seed.options);
  return null;
}

const labelled = (s: ParameterSource) => {
  const o = s.selector?.chartOptions;
  return (
    (o?.parameterType === "select" || o?.parameterType === "multi-select") &&
    typeof o.seedQuery === "string" &&
    o.seedQuery !== ""
  );
};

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
    <>
      {Object.entries(parameterSourceMap).map(([name, sources]) => {
        const source = sources.find(labelled);
        return source && <ChipLabeler key={name} name={name} source={source} />;
      })}
      <FilterStrip
        className="border-b-0 px-4 md:px-7"
        filters={items}
        expanded={expanded}
        onExpandedChange={setExpanded}
        onRemove={resetFilter}
        onClearAll={clearAll}
      />
    </>
  );
}
