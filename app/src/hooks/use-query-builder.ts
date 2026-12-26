"use client";

import { useQuery } from "@tanstack/react-query";
import type { BuilderPath, BuilderPicks } from "@neoboard/connection";
import { unwrapResponse } from "@/lib/api/api-client";
import type { OptionsAnswer } from "@/lib/query-builder/build-state";

const URL = "/api/query-builder";
export const OPTIONS_KEY = ["query-builder", "options"] as const;

async function post<T>(body: unknown, signal: AbortSignal): Promise<T> {
  return unwrapResponse<T>(
    await fetch(URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
  );
}

/**
 * What the connector offers for a path (#2664). Keyed by the path, so an
 * answer for a path the author has since left is never the one shown. The
 * structure is read through the server's five-minute schema cache.
 */
export function useBuilderOptions(
  connectionId: string,
  path: BuilderPath | null,
  enabled: boolean,
) {
  return useQuery<OptionsAnswer>({
    enabled: enabled && connectionId !== "",
    queryKey: [...OPTIONS_KEY, connectionId, path],
    queryFn: ({ signal }) =>
      post(
        { action: "options", connectionId, ...(path ? { path } : {}) },
        signal,
      ),
    staleTime: 60_000,
    retry: false,
    placeholderData: (previous) => previous,
  });
}

/** The query text for a set of picks. Keyed by the picks: a late answer to
 *  older picks is dropped by the key, never shown (S3). */
export function useBuiltQuery(
  connectionId: string,
  picks: BuilderPicks | null,
) {
  return useQuery<{ query: string }>({
    enabled: picks !== null && connectionId !== "",
    queryKey: ["query-builder", "build", connectionId, picks],
    queryFn: ({ signal }) =>
      post({ action: "build", connectionId, picks }, signal),
    staleTime: 60_000,
    retry: false,
  });
}
