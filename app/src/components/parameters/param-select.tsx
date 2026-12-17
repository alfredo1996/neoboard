"use client";

import { ParamSelector } from "@neoboard/components";
import {
  rawValueOf,
  useTypedSelection,
  type ParamActions,
} from "./use-param-actions";
import type { SeedQueryResult } from "./use-seed-query-options";
import { SeedQueryError } from "./seed-query-error";
import { useParamLabelOf } from "./parameter-source-map-context";

interface ParamSelectProps {
  parameterName: string;
  actions: ParamActions;
  seed: SeedQueryResult;
  searchable: boolean;
  /** Set to make this a cascading select — gated on the named parent. */
  parentParameterName?: string;
  placeholder?: string;
  className?: string;
}

export function ParamSelect({
  parameterName,
  actions,
  seed,
  searchable,
  parentParameterName,
  placeholder,
  className,
}: ParamSelectProps) {
  useTypedSelection(actions, seed.options);
  const selectValue = actions.currentEntry
    ? String(actions.currentEntry.value ?? "")
    : "";
  const waitingLabel = useParamLabelOf(seed.waitingFor);
  if (seed.error) {
    return <SeedQueryError error={seed.error} onRetry={seed.refetch} />;
  }
  return (
    <ParamSelector
      parameterName={parameterName}
      options={seed.options}
      value={selectValue}
      onChange={(v) => {
        if (!v) {
          actions.clear();
          return;
        }
        actions.set(
          rawValueOf(v, seed.options),
          seed.options.find((o) => o.value === v)?.label,
        );
      }}
      placeholder={placeholder}
      loading={seed.loading}
      fetching={seed.fetching}
      searchable={searchable}
      onSearch={searchable ? seed.setSearchTerm : undefined}
      serverFiltered={seed.serverFiltered}
      parentValue={seed.waitingFor ? undefined : seed.parentValue}
      parentParameterName={
        seed.waitingFor ??
        (seed.parentOptionalEmpty ? undefined : parentParameterName)
      }
      waitingFor={waitingLabel}
      className={className}
    />
  );
}
