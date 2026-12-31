import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  askChart,
  DescribeError,
  fillPicks,
  useDescribeAvailable,
  useOfferedModels,
  askSummary,
  useSummariesAllowed,
} from "../use-generate-query";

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
    // The app's client keeps answers fresh for a minute (components/providers.tsx);
    // with the default of zero this test would pass whatever the hook asks for.
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 60 * 1000 } },
    });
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

describe("fillPicks (#2663)", () => {
  const input = {
    connectionId: "c1",
    database: "",
    chartType: "bar",
    sentence: "movies",
  };
  const reply = (status: number, body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status })),
    );
  const signal = new AbortController().signal;

  it("posts the sentence and returns what came back", async () => {
    const data = { misfit: { part: null, reason: "other" } };
    reply(200, { data });
    await expect(fillPicks(input, signal)).resolves.toEqual(data);
    expect(fetch).toHaveBeenCalledWith(
      "/api/ai/fill-picks",
      expect.objectContaining({ method: "POST", signal }),
    );
  });

  it.each([
    [
      422,
      "not_picks",
      "The model’s answer could not be used. Try other words.",
    ],
    [400, "cannot_draw", "Build can’t fill this chart on this connection."],
    [
      503,
      "rate_limited",
      "You have asked several times in a row. Try again in a minute.",
    ],
    [500, undefined, "The picks could not be filled. Try again."],
    [
      400,
      "not_configured",
      "No AI provider is set for this workspace. An admin sets one in Settings → AI provider.",
    ],
    [504, "timeout", "The AI provider did not answer in time. Try again."],
    [
      502,
      "provider",
      "The AI provider rejected its key. An admin can check it in Settings → AI provider.",
      "auth",
    ],
    [
      502,
      "provider",
      "The AI provider does not know its saved model. An admin can check it in Settings → AI provider.",
      "model",
    ],
    [502, "provider", "The AI provider could not be reached.", "unreachable"],
    [502, "provider", "The AI provider failed.", "other"],
  ])("words a %s %s", async (status, reason, words, code?: string) => {
    reply(status, { error: { details: { reason, code } } });
    await expect(fillPicks(input, signal)).rejects.toMatchObject({
      name: "Error",
      message: words,
      reason,
    });
  });
});

describe("askChart (#2845)", () => {
  const input = {
    connectionId: "c1",
    database: "",
    chartType: "bar",
    picked: false,
    query: "",
    filters: ["actor"],
    sentence: "movies",
  };
  const reply = (status: number, body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status })),
    );
  const signal = new AbortController().signal;

  it("posts the question and returns the answer", async () => {
    reply(200, { data: { cannot: "no sales here" } });
    await expect(askChart(input, signal)).resolves.toEqual({
      cannot: "no sales here",
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/ai/chat",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(input),
        signal,
      }),
    );
  });

  it.each([
    [
      422,
      "unusable",
      "The AI’s answer could not be used, so nothing changed. Ask in other words.",
    ],
    [
      400,
      "chart_not_written",
      "The AI cannot write a query for this chart yet.",
    ],
    [504, "timeout", "The AI provider did not answer in time. Try again."],
  ])("says why on %s %s", async (status, reason, message) => {
    reply(status, { error: { details: { reason } } });
    const error = await askChart(input, signal).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DescribeError);
    expect(error).toMatchObject({ message, reason });
  });
});

describe("a refusal that can never succeed (#2845)", () => {
  const input = {
    connectionId: "c1",
    database: "",
    chartType: "bar",
    picked: false,
    query: "",
    filters: [],
    sentence: "movies",
  };
  const fail = async (status: number, error: unknown) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status,
        json: async () => ({ error }),
      }),
    );
    return askChart(input, new AbortController().signal).catch(
      (e: unknown) => e,
    );
  };

  it("shows the route's own sentence for a request it does not accept", async () => {
    const message = "The query in the editor is too long to send.";
    expect(
      await fail(400, { code: "VALIDATION_ERROR", message }),
    ).toMatchObject({ message, final: true });
  });

  it.each([
    ["model_too_large", true],
    ["chart_not_written", true],
    ["database_override", true],
    ["rate_limited", false],
  ])("%s: %s", async (reason, final) => {
    expect(await fail(400, { details: { reason } })).toMatchObject({ final });
  });
});

describe("useOfferedModels (#2854)", () => {
  it("reads the ticked models from the same answer as the yes or no", async () => {
    const data = { available: true, models: [{ id: "a", name: "A" }] };
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ data, error: null, meta: null })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => [useDescribeAvailable(), useOfferedModels()] as const,
      { wrapper },
    );
    await waitFor(() => expect(result.current[1].data).toEqual(data.models));
    expect(result.current[0].data).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Summarise (#2852)", () => {
  it("reads the switch from the same answer as the rest", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: { available: true, summaries: true },
          error: null,
          meta: null,
        }),
      ),
    );
    const client = new QueryClient();
    const { result } = renderHook(() => useSummariesAllowed(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.data).toBe(true));
  });

  it.each([
    ["summaries_off", "Summaries are off."],
    ["query_failed", "The query could not be run, so nothing was sent."],
    ["no_rows", "The query returned no rows, so nothing was sent."],
    ["no_summary", "The AI’s answer was empty. Try again."],
    ["too_wide", "This result is too wide to summarise."],
  ])("words the refusal %s", async (reason, message) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: { details: { reason } } }, { status: 422 }),
      ),
    );
    await expect(
      askSummary(
        {
          connectionId: "c1",
          database: "",
          chartType: "bar",
          sentence: "s",
          query: "q",
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(message);
  });
});

describe("askChart: the words for a refused model (#2854)", () => {
  const refusal = async (
    details: Record<string, unknown>,
    ...model: [(string | undefined)?]
  ): Promise<string> => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { details } }), { status: 400 }),
      ),
    );
    const e = await askChart(
      {
        connectionId: "c1",
        database: "",
        chartType: "bar",
        sentence: "s",
        picked: false,
        query: "",
        filters: [],
        ...(model.length > 0 && { model: model[0] }),
      },
      new AbortController().signal,
    ).catch((error: unknown) => error);
    return (e as DescribeError).message;
  };
  const unknown = { reason: "provider", code: "model" };

  it("offers another pick when the person's model is unknown", async () => {
    const words = await refusal(unknown, "picked");
    expect(words).toContain("Pick another");
    expect(words).not.toContain("saved model");
  });

  it.each([
    ["no model key", []],
    ["a model key with nothing in it", [undefined]],
  ])(
    "points at the saved model when none was picked: %s",
    async (_n, model) => {
      expect(await refusal(unknown, ...model)).toContain("saved model");
    },
  );

  it("says a model is no longer offered", async () => {
    expect(await refusal({ reason: "model_not_offered" }, "gone")).toBe(
      "That model is no longer offered. Ask again.",
    );
  });
});
