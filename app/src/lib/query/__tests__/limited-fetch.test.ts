import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { gunzipSync } from "node:zlib";
import {
  limitedFetch,
  QUERY_FETCH_LIMIT,
  _resetLimitedFetch,
} from "../limited-fetch";

interface Pending {
  resolve: (r: Response) => void;
  reject: (e: unknown) => void;
}

describe("limitedFetch", () => {
  let pending: Pending[];
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    pending = [];
    fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
  });
  // The limiter is module state: drain every request so the next test starts idle.
  afterEach(async () => {
    for (let i = 0; i < 20; i++) {
      pending.splice(0).forEach((p) => p.resolve(new Response("{}")));
      await flush();
    }
    vi.unstubAllGlobals();
  });

  const flush = () => new Promise((r) => setTimeout(r, 0));
  const fire = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      limitedFetch(`/api/query?${i}`, {}).catch(() => undefined),
    );

  it("keeps at most QUERY_FETCH_LIMIT requests in flight and starts the next as one finishes", async () => {
    fire(QUERY_FETCH_LIMIT + 2);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT);
    pending[0].resolve(new Response("{}"));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT + 1);
  });

  it("starts a waiting tier 1 request before an earlier tier 2 one (#2733)", async () => {
    fire(QUERY_FETCH_LIMIT);
    const at = (tier: string) => ({ headers: { "x-query-priority": tier } });
    limitedFetch("/api/query?load", at("2")).catch(() => undefined);
    limitedFetch("/api/query?user", at("1")).catch(() => undefined);
    await flush();
    pending[0].resolve(new Response("{}"));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT + 1);
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/query?user");
  });

  it.each([
    [
      "a request with no header counts as tier 2, behind tier 1",
      undefined,
      "1",
    ],
    ["a tier 3 request queued first starts after a tier 2 one", "3", "2"],
  ])("%s (#2733)", async (_name, first, second) => {
    fire(QUERY_FETCH_LIMIT);
    const at = (tier?: string) =>
      tier ? { headers: { "x-query-priority": tier } } : {};
    limitedFetch("/api/query?first", at(first)).catch(() => undefined);
    limitedFetch("/api/query?second", at(second)).catch(() => undefined);
    await flush();
    pending[0].resolve(new Response("{}"));
    await flush();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/query?second");
  });

  it("never fetches a waiter whose signal aborts while it waits, and leaves no dead slot behind", async () => {
    fire(QUERY_FETCH_LIMIT);
    const ac = new AbortController();
    const waiter = limitedFetch("/api/query?late", { signal: ac.signal });
    await flush();
    ac.abort();
    await expect(waiter).rejects.toMatchObject({ name: "AbortError" });
    pending[0].resolve(new Response("{}"));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT);
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/query?late")).toBe(
      false,
    );
    // A waiter left in the queue would eat the freed slot; this one must start.
    fire(1);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT + 1);
  });

  it("rejects at once, without fetching, when the signal is already aborted", async () => {
    await expect(
      limitedFetch("/api/query", { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("releases the slot on error", async () => {
    fire(QUERY_FETCH_LIMIT + 1);
    await flush();
    pending[0].reject(new Error("boom"));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT + 1);
  });

  it("releases the slot exactly once when an in-flight request aborts", async () => {
    fetchMock.mockImplementation(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          pending.push({ resolve, reject }); // so afterEach drains the rest
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const ac = new AbortController();
    const first = limitedFetch("/api/query?0", { signal: ac.signal }).catch(
      () => undefined,
    );
    for (let i = 1; i < QUERY_FETCH_LIMIT + 2; i++) {
      limitedFetch(`/api/query?${i}`, {}).catch(() => undefined);
    }
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT);
    ac.abort();
    await first;
    await flush();
    // One slot freed: exactly one waiter starts, not both.
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT + 1);
  });

  it("starts a new request at once after the test reset, and old requests settling later free no new slot", async () => {
    fire(QUERY_FETCH_LIMIT + 1); // the extra one is queued, never settles
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT);
    _resetLimitedFetch();
    fire(1);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(QUERY_FETCH_LIMIT + 1);
    // The four pre-reset requests settle now: they must not free a slot.
    pending
      .slice(0, QUERY_FETCH_LIMIT)
      .forEach((p) => p.resolve(new Response("{}")));
    await flush();
    fire(QUERY_FETCH_LIMIT);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2 * QUERY_FETCH_LIMIT);
  });

  it("a request that took its slot before the reset frees nothing after it", async () => {
    const p = limitedFetch("/x", {});
    _resetLimitedFetch(); // lands right after the slot was taken, before fetch ran
    await flush();
    pending[0].resolve(new Response("{}"));
    await p;
    fire(QUERY_FETCH_LIMIT + 1);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1 + QUERY_FETCH_LIMIT);
  });

  it("a waiter dropped by the reset that aborts later does not remove a new waiter", async () => {
    const ac = new AbortController();
    fire(QUERY_FETCH_LIMIT);
    limitedFetch("/old-waiter", { signal: ac.signal }).catch(() => undefined);
    await flush();
    _resetLimitedFetch();
    fire(QUERY_FETCH_LIMIT);
    limitedFetch("/new-waiter", {}).catch(() => undefined);
    await flush();
    ac.abort();
    for (let i = 0; i < 3; i++) {
      pending.splice(0).forEach((p) => p.resolve(new Response("{}")));
      await flush();
    }
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain("/new-waiter");
  });

  describe("request bodies (#2481)", () => {
    const sentInit = async (body: string) => {
      const p = limitedFetch("/api/query", { method: "POST", body }).catch(
        () => undefined,
      );
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const init = fetchMock.mock.calls[0][1] as RequestInit;
      pending.splice(0).forEach((x) => x.resolve(new Response("{}")));
      await p;
      return init;
    };

    it("gzips a body over the threshold, and says so", async () => {
      const text = JSON.stringify({ query: "MATCH (n) ".repeat(1000) });
      const init = await sentInit(text);
      expect((init.headers as Headers).get("Content-Encoding")).toBe("gzip");
      const sent = Buffer.from(init.body as ArrayBuffer);
      expect(sent.length).toBeLessThan(2048);
      expect(gunzipSync(sent).toString()).toBe(text);
    });

    it("leaves a small body as it is", async () => {
      const init = await sentInit('{"ref":{"w":1}}');
      expect(init.body).toBe('{"ref":{"w":1}}');
      expect(init.headers).toBeUndefined();
    });

    it("sends a long body as it is when the browser cannot compress", async () => {
      vi.stubGlobal("CompressionStream", undefined);
      const text = "x".repeat(10_000);
      const init = await sentInit(text);
      expect(init.body).toBe(text);
      expect(init.headers).toBeUndefined();
    });

    it("keeps the caller's headers", async () => {
      const p = limitedFetch("/api/query", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-a": "1" },
        body: "x".repeat(10_000),
      }).catch(() => undefined);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const h = (fetchMock.mock.calls[0][1] as RequestInit).headers as Headers;
      expect(h.get("content-type")).toBe("application/json");
      expect(h.get("x-a")).toBe("1");
      pending.splice(0).forEach((x) => x.resolve(new Response("{}")));
      await p;
    });
  });
});
