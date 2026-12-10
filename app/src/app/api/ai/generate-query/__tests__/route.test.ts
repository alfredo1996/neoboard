import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { ProviderError } from "@/lib/ai/provider";
import { MAX_MODEL_CHARS } from "@/lib/ai/generate-query";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  row: vi.fn(),
  complete: vi.fn(),
  grounding: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: m.session }));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/audit/audit", () => ({ auditRequest: m.audit }));
vi.mock("@/lib/ontology/grounding", async (orig) => ({
  ...(await orig<typeof import("@/lib/ontology/grounding")>()),
  getGroundingModel: m.grounding,
}));
vi.mock("@/lib/ai/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/store")>()),
  getProviderRow: m.row,
  complete: m.complete,
}));

const { GET, POST } = await import("../route");

const MODEL = {
  version: "v",
  connection: { id: "c1", name: "Main", queryLanguage: "cypher" },
  terms: [
    {
      kind: "entity",
      key: "Person",
      parentKey: "",
      displayName: "",
      description: "",
    },
    {
      kind: "property",
      key: "name",
      parentKey: "entity:Person",
      displayName: "",
      description: "",
    },
  ],
  concepts: [],
};
const ANSWER = "```cypher\nMATCH (p:Person) RETURN p.name AS name\n```";
const body = (over: Record<string, unknown> = {}) => ({
  connectionId: "c1",
  chartType: "table",
  sentence: "all the people SENTENCE-SECRET",
  ...over,
});
const req = (b: unknown) =>
  makeRequest(b, "http://localhost/api/ai/generate-query");
let n = 0;

beforeEach(() => {
  vi.clearAllMocks();
  // A new user per test: the rate limiter is per user and lives in the module.
  m.session.mockResolvedValue({
    userId: `u-${++n}`,
    tenantId: "t-1",
    role: "creator",
    canWrite: true,
  });
  m.row.mockResolvedValue({ id: "p" });
  m.grounding.mockResolvedValue(MODEL);
  m.complete.mockResolvedValue(ANSWER);
});

describe("GET /api/ai/generate-query", () => {
  it.each([
    [{ id: "p" }, true],
    [null, false],
  ])("says whether a provider is saved (%j)", async (row, available) => {
    m.row.mockResolvedValue(row);
    const res = await GET();
    expect((await res.json()).data).toEqual({ available });
    expect(m.row).toHaveBeenCalledWith("t-1");
  });
});

describe("POST /api/ai/generate-query", () => {
  it("returns the query and the model terms found, and audits without the text", async () => {
    const res = await POST(req(body()));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      query: "MATCH (p:Person) RETURN p.name AS name",
      terms: [
        { kind: "entity", key: "Person" },
        { kind: "property", key: "name" },
      ],
    });
    const [system, prompt, signal] = m.complete.mock.calls[0];
    expect(prompt).toContain("SENTENCE-SECRET");
    expect(system).toContain("cypher");
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(m.audit).toHaveBeenCalledTimes(1);
    const entry = m.audit.mock.calls[0][1];
    expect(entry).toMatchObject({
      tenantId: "t-1",
      action: "query.generate",
      details: { connectionId: "c1", chartType: "table" },
    });
    expect(JSON.stringify(entry)).not.toMatch(/SENTENCE-SECRET|MATCH/);
  });

  it.each([
    ["a reader", { role: "reader" }, body(), 403],
    ["the form chart type", {}, body({ chartType: "form" }), 400],
    ["an empty sentence", {}, body({ sentence: "   " }), 400],
    [
      "a sentence over 500 characters",
      {},
      body({ sentence: "x".repeat(501) }),
      400,
    ],
  ])("refuses %s and calls no model", async (_n, session, b, status) => {
    m.session.mockResolvedValue({
      userId: `u-${++n}`,
      tenantId: "t-1",
      role: "creator",
      ...session,
    });
    expect((await POST(req(b))).status).toBe(status);
    expect(m.complete).not.toHaveBeenCalled();
  });

  it("answers 404 for a connection the user cannot use", async () => {
    m.grounding.mockResolvedValue(null);
    expect((await POST(req(body()))).status).toBe(404);
    expect(m.complete).not.toHaveBeenCalled();
  });

  it("says no provider is saved, without reading the model", async () => {
    m.row.mockResolvedValue(null);
    const res = await POST(req(body()));
    expect((await res.json()).error.details.reason).toBe("not_configured");
    expect(m.grounding).not.toHaveBeenCalled();
  });

  it("refuses a model over the limit with its term count and sends nothing", async () => {
    m.grounding.mockResolvedValue({
      ...MODEL,
      terms: [
        { ...MODEL.terms[0], description: "d".repeat(MAX_MODEL_CHARS) },
        MODEL.terms[1],
      ],
    });
    const res = await POST(req(body()));
    expect((await res.json()).error.details).toEqual({
      reason: "model_too_large",
      terms: 2,
    });
    expect(m.complete).not.toHaveBeenCalled();
  });

  it("refuses an answer that is not one query, never shows its text", async () => {
    m.complete.mockResolvedValue("Sure! I cannot do that. PROVIDER-PROSE");
    const res = await POST(req(body()));
    const text = JSON.stringify(await res.json());
    expect(res.status).toBe(422);
    expect(text).toContain("not_a_query");
    expect(text).not.toContain("PROVIDER-PROSE");
  });

  it.each([
    ["timeout", "timeout"],
    ["auth", "provider"],
  ] as const)(
    "a provider %s error becomes reason %s without its text",
    async (code, reason) => {
      m.complete.mockRejectedValue(new ProviderError(code, "KEY-sk-123"));
      const res = await POST(req(body()));
      const text = JSON.stringify(await res.json());
      expect(text).toContain(`"reason":"${reason}"`);
      expect(text).not.toContain("KEY-sk-123");
    },
  );

  it("refuses the 11th generation of one user in a minute", async () => {
    m.session.mockResolvedValue({
      userId: "burst",
      tenantId: "t-1",
      role: "creator",
    });
    for (let i = 0; i < 10; i++)
      expect((await POST(req(body()))).status).toBe(200);
    const res = await POST(req(body()));
    expect(res.status).toBe(503);
    expect((await res.json()).error.details.reason).toBe("rate_limited");
    expect(m.complete).toHaveBeenCalledTimes(10);
  });
});
