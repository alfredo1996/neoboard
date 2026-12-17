"use client";

import { limitedFetch } from "@/lib/query/limited-fetch";
import { isParamUnset } from "@/lib/parameter/is-param-unset";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useQuery,
  useQueryClient,
  type PlaceholderDataFunction,
  type QueryClient,
} from "@tanstack/react-query";
import {
  unwrapFullResponse,
  QueueFullError,
  ClientQueueTimeoutError,
} from "@/lib/api/api-client";
import {
  useParameterStore,
  type ParameterEntry,
} from "@/stores/parameter-store";
import { resolveWidgetCacheOptions } from "@/lib/query/resolve-cache-options";
import type { DashboardWidget } from "@/lib/db/schema";
import {
  trackConnectorOutcome,
  useConnectionStatusStore,
} from "@/stores/connection-status-store";
import { resolveRelativePreset } from "@/lib/shared/date-utils";
import type { SavedQueryRef } from "@/lib/query/saved-query-ref";
import type { RelativeDatePreset } from "@neoboard/components";

interface WidgetQueryInput {
  connectionId: string;
  query: string;
  params?: Record<string, unknown>;
  /** Per-card database override. */
  database?: string;
  /**
   * The saved widget this query is, when it runs as saved: the request then
   * names it and carries no query text (#2477).
   */
  savedRef?: SavedQueryRef;
}

interface QueryResult {
  data: unknown;
  /** Server-side hash of what was asked (connection, database, query, params,
   *  row limit); the same query keeps it across runs. A UI-state key (e.g.
   *  graph exploration), never a data cache key (see computeResultId). */
  resultId: string;
  /** The connector that ran the query (#2061). */
  connectorType?: string;
  /** True when the driver truncated the result set to `rowLimit`. */
  truncated?: boolean;
  /** The effective row limit the driver used for this query (per-connection
   *  override via credentials.maxRows, or DEFAULT_MAX_ROWS otherwise). The
   *  UI banner uses this to render the actual cap in its message. */
  rowLimit?: number;
  /** Server-side query execution time in milliseconds. */
  serverDurationMs?: number;
}

/**
 * Returns true when every `$param_xxx` token in the query has a non-null,
 * non-empty value in allParams.  Queries with no parameter tokens always
 * return true so widgets without parameters are unaffected.
 *
 * @visibleForTesting
 */
export function allReferencedParamsReady(
  query: string,
  allParams: Record<string, unknown>,
  optional: ReadonlyMap<string, string> = useParameterStore.getState()
    .optionalNames,
): boolean {
  const regex = /\$param_(\w+)/g;
  let match;
  while ((match = regex.exec(query)) !== null) {
    const name = match[1];
    const val = allParams[name];
    if (isParamUnset(val) && !optional.has(name)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns the list of $param_xxx names in the query that have no value yet.
 * Mirrors the logic of allReferencedParamsReady but returns the names
 * instead of a boolean.
 *
 * @visibleForTesting
 */
export function getMissingParamNames(
  query: string,
  allParams: Record<string, unknown>,
  optional: ReadonlyMap<string, string> = useParameterStore.getState()
    .optionalNames,
): string[] {
  const regex = /\$param_(\w+)/g;
  const missing: string[] = [];
  const seen = new Set<string>();
  let match;
  while ((match = regex.exec(query)) !== null) {
    const name = match[1];
    if (seen.has(name)) continue;
    seen.add(name);
    const val = allParams[name];
    if (isParamUnset(val) && !optional.has(name)) {
      missing.push(name);
    }
  }
  return missing;
}

/**
 * Extracts referenced `$param_xxx` names from a query string and returns
 * only the matching parameter values.
 *
 * @visibleForTesting
 */
export function extractReferencedParams(
  query: string,
  allParams: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const regex = /\$param_(\w+)/g;
  let match;
  while ((match = regex.exec(query)) !== null) {
    const name = match[1];
    if (name in allParams) {
      result["param_" + name] = allParams[name];
    }
  }
  return result;
}

/**
 * Retry only on backpressure (503/408) — every other error fails fast so
 * the user sees it immediately. Capped at 3 attempts to avoid hammering a
 * server that is already overloaded. A `ConnectorUnavailableError` (502) is
 * refused here on purpose: retrying a dead host only waits the full connect
 * timeout again (#1678).
 *
 * Backpressure on a connection a sibling has already flagged dead is refused
 * too: above `maxPerUser` the scheduler answers the overflow widgets with 408
 * while the first batch sits in its connect timeout, and re-queueing behind
 * the next batch is a second request per cycle for nothing.
 *
 * @visibleForTesting
 */
export function shouldRetryWidgetQuery(
  failureCount: number,
  error: unknown,
  connectionId?: string,
): boolean {
  if (failureCount >= 3) return false;
  if (!(
    error instanceof QueueFullError || error instanceof ClientQueueTimeoutError
  )) {
    return false;
  }
  return (
    connectionId === undefined ||
    useConnectionStatusStore.getState().statuses[connectionId] !== "error"
  );
}

/** 503s that answered a background refresh (tier 3): the card keeps its rows. */
const shedRefreshes = new WeakSet<Error>();

type WidgetQueryIdentity = Partial<
  Pick<WidgetQueryInput, "connectionId" | "database" | "query">
>;

/** The request body: a saved widget's reference stands in for its text (#2477). */
function queryRequestBody({
  savedRef,
  ...input
}: WidgetQueryInput): Record<string, unknown> {
  if (!savedRef) return input;
  const { connectionId, params } = input;
  return { connectionId, ref: savedRef, ...(params ? { params } : {}) };
}

/**
 * The key prefix every cached result of one widget query shares, whatever its
 * params or staleTime. Prefix matches cover every params variant, which is
 * right for invalidation; reads of one card's result use `widgetQueryKey`.
 */
export function widgetQueryKeyPrefix(w: WidgetQueryIdentity | null) {
  return ["widget-query", w?.connectionId, w?.database ?? null, w?.query];
}

/**
 * The full key of one widget query. `useWidgetQuery` builds its key here, so
 * readers that build theirs here match it exactly: copies went stale when
 * `database` joined the key and matched nothing (#1809).
 */
export function widgetQueryKey(input: WidgetQueryInput | null, staleTime = 0) {
  return [...widgetQueryKeyPrefix(input), input?.params, staleTime];
}

/**
 * Parameter store entries as the values queries bind. Date-relative presets
 * resolve to their range as of now, so "Last 7 days" always ends today.
 * An optional parameter (and its range companions) with no value is bound to
 * an explicit `null` (#2628): a missing one fails the query with "Expected
 * parameter(s)", while the query itself says what null means.
 */
export function resolveParameterValues(
  parameters: Record<string, Pick<ParameterEntry, "value" | "type">>,
  optional: ReadonlyMap<string, string> = useParameterStore.getState()
    .optionalNames,
  empties: ReadonlyMap<string, "" | never[]> = useParameterStore.getState()
    .optionalEmpties,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(parameters)) {
    result[name] = entry.value;
  }
  for (const [name, entry] of Object.entries(parameters)) {
    if (entry.type === "date-relative" && entry.value) {
      const { from, to } = resolveRelativePreset(
        entry.value as RelativeDatePreset,
      );
      result[`${name}_from`] = from;
      result[`${name}_to`] = to;
    }
  }
  for (const name of optional.keys()) {
    if (!isParamUnset(result[name])) continue;
    // An imported NeoDash selector sends the empty its queries test (#2683).
    const empty = empties.get(name);
    result[name] = Array.isArray(empty) ? [] : (empty ?? null);
  }
  return result;
}

/** A widget's static params plus the `$param_` values its query references. */
export function mergeWidgetParams(
  query: string | undefined,
  params: Record<string, unknown> | undefined,
  allParameters: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!query) return params;
  const referenced = extractReferencedParams(query, allParameters);
  if (Object.keys(referenced).length === 0) return params;
  return { ...params, ...referenced };
}

/**
 * The result the widget's card shows right now, for reads such as Export CSV
 * and the editor preview: its exact key for the current parameters and its
 * cache settings. Older params variants, and other widgets running the same
 * query with other static params or cache TTL, share only the key prefix.
 */
export function getShownWidgetQueryData(
  queryClient: QueryClient,
  widget: Pick<
    DashboardWidget,
    "connectionId" | "database" | "query" | "params" | "settings"
  >,
  parameters: Record<string, Pick<ParameterEntry, "value" | "type">>,
): QueryResult | undefined {
  const { connectionId, database, query, params, settings } = widget;
  return queryClient.getQueryData<QueryResult>(
    widgetQueryKey(
      {
        connectionId,
        database,
        query,
        params: mergeWidgetParams(
          query,
          params,
          resolveParameterValues(parameters),
        ),
      },
      resolveWidgetCacheOptions(settings).staleTime,
    ),
  );
}

/**
 * placeholderData for a widget query (#2369). TanStack hands placeholder data
 * to a DISABLED query too, which would hide the waiting text, so `waited`
 * (a stretch with no result: disabled, or an error) turns it off until a new
 * result lands. It also returns nothing for another query's rows (connection,
 * database or text differ) and on a connection already known dead, where the
 * verdict beats old rows (#1888).
 */
function keepSameQuery(
  prefix: readonly unknown[],
  waited: boolean,
  connectionId: string | undefined,
): PlaceholderDataFunction<QueryResult, Error> {
  return (previous, previousQuery) => {
    if (waited || !previousQuery) return undefined;
    if (
      connectionId &&
      useConnectionStatusStore.getState().statuses[connectionId] === "error"
    ) {
      return undefined;
    }
    const same =
      JSON.stringify(previousQuery.queryKey.slice(0, prefix.length)) ===
      JSON.stringify(prefix);
    return same ? previous : undefined;
  };
}

/**
 * The parameter values queries bind, kept current with the store: what the
 * editor's preview and run-and-save send, the same as a dashboard card (#2628).
 */
export function useResolvedParameterValues(): Record<string, unknown> {
  const parameters = useParameterStore((s) => s.parameters);
  const optional = useParameterStore((s) => s.optionalNames);
  const empties = useParameterStore((s) => s.optionalEmpties);
  return useMemo(
    () => resolveParameterValues(parameters, optional, empties),
    [parameters, optional, empties],
  );
}

/**
 * Cached query hook for widget data. Uses React Query's cache with a stable
 * key based on connectionId + query text, so the same query is never executed
 * twice (e.g. when navigating from view mode to edit mode).
 *
 * Automatically merges parameter store values into query params when the query
 * references `$param_xxx` placeholders.
 *
 * For user-triggered preview queries in the editor, use useQueryExecution (mutation) instead.
 *
 * @param options.staleTime - How long (ms) cached data is considered fresh.
 *   Defaults to 0 (always refetch on mount). Pass `Infinity` to never refetch.
 */
export function useWidgetQuery(
  input: WidgetQueryInput | null,
  options?: {
    staleTime?: number;
    /** Overrides TanStack Query's default gcTime. Pass `Infinity` for cache-forever mode. */
    gcTime?: number;
    refetchInterval?: number | false;
    /**
     * When false, the query is disabled regardless of other conditions.
     * Used by the manual-run feature to hold execution until the user clicks "Run Query".
     * Defaults to true (query enabled as usual).
     */
    enabled?: boolean;
  },
) {
  // Get parameters from store - using selector that returns stable value
  const optional = useParameterStore((s) => s.optionalNames);

  // Date-relative entries resolve when the parameters change, not when the
  // preset was clicked.
  const allParameters = useResolvedParameterValues();

  const inputQuery = input?.query;
  const inputParams = input?.params;

  const mergedParams = useMemo(
    () => mergeWidgetParams(inputQuery, inputParams, allParameters),
    [inputQuery, inputParams, allParameters],
  );

  const mergedInput = useMemo(() => {
    if (!input) return null;
    return { ...input, params: mergedParams };
  }, [input, mergedParams]);

  const enabled =
    (options?.enabled ?? true) &&
    !!mergedInput?.connectionId &&
    !!mergedInput?.query &&
    allReferencedParamsReady(mergedInput.query, allParameters, optional);
  const prefix = widgetQueryKeyPrefix(mergedInput);
  // TanStack's "previous data" outlives a disabled stretch, so a waiting state
  // is remembered here: rows from before it are never shown under a new pick.
  const [waited, setWaited] = useState(false);
  if (!enabled && !waited) setWaited(true);

  const queryClient = useQueryClient();
  const queryKey = widgetQueryKey(mergedInput, options?.staleTime);
  // x-query-priority (#1795): the scheduler sheds tier 3 first under load, so
  // 3 goes only to the interval below. A user's refetch is 1, and so is any
  // other fetch once this card has shown data (invalidation from the card's
  // Refresh or a form submit, a parameter change); the first load is 2.
  // The tier is picked once per fetch (keyed by its signal) and kept through
  // that fetch's retries; the catch reads its own fetch's tier, never a later
  // fetch's of another key.
  const trigger = useRef<"1" | "3" | null>(null);
  const fetchTiers = useRef(new WeakMap<AbortSignal, string>());
  const loaded = useRef(false);
  const queryResult = useQuery<QueryResult, Error>({
    queryKey,
    queryFn: async ({ signal }) => {
      const fetchStart = performance.now();
      let priority = fetchTiers.current.get(signal);
      if (priority === undefined) {
        priority = trigger.current ?? (loaded.current ? "1" : "2");
        fetchTiers.current.set(signal, priority);
        trigger.current = null;
      }
      const res = await limitedFetch("/api/query", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-query-priority": priority,
        },
        // Leaving a dashboard must free its requests: six hung on a dead
        // connector own the browser's per-origin pool, and the next page's
        // payload queued behind them for 52 s (#1888).
        signal,
        body: JSON.stringify(queryRequestBody(mergedInput!)),
      });
      // mergedInput is non-null whenever the query is enabled (see below).
      const { data, meta } = await trackConnectorOutcome(
        mergedInput!.connectionId,
        unwrapFullResponse<{ data: unknown }>(res),
      ).catch((e: unknown) => {
        if (priority === "3" && e instanceof QueueFullError) {
          shedRefreshes.add(e);
        }
        throw e;
      });
      const result: QueryResult = {
        ...data,
        ...meta,
      } as QueryResult;
      if (process.env.NODE_ENV === "development") {
        const roundTripMs = Math.round(performance.now() - fetchStart);
        console.debug(
          `[widget-query] roundTrip=${roundTripMs}ms server=${result.serverDurationMs ?? "?"}ms query=${mergedInput?.query?.slice(0, 80)}`,
        );
      }
      return result;
    },
    enabled,
    // A new parameter value keeps the old rows (isPlaceholderData) until its
    // result lands (#2369).
    placeholderData: keepSameQuery(prefix, waited, mergedInput?.connectionId),
    // staleTime controls how long cached data is considered fresh.
    // When enableCache is false on the widget, callers pass 0 (always refetch).
    // When enableCache is true, callers pass cacheTtlMinutes * 60_000.
    staleTime: options?.staleTime ?? 0,
    gcTime: options?.gcTime,
    // Every alt-tab used to re-fire every widget on the dashboard; against a
    // dead connector that overlapped with the refresh cycle (#1678). The
    // interval and the manual refresh are the refresh paths.
    refetchOnWindowFocus: false,
    // A shed refresh (tier 3) is not retried: that adds load during overload.
    retry: (failureCount, error) =>
      !shedRefreshes.has(error) &&
      shouldRetryWidgetQuery(failureCount, error, mergedInput?.connectionId),
    // Honour the server's Retry-After hint when available; otherwise fall
    // back to exponential backoff (500ms, 1s, 2s) with a 5s cap.
    retryDelay: (attemptIndex, error) => {
      if (
        error instanceof QueueFullError ||
        error instanceof ClientQueueTimeoutError
      ) {
        return Math.min(error.retryAfterMs, 5000);
      }
      return Math.min(500 * 2 ** attemptIndex, 5000);
    },
  });

  const { data, refetch: rawRefetch } = queryResult;
  useEffect(() => {
    if (data !== undefined) loaded.current = true;
  }, [data]);

  // The refetch interval is ours, not TanStack's, so its fetches are known to
  // be background ones. ponytail: no pause on a hidden tab beyond skipping the
  // tick, which matches TanStack's default.
  const intervalMs = options?.refetchInterval;
  useEffect(() => {
    if (!enabled || !intervalMs) return;
    const id = setInterval(() => {
      if (document.hidden) return;
      trigger.current = "3";
      rawRefetch({ cancelRefetch: false }).catch(() => {});
      trigger.current = null;
    }, intervalMs);
    return () => clearInterval(id);
  }, [enabled, intervalMs, rawRefetch]);

  // An error is a stretch with no result too: the next pick must not bring
  // back the rows from before it.
  // A shed refresh is no such stretch: the card keeps its rows.
  if (
    !waited &&
    queryResult.status === "error" &&
    !shedRefreshes.has(queryResult.error)
  ) {
    setWaited(true);
  }
  if (
    waited &&
    enabled &&
    queryResult.status === "success" &&
    !queryResult.isPlaceholderData
  ) {
    setWaited(false);
  }

  // Stopped (#2446): TanStack's cancelQueries reverts the shared query to its
  // previous state, so an enabled first load ends pending and idle, which only
  // a cancel produces. Read from the query, every card on the key sees it.
  const stopped =
    enabled && queryResult.isPending && queryResult.fetchStatus === "idle";
  /** Aborts the in-flight request (its signal) and leaves no result. */
  const stop = async () => {
    // exact: a key is matched by prefix otherwise, so params {ids:[1]} would
    // also stop a card whose params are {ids:[1,2]}.
    await queryClient.cancelQueries({ queryKey, exact: true });
    // Cancelling a Retry reverts to the error it started from; a stop always
    // lands in the same pending-and-idle state, for every card on the key.
    queryClient
      .getQueryCache()
      .find({ queryKey, exact: true })
      ?.setState({ status: "pending", error: null });
  };

  const missingParams = useMemo(
    () =>
      mergedInput?.query
        ? getMissingParamNames(mergedInput.query, allParameters, optional)
        : [],
    [mergedInput, allParameters, optional],
  );

  const refetch: typeof queryResult.refetch = (o) => {
    trigger.current = "1";
    const p = rawRefetch(o);
    trigger.current = null;
    return p;
  };

  // A refresh the server shed keeps the card on its last good result (#1795).
  const shedRefresh =
    queryResult.isError &&
    data !== undefined &&
    shedRefreshes.has(queryResult.error);
  // The cast: TanStack types an error result as having an error.
  const shown = shedRefresh
    ? ({
        ...queryResult,
        isError: false,
        isRefetchError: false,
        isSuccess: true,
        error: null,
        status: "success",
      } as unknown as typeof queryResult)
    : queryResult;

  return { ...shown, refetch, missingParams, stopped, stop };
}
