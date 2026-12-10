import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock React and React Query
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useMemo: vi.fn((fn: () => unknown) => fn()),
    useRef: vi.fn((current: unknown) => ({ current })),
    useEffect: vi.fn(),
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQuery: vi.fn((config: Record<string, unknown>) => ({
    data: (config as Record<string, unknown>).__testData ?? undefined,
    isLoading: false,
    ...config,
  })),
}));

vi.mock("@/lib/api/api-client", async () => ({
  // The error classes stay real: the hook reports outcomes to the connection
  // status store, which matches on `instanceof ConnectorUnavailableError`.
  ...(await vi.importActual<typeof import("@/lib/api/api-client")>(
    "@/lib/api/api-client",
  )),
  unwrapFullResponse: vi.fn(async (res: Response) => {
    const body = await res.json();
    if (!res.ok) throw new Error("Request failed");
    return {
      data: body?.data !== undefined ? body.data : body,
      meta: body?.meta ?? null,
    };
  }),
}));

function mockResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

describe("useSeedQuery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("option mapping logic", () => {
    // Row variants live in lib/parameter/__tests__/seed-option.test.ts (#2104).
    it("gives each node row its own option (#2104)", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      const node = (elementId: string) => ({ $type: "node", elementId });
      vi.mocked(useQuery).mockReturnValue({
        data: { data: [{ m: node("4:m:1") }, { m: node("4:m:2") }] },
        isLoading: false,
      } as ReturnType<typeof useQuery>);

      const { useSeedQuery } = await import("../use-seed-query");
      const { options } = useSeedQuery("conn-1", "MATCH (m) RETURN m", true);

      expect(options.map((o) => o.value)).toEqual(["4:m:1", "4:m:2"]);
    });

    it("returns empty options when data is null", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      vi.mocked(useQuery).mockReturnValue({
        data: null,
        isLoading: false,
      } as ReturnType<typeof useQuery>);

      const { useSeedQuery } = await import("../use-seed-query");
      const { options } = useSeedQuery("conn-1", "RETURN 1", true);

      expect(options).toEqual([]);
    });

    it("returns empty options when data.data is not an array", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      vi.mocked(useQuery).mockReturnValue({
        data: { data: "not-an-array" },
        isLoading: false,
      } as ReturnType<typeof useQuery>);

      const { useSeedQuery } = await import("../use-seed-query");
      const { options } = useSeedQuery("conn-1", "RETURN 1", true);

      expect(options).toEqual([]);
    });
  });

  describe("query configuration", () => {
    it("passes correct queryKey including all params and the saved database (#1824)", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      vi.mocked(useQuery).mockReturnValue({
        data: null,
        isLoading: false,
      } as ReturnType<typeof useQuery>);

      const { useSeedQuery } = await import("../use-seed-query");
      useSeedQuery(
        "conn-1",
        "MATCH (n) RETURN n",
        true,
        { x: 1 },
        "tenant-abc",
        "neoboard",
      );

      expect(useQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: [
            "param-seed",
            "conn-1",
            "MATCH (n) RETURN n",
            { x: 1 },
            "tenant-abc",
            "neoboard",
          ],
          enabled: true,
          staleTime: 30_000,
          retry: false,
        }),
      );
    });

    it("disables query when connectionId is undefined", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      vi.mocked(useQuery).mockReturnValue({
        data: null,
        isLoading: false,
      } as ReturnType<typeof useQuery>);

      const { useSeedQuery } = await import("../use-seed-query");
      useSeedQuery(undefined, "RETURN 1", true);

      expect(useQuery).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: false }),
      );
    });

    it("disables query when query string is undefined", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      vi.mocked(useQuery).mockReturnValue({
        data: null,
        isLoading: false,
      } as ReturnType<typeof useQuery>);

      const { useSeedQuery } = await import("../use-seed-query");
      useSeedQuery("conn-1", undefined, true);

      expect(useQuery).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: false }),
      );
    });
  });

  describe("queryFn", () => {
    it("POSTs to /api/query with correct body", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      let capturedQueryFn:
        ((ctx: { signal: AbortSignal }) => Promise<unknown>) | undefined;

      vi.mocked(useQuery).mockImplementation(((
        config: Record<string, unknown>,
      ) => {
        capturedQueryFn = config.queryFn as typeof capturedQueryFn;
        return { data: null, isLoading: false };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      }) as any);

      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        mockResponse({ data: { data: [] }, error: null, meta: null }),
      );

      const { useSeedQuery } = await import("../use-seed-query");
      useSeedQuery("conn-1", "RETURN 1", true, { foo: "bar" }, "tenant-1");

      expect(capturedQueryFn).toBeDefined();
      await capturedQueryFn!({ signal: new AbortController().signal });

      expect(globalThis.fetch).toHaveBeenCalledWith("/api/query", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-query-priority": "2",
        },
        signal: expect.any(AbortSignal),
        body: JSON.stringify({
          connectionId: "conn-1",
          query: "RETURN 1",
          params: { foo: "bar" },
          tenantId: "tenant-1",
        }),
      });
    });

    it("POSTs an unset optional parent as an explicit null, not a dropped key (#2628)", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      let capturedQueryFn:
        ((ctx: { signal: AbortSignal }) => Promise<unknown>) | undefined;
      vi.mocked(useQuery).mockImplementation(((
        config: Record<string, unknown>,
      ) => {
        capturedQueryFn = config.queryFn as typeof capturedQueryFn;
        return { data: null, isLoading: false };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      }) as any);
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          mockResponse({ data: { data: [] }, error: null, meta: null }),
        );

      const { useSeedQuery } = await import("../use-seed-query");
      useSeedQuery("conn-1", "RETURN 1", true, { param_country: null });
      await capturedQueryFn!({ signal: new AbortController().signal });

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.params).toEqual({ param_country: null });
    });

    it("POSTs the widget's saved database, and none when it saves none (#1824)", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      const queryFns: ((ctx: { signal: AbortSignal }) => Promise<unknown>)[] =
        [];
      vi.mocked(useQuery).mockImplementation(((
        config: Record<string, unknown>,
      ) => {
        queryFns.push(config.queryFn as (typeof queryFns)[number]);
        return { data: null, isLoading: false };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      }) as any);
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () =>
          mockResponse({ data: { data: [] }, error: null, meta: null }),
        );

      const { useSeedQuery } = await import("../use-seed-query");
      useSeedQuery(
        "conn-1",
        "RETURN 1",
        true,
        undefined,
        undefined,
        "neoboard",
      );
      useSeedQuery("conn-1", "RETURN 1", true, undefined, undefined, "");
      useSeedQuery("conn-1", "RETURN 1", true);
      for (const queryFn of queryFns) {
        await queryFn({ signal: new AbortController().signal });
      }

      const bodies = fetchSpy.mock.calls.map(
        ([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      expect(bodies).toHaveLength(3);
      expect(bodies[0]).toEqual({
        connectionId: "conn-1",
        query: "RETURN 1",
        params: {},
        database: "neoboard",
      });
      expect(bodies[1]).not.toHaveProperty("database");
      expect(bodies[2]).not.toHaveProperty("database");
    });

    /**
     * #1678 — a dead connector behind a parameter widget used to be an empty
     * dropdown and nothing else. The seed query must (a) report the failure
     * to the connection status store so the widgets gated on this parameter
     * can name the connector, and (b) not re-fire on every alt-tab.
     */
    it("reports a ConnectorUnavailableError to the connection status store (#1678)", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      const { unwrapFullResponse, ConnectorUnavailableError } =
        await import("@/lib/api/api-client");
      const { useConnectionStatusStore } =
        await import("@/stores/connection-status-store");
      useConnectionStatusStore.getState().reset();

      let capturedQueryFn:
        ((ctx: { signal: AbortSignal }) => Promise<unknown>) | undefined;
      vi.mocked(useQuery).mockImplementation(((
        config: Record<string, unknown>,
      ) => {
        capturedQueryFn = config.queryFn as typeof capturedQueryFn;
        return { data: null, isLoading: false };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      }) as any);
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        mockResponse({ data: null, error: { code: "x" }, meta: null }, 502),
      );
      const dead = new ConnectorUnavailableError("dead", "network");
      vi.mocked(unwrapFullResponse).mockRejectedValueOnce(dead);

      const { useSeedQuery } = await import("../use-seed-query");
      useSeedQuery("conn-dead", "RETURN 1", true);

      await expect(
        capturedQueryFn!({ signal: new AbortController().signal }),
      ).rejects.toBe(dead);
      expect(useConnectionStatusStore.getState().getStatus("conn-dead")).toBe(
        "error",
      );
    });

    it("exposes refetch so a parameter widget can retry a failed seed query (#1678)", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      const refetch = vi.fn();
      vi.mocked(useQuery).mockReturnValue({
        data: undefined,
        isLoading: false,
        refetch,
      } as unknown as ReturnType<typeof useQuery>);

      const { useSeedQuery } = await import("../use-seed-query");
      expect(useSeedQuery("conn-1", "RETURN 1", true).refetch).toBe(refetch);
    });

    it("does not refetch on window focus (#1678)", async () => {
      const { useQuery } = await import("@tanstack/react-query");
      let captured: Record<string, unknown> | undefined;
      vi.mocked(useQuery).mockImplementation(((
        config: Record<string, unknown>,
      ) => {
        captured = config;
        return { data: null, isLoading: false };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      }) as any);

      const { useSeedQuery } = await import("../use-seed-query");
      useSeedQuery("conn-1", "RETURN 1", true);

      expect(captured?.refetchOnWindowFocus).toBe(false);
    });
  });
});
