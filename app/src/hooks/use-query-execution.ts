"use client";

import { limitedFetch } from "@/lib/query/limited-fetch";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { unwrapFullResponse } from "@/lib/api/api-client";

interface QueryInput {
  connectionId: string;
  query: string;
  params?: Record<string, unknown>;
  /** Per-card database override. */
  database?: string;
  /** Lowers the row cap for this run. The server never lets it raise one. */
  rowLimit?: number;
}

interface QueryResult {
  data: unknown;
  /** Server-side hash of what was asked; the same query keeps it across runs. */
  resultId: string;
  /** The connector that ran the query (#2061). */
  connectorType?: string;
  /** Whole server run in ms, queue wait included (#2435). */
  serverDurationMs?: number;
  /** Part of it spent waiting in the connection's queue (#2438). */
  schedulerWaitMs?: number;
  /** The row cap the run had, and whether it cut the result. */
  rowLimit?: number;
  truncated?: boolean;
}

export function useQueryExecution() {
  // A new run replaces the one before it: the server stops the old query
  // instead of finishing a result nobody will read (#2444).
  const previous = useRef<AbortController | undefined>(undefined);
  // Closing the editor abandons a running preview the same way.
  useEffect(() => () => previous.current?.abort(), []);
  const mutation = useMutation<QueryResult, Error, QueryInput>({
    // Offline, the default 'online' mode pauses the mutation before its
    // function runs: there is no controller, so Stop cannot abort it and the
    // query would fire on reconnect (#2445). The target is our own server, so
    // offline just fails fast.
    networkMode: "always",
    mutationFn: async (input) => {
      previous.current?.abort();
      const controller = new AbortController();
      previous.current = controller;
      const res = await limitedFetch("/api/query", {
        method: "POST",
        // The editor's Run is the user waiting: tier 1 (#1795).
        headers: {
          "Content-Type": "application/json",
          "x-query-priority": "1",
        },
        body: JSON.stringify(input),
        signal: controller.signal,
      });
      const { data, meta } = await unwrapFullResponse<{ data: unknown }>(res);
      return { ...data, ...meta } as QueryResult;
    },
  });
  // Stop aborts the request (the server and database follow, #2444). The
  // mutation is left to reject: a reset would detach its observer, and a
  // run-and-save waiting on it would never settle. The abort the author caused
  // is reported as `isStopped`, not as a failure.
  const stop = () => previous.current?.abort();
  const isStopped = mutation.isError && mutation.error?.name === "AbortError";
  return {
    ...mutation,
    isError: mutation.isError && !isStopped,
    error: isStopped ? null : mutation.error,
    isStopped,
    stop,
  };
}
