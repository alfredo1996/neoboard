import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { ProviderError } from "@/lib/ai/provider";
import { MAX_MODEL_CHARS } from "@/lib/ai/generate-query";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  row: vi.fn(),
  complete: vi.fn(),
  grounding: vi.fn(),
  connections: vi.fn(),
  audit: vi.fn(),
  stored: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: m.session }));
vi.mock("next/server", () => nextResponseMockFactory());
// Only the real `complete()` reads this: `getProviderRow` is faked below.
vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {};
  for (const fn of ["select", "from", "leftJoin", "where"]) {
    chain[fn] = () => chain;
  }
  chain.limit = () => m.stored();
  return { db: chain };
});
vi.mock("@/lib/audit/audit", () => ({ auditRequest: m.audit }));
vi.mock("@/lib/ontology/grounding", async (orig) => ({
  ...(await orig<typeof import("@/lib/ontology/grounding")>()),
  getGroundingModel: m.grounding,
}));
vi.mock("@/lib/ontology/concepts", async (orig) => ({
  ...(await orig<typeof import("@/lib/ontology/concepts")>()),
  usableConnections: m.connections,
}));
vi.mock("@/lib/ai/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/store")>()),
  getProviderRow: m.row,
  complete: m.complete,
}));

const { POST } = await import("../route");

const term = (kind: string, key: string, parentKey = "") => ({
  kind,
  key,
  parentKey,
  displayName: "",
  description: "",
});
const MODEL = {
  version: "v",
  connection: { id: "c1", name: "Main", queryLanguage: "cypher" },
  terms: [term("entity", "Person"), term("property", "name", "entity:Person")],
  concepts: [],
};
const ANSWER =
  "Chart: table\n```cypher\nMATCH (p:Person) RETURN p.name AS name // QUERY-SECRET\n```\nSays: Lists people SAYS-SECRET.";
const body = (over: Record<string, unknown> = {}) => ({
  connectionId: "c1",
  chartType: "bar",
  picked: false,
  query: "",
  filters: [],
  sentence: "all the people SENTENCE-SECRET",
  ...over,
});
const post = (b: unknown) =>
  POST(makeRequest(b, "http://localhost/api/ai/chat"));
const system = () => m.complete.mock.calls[0][0] as string;
const reasonOf = async (res: Response) => (await res.json()).error.details;
let n = 0;
const session = (over: Record<string, unknown> = {}) => ({
  userId: `u-${++n}`,
  tenantId: "t-1",
  role: "creator",
  canWrite: true,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  // A new user per test: the rate limiter is per user and lives in the module.
  m.session.mockResolvedValue(session());
  m.row.mockResolvedValue({ id: "p" });
  m.grounding.mockResolvedValue(MODEL);
  m.connections.mockResolvedValue([{ id: "c1", type: "neo4j" }]);
  m.complete.mockResolvedValue(ANSWER);
});

describe("POST /api/ai/chat", () => {
  it("answers the chart, the query, the line and the names used, and audits no words", async () => {
    const res = await post(body());
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      chart: "table",
      query: "MATCH (p:Person) RETURN p.name AS name // QUERY-SECRET",
      says: "Lists people SAYS-SECRET.",
      terms: [
        { kind: "entity", key: "Person" },
        { kind: "property", key: "name" },
      ],
    });
    expect(m.complete.mock.calls[0][1]).toContain("SENTENCE-SECRET");
    expect(m.audit).toHaveBeenCalledTimes(1);
    const entry = m.audit.mock.calls[0][1];
    expect(entry).toMatchObject({
      tenantId: "t-1",
      action: "query.generate",
      resourceId: "c1",
      details: { connectionId: "c1", chartType: "any" },
    });
    expect(JSON.stringify(entry)).not.toMatch(/SECRET|MATCH/);
  });

  it("offers the types of the connection's connector", async () => {
    await post(body());
    expect(system()).toContain("\n- graph: ");
    m.connections.mockResolvedValue([{ id: "c1", type: "postgresql" }]);
    m.complete.mockClear();
    await post(body());
    expect(system()).not.toContain("\n- graph: ");
    expect(system()).toContain("\n- sunburst: ");
  });

  it("refuses an answer naming a chart the connection cannot draw", async () => {
    m.connections.mockResolvedValue([{ id: "c1", type: "postgresql" }]);
    m.complete.mockResolvedValue(ANSWER.replace("table", "graph"));
    const res = await post(body());
    expect(res.status).toBe(422);
    expect(await reasonOf(res)).toEqual({ reason: "unusable" });
  });

  it("sends the picked type, the query in use and the filter names", async () => {
    await post(body({ picked: true }));
    expect(system()).toContain("The widget is a bar chart.");
    m.complete.mockClear();
    await post(body({ query: "RETURN 1 AS IN_USE", filters: ["actor"] }));
    expect(system()).toContain("You change the query");
    expect(system()).toContain("$param_actor");
    expect(m.complete.mock.calls[0][1]).toContain("RETURN 1 AS IN_USE");
  });

  it("lets a filter of the dashboard be read and refuses any other", async () => {
    m.complete.mockResolvedValue(
      ANSWER.replace("RETURN", "WHERE p.name = $param_actor RETURN"),
    );
    expect((await post(body({ filters: ["actor"] }))).status).toBe(200);
    const res = await post(body({ filters: ["year"] }));
    expect(res.status).toBe(422);
  });

  it("answers the AI's own reason when it cannot", async () => {
    m.complete.mockResolvedValue("Cannot: there are no sales here.");
    const res = await post(body());
    expect((await res.json()).data).toEqual({
      cannot: "there are no sales here.",
    });
  });

  it.each([
    ["a reader", { role: "reader" }, {}, 403],
    ["the form chart type", {}, { chartType: "form" }, 400],
    ["a type the chat does not write", {}, { chartType: "gantt" }, 400],
    ["an empty sentence", {}, { sentence: "   " }, 400],
    ["a sentence over 500 characters", {}, { sentence: "x".repeat(501) }, 400],
    ["a filter name that is not a name", {}, { filters: ["a b"] }, 400],
    ["a query too long to send", {}, { query: "x".repeat(8_001) }, 400],
    ["a named database", {}, { database: "other" }, 400],
  ])("refuses %s and calls no provider", async (_n, who, over, status) => {
    m.session.mockResolvedValue(session(who));
    expect((await post(body(over))).status).toBe(status);
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("takes tenant and user from the session, not the body", async () => {
    await post(body({ tenantId: "t-evil", userId: "u-evil" }));
    expect(m.row).toHaveBeenCalledWith("t-1");
    expect(m.audit.mock.calls[0][1]).toMatchObject({ tenantId: "t-1" });
  });

  it("answers 404 for a connection that is not the caller's", async () => {
    m.grounding.mockResolvedValue(null);
    expect((await post(body())).status).toBe(404);
    expect(m.complete).not.toHaveBeenCalled();
  });

  it("says so when no provider is saved", async () => {
    m.row.mockResolvedValue(null);
    const res = await post(body());
    expect(await reasonOf(res)).toEqual({ reason: "not_configured" });
    expect(m.complete).not.toHaveBeenCalled();
  });

  it("does not send a Model too large", async () => {
    m.grounding.mockResolvedValue({
      ...MODEL,
      terms: [term("entity", "x".repeat(MAX_MODEL_CHARS))],
    });
    const res = await post(body());
    expect(res.status).toBe(413);
    expect(await reasonOf(res)).toMatchObject({ reason: "model_too_large" });
    expect(m.complete).not.toHaveBeenCalled();
  });

  it("answers 504 when the provider is too slow", async () => {
    m.complete.mockRejectedValue(new ProviderError("timeout", "slow"));
    const res = await post(body());
    expect(res.status).toBe(504);
    expect(await reasonOf(res)).toEqual({ reason: "timeout" });
  });

  it("stops the eleventh question of a minute", async () => {
    const same = session();
    m.session.mockResolvedValue(same);
    for (let i = 0; i < 10; i++) expect((await post(body())).status).toBe(200);
    const res = await post(body());
    expect(res.status).toBe(503);
    expect(await reasonOf(res)).toEqual({ reason: "rate_limited" });
    expect(m.complete).toHaveBeenCalledTimes(10);
  });
});

describe("POST /api/ai/chat and what it keeps and accepts (#2845)", () => {
  it("accepts the widget's own type, though the chat does not choose it", async () => {
    m.complete.mockResolvedValue(ANSWER.replace("table", "json"));
    const res = await post(body({ chartType: "json", query: "RETURN 1" }));
    expect(res.status).toBe(200);
    expect((await res.json()).data.chart).toBe("json");
  });

  it("says when the dashboard has too many filter names", async () => {
    const filters = Array.from({ length: 101 }, (_, i) => `f${i}`);
    const res = await post(body({ filters }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe(
      "The dashboard has too many filter names to send.",
    );
    expect(m.complete).not.toHaveBeenCalled();
  });
});

describe("POST /api/ai/chat: the model asked for (#2854)", () => {
  const ticked = { id: "p", models: [{ id: "first" }, { id: "second" }] };
  const used = () => m.complete.mock.calls[0][3] as string | undefined;

  it.each([
    ["a ticked one", "second", "second"],
    ["none sent: the first ticked", undefined, "first"],
  ])("uses %s", async (_n, model, want) => {
    m.row.mockResolvedValue(ticked);
    const res = await post(body(model ? { model } : {}));
    expect(res.status).toBe(200);
    expect(used()).toBe(want);
  });

  it("leaves the typed model when none is ticked", async () => {
    m.row.mockResolvedValue({ id: "p", models: [] });
    expect((await post(body())).status).toBe(200);
    expect(used()).toBeUndefined();
  });

  it.each([
    ["one that is not ticked", ticked.models, undefined],
    ["any, with none ticked", [], undefined],
    ["a prefix of a ticked one", ticked.models, "sec"],
    ["a ticked one in other case", ticked.models, "SECOND"],
    ["a ticked one with spaces around", ticked.models, " second "],
  ])("refuses %s, and asks the provider nothing", async (_n, models, asked) => {
    m.row.mockResolvedValue({ id: "p", models });
    const res = await post(body({ model: asked ?? "third" }));
    expect(res.status).toBe(400);
    expect(await reasonOf(res)).toEqual({ reason: "model_not_offered" });
    expect(m.complete).not.toHaveBeenCalled();
  });

  it("refuses a model ticked by another tenant only", async () => {
    m.session.mockResolvedValue(session({ tenantId: "t-2" }));
    m.row.mockImplementation(async (tenantId: string) =>
      tenantId === "t-1" ? ticked : { id: "q", models: [{ id: "theirs" }] },
    );
    expect((await post(body({ model: "second" }))).status).toBe(400);
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.row.mock.calls.every(([t]) => t === "t-2")).toBe(true);
  });
});

describe("POST /api/ai/chat: the audit row (#2852)", () => {
  // Only a request that carries rows is audited before the provider answers.
  it("writes none when the provider fails", async () => {
    m.complete.mockRejectedValue(new ProviderError("unreachable", "down"));
    expect((await post(body())).status).toBe(502);
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe("POST /api/ai/chat: the provider changes before the send (#2854)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["no longer ticks the model: nothing is sent", "b", 400, 0],
    ["still ticks it: the model is sent", "a", 200, 1],
  ])("the row then %s", async (_n, tickedThen, status, calls) => {
    const reason = status === 400 ? "model_not_offered" : undefined;
    const actual =
      await vi.importActual<typeof import("@/lib/ai/store")>("@/lib/ai/store");
    m.complete.mockImplementation(actual.complete);
    // Ticked when the route looks; the row read for the send is another.
    m.row.mockResolvedValue({ id: "p", models: [{ id: "a" }] });
    m.stored.mockResolvedValue([
      {
        kind: "openai-compatible",
        baseUrl: "https://b.example/v1",
        credentialsEncrypted: null,
        model: "typed",
        models: [{ id: tickedThen }],
      },
    ]);
    const fetched = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: ANSWER } }] }),
        ),
    );
    vi.stubGlobal("fetch", fetched);
    const res = await post(body({ model: "a" }));
    expect(res.status).toBe(status);
    expect(fetched).toHaveBeenCalledTimes(calls);
    expect((await res.json()).error?.details.reason).toBe(reason);
  });
});
