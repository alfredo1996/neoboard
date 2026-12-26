import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { registerConnector } from "@neoboard/connection";
import type { ConnectorPlugin, QueryBuilder } from "@neoboard/connection";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { ProviderError } from "@/lib/ai/provider";
import { GENERATE_TIMEOUT_MS, MAX_MODEL_CHARS } from "@/lib/ai/generate-query";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  row: vi.fn(),
  complete: vi.fn(),
  grounding: vi.fn(),
  visible: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: m.session }));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/audit/audit", () => ({ auditRequest: m.audit }));
vi.mock("@/lib/ontology/grounding", async (orig) => ({
  ...(await orig<typeof import("@/lib/ontology/grounding")>()),
  getGroundingModel: m.grounding,
}));
vi.mock("@/lib/ontology/visible-model", () => ({ getVisibleModel: m.visible }));
vi.mock("@/lib/ai/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/store")>()),
  getProviderRow: m.row,
  complete: m.complete,
}));

const { POST } = await import("../route");

const TERMS = [
  { kind: "entity" as const, key: "Widget", parentKey: "" },
  { kind: "property" as const, key: "colour", parentKey: "entity:Widget" },
];
const GROUNDING = {
  version: "v",
  connection: { id: "c1", name: "Main", queryLanguage: "cypher" },
  terms: TERMS.map((t) => ({ ...t, displayName: "", description: "" })),
  concepts: [],
};
const STEPS: QueryBuilder["steps"] = {
  follow: false,
  filter: true,
  typedValues: true,
  measures: ["count"],
  path: false,
  sort: true,
  rows: true,
};
const builder: QueryBuilder = {
  steps: STEPS,
  options: (path) => [
    {
      entity: path.start,
      count: true,
      fields: [
        {
          field: "colour",
          group: true,
          filter: true,
          valueType: "text",
          measures: [],
        },
      ],
    },
  ],
  build: () => "BUILT",
};
const base = (type: string): ConnectorPlugin => ({
  type,
  label: type,
  category: "database",
  fields: [],
  createModule: () => ({}) as never,
});

beforeAll(() => {
  registerConnector({ ...base("fill-none") });
  registerConnector({ ...base("fill-full"), queryBuilder: builder });
  registerConnector({
    ...base("fill-broken"),
    queryBuilder: {
      ...builder,
      build: () => {
        throw new Error("boom near Widget");
      },
    },
  });
});

const PICKS = {
  path: { start: "Widget", steps: [] },
  shape: "measureByGroup",
  group: { step: 0, field: "colour" },
  measure: { fn: "count", step: 0 },
};
const ANSWER = JSON.stringify({ picks: PICKS });
const SENTENCE = "widgets by colour SENTENCE-SECRET";
const body = (over: Record<string, unknown> = {}) => ({
  connectionId: "c1",
  chartType: "bar",
  sentence: SENTENCE,
  ...over,
});
const req = (b: unknown) =>
  makeRequest(b, "http://localhost/api/ai/fill-picks");
const visibleAs = (type: string) => ({ type, terms: TERMS, visible: TERMS });
const session = (over: Record<string, unknown> = {}) => ({
  // A new user per test: the rate limiter is per user and outlives a test.
  userId: `fill-${++n}`,
  tenantId: "t-1",
  role: "creator",
  ...over,
});
let n = 0;
const reasonOf = async (res: Response) =>
  (await res.json()).error.details.reason as string;

beforeEach(() => {
  vi.clearAllMocks();
  m.session.mockResolvedValue(session());
  m.row.mockResolvedValue({ id: "p" });
  m.grounding.mockResolvedValue(GROUNDING);
  m.visible.mockResolvedValue(visibleAs("fill-full"));
  m.complete.mockResolvedValue(ANSWER);
});

describe("POST /api/ai/fill-picks (#2663)", () => {
  it("answers the picks and whether the rows are ours, and audits without the text", async () => {
    const res = await POST(req(body()));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      picks: {
        ...PICKS,
        sort: { by: "measure", direction: "desc" },
        rows: 1000,
      },
      unsaidRows: true,
    });
    const [system, prompt] = m.complete.mock.calls[0];
    expect(system).toContain("You never write a query.");
    expect(prompt).toContain(SENTENCE);
    expect(m.visible).toHaveBeenCalledWith(expect.anything(), "c1");
    expect(m.audit).toHaveBeenCalledTimes(1);
    expect(m.audit.mock.calls[0][1]).toEqual({
      tenantId: "t-1",
      userId: expect.any(String),
      action: "query.generate",
      resourceType: "connection",
      resourceId: "c1",
      details: { connectionId: "c1", chartType: "bar", as: "picks" },
    });
  });

  it("asks for everything as the caller, in the caller's tenant", async () => {
    const user = session({ tenantId: "t-9" });
    m.session.mockResolvedValue(user);
    expect((await POST(req(body()))).status).toBe(200);
    expect(m.row).toHaveBeenCalledWith("t-9");
    expect(m.visible).toHaveBeenCalledWith(user, "c1");
    expect(m.grounding).toHaveBeenCalledWith(user, "c1");
  });

  it("hands the provider the 60 second signal", async () => {
    const timer = new AbortController();
    const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
    await POST(req(body()));
    const given = m.complete.mock.calls[0][2] as AbortSignal;
    expect(given.aborted).toBe(false);
    timer.abort();
    expect(given.aborted).toBe(true);
    spy.mockRestore();
  });

  it("never echoes an error's own words", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    m.complete.mockRejectedValue(new Error("relation Widget is SECRET"));
    const res = await POST(req(body()));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/Widget|SECRET/);
    spy.mockRestore();
  });

  it("answers a misfit as a 200", async () => {
    m.complete.mockResolvedValue(
      '{"misfit":{"part":"by colour","reason":"computed"}}',
    );
    const res = await POST(req(body()));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      misfit: { part: "by colour", reason: "computed" },
    });
    expect(m.audit).toHaveBeenCalledTimes(1);
  });

  it("refuses an answer that is not picks, and says neither why nor what", async () => {
    m.complete.mockResolvedValue(
      JSON.stringify({ picks: { ...PICKS, path: { start: "Hidden" } } }),
    );
    const res = await POST(req(body()));
    expect(res.status).toBe(422);
    const out = await res.json();
    expect(out.error.details).toEqual({ reason: "not_picks" });
    expect(JSON.stringify(out)).not.toMatch(/Hidden|parse|check/);
    expect(m.audit).toHaveBeenCalledTimes(1);
  });

  it("logs and audits nothing of the sentence, the answer or a builder's own words", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (k) => vi.spyOn(console, k).mockImplementation(() => {}),
    );
    try {
      await POST(req(body()));
      m.complete.mockResolvedValue("PROSE-SECRET");
      await POST(req(body()));
      m.complete.mockResolvedValue(ANSWER);
      m.visible.mockResolvedValue(visibleAs("fill-broken"));
      const res = await POST(req(body()));
      expect(res.status).toBe(500);
      expect((await res.json()).error.message).toBe("Internal server error");
      const said = JSON.stringify([
        spies.map((s) => s.mock.calls.map((c) => c.map(String))),
        m.audit.mock.calls.map((c) => c[1]),
      ]);
      expect(said).not.toMatch(/SENTENCE-SECRET|PROSE-SECRET|colour|Widget/);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it.each<[string, string, string]>([
    ["a chart Build writes nothing for", "json", "fill-full"],
    ["a connector without a builder", "bar", "fill-none"],
    ["a chart the builder has no shape for", "graph", "fill-full"],
  ])(
    "refuses %s, before the limit and any model call",
    async (_n, chartType, type) => {
      m.visible.mockResolvedValue(visibleAs(type));
      const user = session();
      m.session.mockResolvedValue(user);
      for (let i = 0; i < 11; i++) {
        const res = await POST(req(body({ chartType })));
        expect(res.status).toBe(400);
        expect(await reasonOf(res)).toBe("cannot_draw");
      }
      expect(m.complete).not.toHaveBeenCalled();
      expect(m.audit).not.toHaveBeenCalled();
      // None of them used up the user's minute.
      m.visible.mockResolvedValue(visibleAs("fill-full"));
      expect((await POST(req(body()))).status).toBe(200);
    },
  );

  it.each<[string, Record<string, unknown>, Record<string, unknown>, number]>([
    ["a reader", { role: "reader" }, {}, 403],
    ["the form chart type", {}, { chartType: "form" }, 400],
    ["an empty sentence", {}, { sentence: " " }, 400],
    ["its own database", {}, { database: "other" }, 400],
  ])("refuses %s and calls no model", async (_n, who, over, status) => {
    m.session.mockResolvedValue(session(who));
    expect((await POST(req(body(over)))).status).toBe(status);
    expect(m.complete).not.toHaveBeenCalled();
  });

  it.each<[string, () => void, number, string]>([
    ["no provider", () => m.row.mockResolvedValue(null), 400, "not_configured"],
    [
      "a model too large",
      () =>
        m.grounding.mockResolvedValue({
          ...GROUNDING,
          terms: [
            {
              ...GROUNDING.terms[0],
              description: "d".repeat(MAX_MODEL_CHARS),
            },
          ],
        }),
      413,
      "model_too_large",
    ],
    [
      "a provider that is late",
      () => m.complete.mockRejectedValue(new ProviderError("timeout", "K")),
      504,
      "timeout",
    ],
    [
      "a provider that fails",
      () => m.complete.mockRejectedValue(new ProviderError("auth", "K")),
      502,
      "provider",
    ],
  ])("says %s as generate-query does", async (_n, arrange, status, reason) => {
    arrange();
    const res = await POST(req(body()));
    expect(res.status).toBe(status);
    expect(await reasonOf(res)).toBe(reason);
  });

  it("answers 404 for a connection the user cannot use", async () => {
    m.visible.mockResolvedValue(null);
    expect((await POST(req(body()))).status).toBe(404);
    expect(m.complete).not.toHaveBeenCalled();
  });

  it("gives the provider 60 seconds, and answers 499 when the caller leaves", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    const gone = new AbortController();
    m.complete.mockImplementation(async () => {
      gone.abort();
      throw new DOMException("aborted", "AbortError");
    });
    const res = await POST({ ...req(body()), signal: gone.signal } as Request);
    expect(res.status).toBe(499);
    expect(spy).toHaveBeenCalledWith(GENERATE_TIMEOUT_MS);
    spy.mockRestore();
  });

  it("shares the 10 a minute with Describe, even from its own bundle", async () => {
    m.session.mockResolvedValue(session());
    m.complete.mockResolvedValue("```\nMATCH 1\n```");
    // A production build gives each route its own copy of a module (#1888).
    vi.resetModules();
    const describeRoute = await import("../../generate-query/route");
    vi.resetModules();
    const fillRoute = await import("../route");
    // The fresh copy has a fresh connector registry too.
    const copy = await import("@neoboard/connection");
    copy.registerConnector({ ...base("fill-full"), queryBuilder: builder });
    for (let i = 0; i < 5; i++) {
      expect((await describeRoute.POST(req(body()))).status).toBe(200);
      expect((await fillRoute.POST(req(body()))).status).toBe(422);
    }
    const res = await fillRoute.POST(req(body()));
    expect(res.status).toBe(503);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await reasonOf(res)).toBe("rate_limited");
    expect(await reasonOf(await describeRoute.POST(req(body())))).toBe(
      "rate_limited",
    );
  });
});
