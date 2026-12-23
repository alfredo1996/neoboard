"use client";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { isParamUnset } from "@/lib/parameter/is-param-unset";
import { useParameterStore } from "@/stores/parameter-store";
import { resolveParameterValues } from "@/hooks/use-widget-query";
import type { ParameterType } from "@/stores/parameter-store";
import { useSeedQuery } from "@/hooks/use-seed-query";
import { useSavedQueryRef } from "@/hooks/use-saved-query-ref";
import { useConnectionStatusStore } from "@/stores/connection-status-store";
import { ConnectorUnavailableError } from "@/lib/api/api-client";

/** Debounce delay (ms) before the typed search term is sent to the seed query. */
export const SEED_QUERY_SEARCH_DEBOUNCE_MS = 300;

/**
 * The seed query filters on the server: the widget is searchable and the seed
 * consumes `$param_search`. Its rows then arrive already matched, possibly on
 * a column other than the label, and must not be filtered again (#1411).
 */
export function seedFiltersOnServer(
  searchable: boolean | undefined,
  seedQuery: string | undefined,
): boolean {
  return !!searchable && /\$param_search\b/.test(seedQuery ?? "");
}

/**
 * The extra params a seed request carries: the parent's value, plus the typed
 * search term. A seed that consumes `$param_search` always gets the term, ""
 * while the box is empty — a missing `$param_*` fails the whole query, so it
 * could never load before a term was typed, nor after the box closed (#1743).
 */
export function buildSeedExtraParams(
  parentParams: Record<string, unknown>,
  searchable: boolean | undefined,
  seedQuery: string | undefined,
  search: string,
): Record<string, unknown> | undefined {
  if (searchable && (search || seedFiltersOnServer(searchable, seedQuery))) {
    return { ...parentParams, param_search: search };
  }
  return Object.keys(parentParams).length > 0 ? parentParams : undefined;
}

/**
 * The values a seed query binds for the `$param_` names it reads beyond its
 * cascade parent and `param_search` (the NeoDash rule: a selector's query sees
 * every dashboard parameter). Bound as a widget query binds them: the stored
 * value as it is (a multi-select stays a list), `null` for an optional,
 * empty one (#2628); `missing` names the required ones still unset, which hold
 * the seed back as they hold a widget. Never a name the seed does not read.
 */
export function bindSeedParams(
  seedQuery: string | undefined,
  parentParameterName: string | undefined,
  parameters: Record<string, { value: unknown; type: ParameterType }>,
  optional: ReadonlyMap<string, string>,
  /** The selector's own parameter: only it can set it, so it never waits. */
  ownParameterName?: string,
  /** Optional parameters that send `""` or `[]` instead of `null` (#2683). */
  empties?: ReadonlyMap<string, "" | never[]>,
): { params: Record<string, unknown>; missing: string[] } {
  const names = new Set(
    [...(seedQuery ?? "").matchAll(/\$param_(\w+)/g)].map((m) => m[1]),
  );
  names.delete("search");
  if (parentParameterName) names.delete(parentParameterName);
  const values = resolveParameterValues(parameters, optional, empties);
  const params: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const name of names) {
    const value = values[name];
    if (name !== ownParameterName && isParamUnset(value) && !optional.has(name))
      missing.push(name);
    else params[`param_${name}`] = value ?? null;
  }
  return { params, missing };
}

/** `bindSeedParams` on the dashboard's current values. */
export function useSeedParams(
  seedQuery: string | undefined,
  parentParameterName: string | undefined,
  ownParameterName?: string,
) {
  const parameters = useParameterStore((s) => s.parameters);
  const optional = useParameterStore((s) => s.optionalNames);
  const empties = useParameterStore((s) => s.optionalEmpties);
  return useMemo(
    () =>
      bindSeedParams(
        seedQuery,
        parentParameterName,
        parameters,
        optional,
        ownParameterName,
        empties,
      ),
    [
      seedQuery,
      parentParameterName,
      parameters,
      optional,
      ownParameterName,
      empties,
    ],
  );
}

export interface SeedQueryResult {
  options: { value: string; label: string; rawValue?: unknown }[];
  loading: boolean;
  /**
   * Why the option list is empty, when it is because the seed query failed.
   * Dropped here until #1678: a dead connector rendered as an empty dropdown,
   * and every widget gated on the parameter waited for it forever.
   */
  error: Error | null;
  /**
   * Re-run the seed query: the immediate way back. The dashboard also re-probes
   * a dead connection by itself every `DEAD_CONNECTOR_TTL_MS` (#2167).
   */
  refetch: () => void;
  setSearchTerm: (term: string) => void;
  parentValue: string | undefined;
  /** See `seedFiltersOnServer`. */
  serverFiltered: boolean;
  /** A seed query is running, a search refetch included (#2675). */
  fetching: boolean;
  /** The parameter, other than the cascade parent, the seed waits for. */
  waitingFor?: string;
  /** The cascade parent is optional and empty: the list is not held back. */
  parentOptionalEmpty?: boolean;
}

/**
 * Coerce a parent parameter's raw value to a scalar string suitable for
 * substitution. Arrays (multi-select) and plain objects (date-range) are
 * rejected — `String([1,2,3])` → "1,2,3" and `String({from,to})` →
 * "[object Object]" would corrupt the seed query. The caller treats
 * `undefined` as "no parent value yet" and disables the cascade.
 */
export function scalarParentValue(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  // Arrays, objects, functions, symbols, bigints — none make sense as a
  // single substituted scalar. Returning undefined here means the cascade
  // stays disabled until the parent reaches a scalar state.
  return undefined;
}

/**
 * The cascade parent's current dashboard value, and the `param_<parent>` it
 * binds in the seed query. `parentValue` is undefined — "no parent value
 * yet" — for an unset or non-scalar parent, and `nonScalar` tells the second
 * case apart; `parentParams` is empty until the value is non-empty. The widget
 * editor's Test Seed Query reads it here so it binds the parent the same way
 * the dashboard does (#1951).
 */
export function useCascadeParent(parentParameterName?: string): {
  parentValue: string | undefined;
  parentParams: Record<string, string | string[] | null>;
  nonScalar: boolean;
  /** The parent is optional and empty: the child lists every option (#2628). */
  parentOptionalEmpty: boolean;
} {
  const parentRawValue = useParameterStore((s) =>
    parentParameterName ? s.parameters[parentParameterName]?.value : undefined,
  );
  const parentOptional = useParameterStore(
    (s) => !!parentParameterName && s.optionalNames.has(parentParameterName),
  );
  const empties = useParameterStore((s) => s.optionalEmpties);
  const parentEmpty = parentParameterName
    ? empties.get(parentParameterName)
    : undefined;
  const parentValue = parentParameterName
    ? scalarParentValue(parentRawValue)
    : undefined;
  // An optional parent left empty is a value, not a wait (#2628): the seed
  // runs with it bound to null, or to the empty value an imported selector
  // sends (#2683), and its query says what that means.
  const parentOptionalEmpty = parentOptional && isParamUnset(parentRawValue);
  const parentParams = useMemo(() => {
    if (!parentParameterName) return {};
    if (parentValue) return { [`param_${parentParameterName}`]: parentValue };
    return parentOptionalEmpty
      ? { [`param_${parentParameterName}`]: parentEmpty ?? null }
      : {};
  }, [parentParameterName, parentValue, parentOptionalEmpty, parentEmpty]);
  return {
    parentValue,
    parentParams,
    nonScalar: parentRawValue != null && parentValue === undefined,
    parentOptionalEmpty,
  };
}

/**
 * Loads the option list for an option-backed parameter widget.
 *
 * "Cascading" is not a separate widget type — it is simply a select (or
 * multi-select) that names a `parentParameterName`. When it does, the seed
 * query is held back until the parent has a scalar value, and the parent is
 * passed through as `param_<parent>` (#1360).
 */
export function useSeedQueryOptions(
  parameterType: ParameterType,
  connectionId?: string,
  seedQuery?: string,
  parentParameterName?: string,
  searchable = true,
  /** The selector widget's saved per-card database (#1824). */
  database?: string,
  widget: {
    /** The widget's id: a saved seed is sent by reference (#2477). */
    savedId?: string;
    /** The selector's own parameter (see `bindSeedParams`). */
    parameterName?: string;
    /** A user is waiting on the options: the chip's label (#2733). */
    interactive?: boolean;
  } = {},
): SeedQueryResult {
  const { parentValue, parentParams, parentOptionalEmpty } =
    useCascadeParent(parentParameterName);
  const { data: session } = useSession();
  const tenantId = session?.user?.tenantId;

  // A parent name is what makes this select cascading.
  const hasParent = !!parentParameterName;

  // Debounced search term — only used when `searchable` is true.
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [prevSearchable, setPrevSearchable] = useState(searchable);
  const [prevParentValue, setPrevParentValue] = useState(parentValue);

  // If the widget flips from searchable→non-searchable mid-session, flush
  // any pending search term so it doesn't leak into the next seed query.
  // Implemented as React "adjust state in render" rather than an effect —
  // see https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
  if (searchable !== prevSearchable) {
    setPrevSearchable(searchable);
    if (!searchable) {
      setSearchTerm("");
      setDebouncedSearch("");
    }
  }

  // The parent moved, so the option list is about to be replaced. Drop the
  // term the user typed against the old list — otherwise it silently filters
  // the freshly-loaded one (#1360).
  if (parentValue !== prevParentValue) {
    setPrevParentValue(parentValue);
    setSearchTerm("");
    setDebouncedSearch("");
  }

  useEffect(() => {
    if (!searchable) return;
    const timer = setTimeout(
      () => setDebouncedSearch(searchTerm),
      SEED_QUERY_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchTerm, searchable]);

  // Seed query enablement
  const needsSeed =
    parameterType === "select" || parameterType === "multi-select";

  const bound = useSeedParams(
    seedQuery,
    parentParameterName,
    widget.parameterName,
  );
  const parentReadyOfParent =
    !hasParent || !!parentValue || parentOptionalEmpty;
  const parentReady = parentReadyOfParent && bound.missing.length === 0;

  const seedExtraParams = useMemo(
    () =>
      buildSeedExtraParams(
        { ...parentParams, ...bound.params },
        searchable,
        seedQuery,
        debouncedSearch,
      ),
    [parentParams, bound.params, searchable, seedQuery, debouncedSearch],
  );

  const savedRef = useSavedQueryRef(
    widget.savedId,
    { connectionId, database, query: seedQuery },
    {},
  );
  const { options, loading, fetching, error, refetch } = useSeedQuery(
    connectionId,
    seedQuery,
    needsSeed && parentReady,
    seedExtraParams,
    tenantId,
    database,
    { savedRef, interactive: widget.interactive },
  );

  // The dashboard's probe re-runs a parked seed (#2167), and a seed with no
  // options goes back to pending while it runs. On a connection still flagged
  // dead, keep naming the connector, and its Retry, rather than a skeleton for
  // the whole connect timeout: what a card does for its widget (#1888).
  const flagged = useConnectionStatusStore(
    (s) => !!connectionId && s.statuses[connectionId] === "error",
  );
  const [lastError, setLastError] = useState(error);
  if (error && error !== lastError) setLastError(error);
  const held =
    loading && flagged && lastError instanceof ConnectorUnavailableError
      ? lastError
      : null;

  const serverFiltered = seedFiltersOnServer(searchable, seedQuery);
  return {
    options,
    loading: loading && !held,
    // Also the debounce: no request yet, but "No options found." would be
    // wrong for a list that is about to be replaced.
    fetching: fetching || (serverFiltered && searchTerm !== debouncedSearch),
    error: error ?? held,
    refetch,
    setSearchTerm,
    parentValue,
    parentOptionalEmpty,
    serverFiltered,
    // The parent, when it is not ready, is named first by the selector itself.
    waitingFor: parentReadyOfParent ? bound.missing[0] : undefined,
  };
}
