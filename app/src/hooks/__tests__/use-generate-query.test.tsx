import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useDescribeAvailable } from "../use-generate-query";

const answer = (available: boolean) =>
  new Response(
    JSON.stringify({ data: { available }, error: null, meta: null }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );

afterEach(() => vi.unstubAllGlobals());

describe("useDescribeAvailable", () => {
  it("asks again when the editor is opened again after an admin saved a provider", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => answer(false))
      .mockImplementationOnce(async () => answer(true));
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const first = renderHook(() => useDescribeAvailable(), { wrapper });
    await waitFor(() => expect(first.result.current.data).toBe(false));
    first.unmount();

    const second = renderHook(() => useDescribeAvailable(), { wrapper });
    await waitFor(() => expect(second.result.current.data).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
