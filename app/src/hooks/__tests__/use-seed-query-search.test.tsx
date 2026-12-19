/**
 * #1742 — a new search term used to put the seed query back into its initial
 * loading state. Both selectors swap the whole popover for a skeleton while
 * `loading`, which unmounted the search input and wiped what the user typed.
 *
 * Kept apart from use-seed-query.test.ts, which mocks TanStack Query: what is
 * under test here is TanStack's behaviour, so it needs a real QueryClient.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSeedQuery } from "../use-seed-query";

const KEANU = { value: "keanu", label: "Keanu Reeves", rawValue: "keanu" };

describe("useSeedQuery — a new search term keeps the options on screen (#1742)", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
    // The first request answers; every later one stays in flight, so the
    // assertions look at the hook mid-refetch.
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ value: "keanu", label: "Keanu Reeves" }] }),
        ),
      )
      .mockImplementation(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            // Like real fetch: settle on abort, so the limiter's slot is freed.
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      );
  });

  afterEach(() => {
    queryClient.clear();
    vi.restoreAllMocks();
  });

  function renderSeedQuery(
    extraParams: Record<string, unknown>,
    database?: string,
    interactive?: boolean,
  ) {
    return renderHook<
      ReturnType<typeof useSeedQuery>,
      { extraParams: Record<string, unknown>; database?: string }
    >(
      (props) =>
        useSeedQuery(
          "conn-1",
          "RETURN 1",
          true,
          props.extraParams,
          "tenant-1",
          props.database,
          undefined,
          interactive,
        ),
      {
        initialProps: { extraParams, database },
        wrapper: ({ children }) =>
          React.createElement(
            QueryClientProvider,
            { client: queryClient },
            children,
          ),
      },
    );
  }

  it("keeps the previous options, not loading, while only the search term refetches", async () => {
    const { result, rerender } = renderSeedQuery({ param_country: "US" });
    await waitFor(() => expect(result.current.options).toEqual([KEANU]));

    rerender({ extraParams: { param_country: "US", param_search: "Kea" } });

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(result.current.loading).toBe(false);
    expect(result.current.options).toEqual([KEANU]);
  });

  it("reports fetching while the search term refetches (#2675)", async () => {
    const { result, rerender } = renderSeedQuery({ param_country: "US" });
    await waitFor(() => expect(result.current.options).toEqual([KEANU]));
    expect(result.current.fetching).toBe(false);

    rerender({ extraParams: { param_country: "US", param_search: "Kea" } });

    await waitFor(() => expect(result.current.fetching).toBe(true));
    expect(result.current.loading).toBe(false);
    expect(result.current.options).toEqual([KEANU]);
  });

  it("drops the previous options when the parent changes, even under the same term (#1360)", async () => {
    // The form widget resets the term in an effect, so for one render the new
    // parent really does travel with the old term.
    const { result, rerender } = renderSeedQuery({
      param_country: "US",
      param_search: "Kea",
    });
    await waitFor(() => expect(result.current.options).toEqual([KEANU]));

    rerender({ extraParams: { param_country: "FR", param_search: "Kea" } });

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(result.current.loading).toBe(true);
    expect(result.current.options).toEqual([]);
  });

  it("drops the previous options when the widget's database changes, even under the same term (#1824)", async () => {
    const extraParams = { param_search: "Kea" };
    const { result, rerender } = renderSeedQuery(extraParams, "movies");
    await waitFor(() => expect(result.current.options).toEqual([KEANU]));

    rerender({ extraParams, database: "neoboard" });

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(result.current.loading).toBe(true);
    expect(result.current.options).toEqual([]);
  });

  it("sends tier 2 for the first load and tier 1 once options were shown (#1795)", async () => {
    const { result, rerender } = renderSeedQuery({ param_country: "US" });
    await waitFor(() => expect(result.current.options).toEqual([KEANU]));
    rerender({ extraParams: { param_country: "US", param_search: "Kea" } });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    const tiers = vi
      .mocked(globalThis.fetch)
      .mock.calls.map(
        ([, init]) =>
          (init?.headers as Record<string, string>)["x-query-priority"],
      );
    expect(tiers).toEqual(["2", "1"]);
  });

  it("sends tier 1 from the first load when a user is waiting on the options (#2733)", async () => {
    const { result } = renderSeedQuery({}, undefined, true);
    await waitFor(() => expect(result.current.options).toEqual([KEANU]));
    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0];
    expect((init?.headers as Record<string, string>)["x-query-priority"]).toBe(
      "1",
    );
  });
});
