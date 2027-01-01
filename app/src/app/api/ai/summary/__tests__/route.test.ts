import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { ProviderError } from "@/lib/ai/provider";
import {
  ModelNotOfferedError,
  ModelProviderNotConfiguredError,
} from "@/lib/ai/store";
import { encryptJson } from "@/lib/crypto/crypto";
import { QueueRejectedError, QueueTimeoutError } from "@/lib/query/scheduler";

process.env.ENCRYPTION_KEY = "ab".repeat(32);

const m = vi.hoisted(() => ({
  session: vi.fn(),
  row: vi.fn(),
  complete: vi.fn(),
  connections: vi.fn(),
  execute: vi.fn(),
  audit: vi.fn(),
  log: vi.fn(),
  priority: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: m.session }));
vi.mock("@/lib/logger", async (orig) => ({
  ...(await orig<typeof import("@/lib/logger")>()),
  apiLogger: { error: m.log, warn: m.log, info: m.log, debug: m.log },
  queryLogger: { error: m.log, warn: m.log, info: m.log, debug: m.log },
}));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/audit/audit", () => ({ auditRequest: m.audit }));
vi.mock("@/lib/ontology/grounding", async (orig) => ({
  ...(await orig<typeof import("@/lib/ontology/grounding")>()),
  getGroundingModel: async () => null,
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
// The read path itself runs; only the connector call is a fake.
vi.mock("@/lib/query/query-executor", async (orig) => ({
  ...(await orig<typeof import("@/lib/query/query-executor")>()),
  executeQuery: m.execute,
}));

const { POST } = await import("../route");
// The server's own query log, as a running server has it.
const { extensions } = await import("@/lib/extensions");
const { auditMiddleware } = await import("@/lib/query/middleware/audit");
extensions.queryMiddleware.register({
  id: "core:audit",
  middleware: auditMiddleware,
});
// What the scheduler would read off the query's context.
extensions.queryMiddleware.register({
  id: "test:priority",
  middleware: (ctx, next) => {
    m.priority(ctx.metadata.priority);
    return next();
  },
});
const chat = await import("../../chat/route");

const QUERY = "MATCH (p:Person) RETURN p.name AS name // QUERY-SECRET";
const body = (over: Record<string, unknown> = {}) => ({
  connectionId: "c1",
  chartType: "table",
  sentence: "who is there SENTENCE-SECRET",
  query: QUERY,
  params: { param_who: "Keanu" },
  ...over,
});
const post = (b: unknown) =>
  POST(makeRequest(b, "http://localhost/api/ai/summary"));
const people = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `ROW-SECRET-${i}` }));
const sent = () => m.complete.mock.calls[0][1] as string;
/** Every log line, an error's own message and stack included. */
const logged = () =>
  m.log.mock.calls
    .flat()
    .map((a) =>
      JSON.stringify(a, (_, v: unknown) =>
        v instanceof Error ? `${v.message} ${v.stack}` : v,
      ),
    )
    .join("\n");
const reasonOf = async (res: Response) => (await res.json()).error.details;
/** `complete()` for a request that carries rows: it says so, then answers. */
const answering =
  (answer: string | Error) =>
  async (...args: unknown[]) => {
    (args[4] as () => void)();
    if (answer instanceof Error) throw answer;
    return answer;
  };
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
  m.session.mockReset().mockResolvedValue(session());
  // Another tenant's row has the switch off.
  m.row.mockImplementation(async (tenantId: string) => ({
    id: "p",
    allowSummaries: tenantId === "t-1",
    models: [],
  }));
  m.connections.mockResolvedValue([
    {
      id: "c1",
      type: "neo4j",
      configEncrypted: encryptJson({ uri: "bolt://x" }),
    },
  ]);
  m.execute.mockResolvedValue({ data: people(37), truncated: false });
  m.complete.mockImplementation(
    answering("  Thirty-seven people ANSWER-SECRET.\n"),
  );
});

function refusedBeforeAnything() {
  expect(m.execute).not.toHaveBeenCalled();
  expect(m.complete).not.toHaveBeenCalled();
  expect(m.audit).not.toHaveBeenCalled();
}

describe("POST /api/ai/summary", () => {
  it("runs the query itself, read-only and capped, sends its rows and answers what was sent", async () => {
    const res = await post(body());
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      summary: "Thirty-seven people ANSWER-SECRET.",
      sent: 37,
      cut: false,
      cellsCut: false,
    });
    const [type, , query, options] = m.execute.mock.calls[0];
    expect(type).toBe("neo4j");
    expect(query).toEqual({ query: QUERY, params: { param_who: "Keanu" } });
    expect(options).toMatchObject({ accessMode: "READ", rowLimit: 201 });
    expect(sent()).toContain("who is there SENTENCE-SECRET");
    expect(sent()).toContain("ROW-SECRET-36");
    expect(sent()).not.toContain("QUERY-SECRET");
    expect(sent()).not.toContain("Keanu");
  });

  it("queues the query as interactive, the highest priority", async () => {
    await post(body());
    expect(m.priority.mock.calls).toEqual([[1]]);
  });

  it("sends 200 rows of a longer result, and says a long cell was cut", async () => {
    const data = [{ name: "x".repeat(300) }, ...people(200)];
    m.execute.mockResolvedValue({ data, truncated: false });
    const res = await post(body());
    expect((await res.json()).data).toMatchObject({
      sent: 200,
      cut: true,
      cellsCut: true,
    });
    expect(sent()).toContain("ROW-SECRET-198");
    expect(sent()).not.toContain("ROW-SECRET-199");
    expect(sent()).not.toContain("x".repeat(201));
  });

  it("ignores rows the body carries", async () => {
    const forged = [{ name: "FORGED" }];
    await post(body({ rows: forged, data: forged }));
    expect(sent()).not.toContain("FORGED");
    expect(sent()).toContain("ROW-SECRET-0");
  });

  it("audits who, which connection and that a summary was asked, and nothing else", async () => {
    await post(body());
    expect(m.audit).toHaveBeenCalledTimes(1);
    const entry = m.audit.mock.calls[0][1];
    expect(entry).toMatchObject({
      tenantId: "t-1",
      userId: expect.stringMatching(/^u-/),
      action: "query.generate",
      resourceId: "c1",
      details: { connectionId: "c1", chartType: "table", as: "summary" },
    });
    expect(JSON.stringify(entry)).not.toMatch(/SECRET|MATCH|Keanu/);
  });

  it("audits a request the provider then fails, since the rows left", async () => {
    m.complete.mockImplementation(
      answering(new ProviderError("unreachable", "down")),
    );
    const res = await post(body());
    expect(res.status).toBe(502);
    expect(m.audit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a reader", { role: "reader" }, {}, 403],
    ["a form widget", {}, { chartType: "form" }, 400],
    ["a database override", {}, { database: "other" }, 400],
    ["no query", {}, { query: "" }, 400],
    ["an over-long query", {}, { query: "x".repeat(8_001) }, 400],
  ])("refuses %s before anything runs", async (_, who, over, status) => {
    m.session.mockResolvedValue(session(who));
    expect((await post(body(over))).status).toBe(status);
    refusedBeforeAnything();
  });

  it.each([
    [{ id: "p", allowSummaries: false }, 403, "summaries_off"],
    [null, 400, "not_configured"],
  ])(
    "refuses with the provider row %j, whatever the body says",
    async (row, status, reason) => {
      m.row.mockResolvedValue(row);
      const res = await post(body({ allowSummaries: true }));
      expect(res.status).toBe(status);
      expect(await reasonOf(res)).toEqual({ reason });
      expect(m.row).toHaveBeenCalledWith("t-1");
      refusedBeforeAnything();
    },
  );

  it("does not find a connection the caller cannot use, another tenant's included", async () => {
    m.connections.mockResolvedValue([]);
    const res = await post(body({ connectionId: "theirs" }));
    expect(res.status).toBe(404);
    expect(m.connections).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t-1" }),
      ["theirs"],
    );
    refusedBeforeAnything();
  });

  it("shares the limit of 10 a minute with the chat", async () => {
    // One chat question, then summaries: nine more are all there is.
    const asked = { connectionId: "c1", chartType: "table", sentence: "s" };
    await chat.POST(
      makeRequest({ ...asked, picked: false }, "http://localhost/api/ai/chat"),
    );
    for (let i = 0; i < 9; i++) expect((await post(body())).status).toBe(200);
    const res = await post(body());
    expect(res.status).toBe(503);
    expect(await reasonOf(res)).toEqual({ reason: "rate_limited" });
    expect(m.execute).toHaveBeenCalledTimes(9);
  });

  it.each([
    [[{ id: "a" }, { id: "b" }], {}, "a"],
    [[{ id: "a" }, { id: "b" }], { model: "b" }, "b"],
    [[], {}, undefined],
  ])("answers with the chat's model (%j %j)", async (models, over, model) => {
    m.row.mockResolvedValue({ id: "p", allowSummaries: true, models });
    await post(body(over));
    expect(m.complete.mock.calls[0][3]).toBe(model);
  });

  it("refuses a model the admin did not tick", async () => {
    const res = await post(body({ model: "other" }));
    expect(await reasonOf(res)).toEqual({ reason: "model_not_offered" });
    refusedBeforeAnything();
  });

  // Unticked while the query ran: `complete` refuses on the row it sends with.
  it("refuses a model unticked before the send, and says so", async () => {
    m.complete.mockRejectedValue(new ModelNotOfferedError());
    const res = await post(body());
    expect(res.status).toBe(400);
    expect(await reasonOf(res)).toEqual({ reason: "model_not_offered" });
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("refuses a model id over 200 characters before the provider is read", async () => {
    const res = await post(body({ model: "m".repeat(201) }));
    expect(res.status).toBe(400);
    expect(m.row).not.toHaveBeenCalled();
    refusedBeforeAnything();
  });

  // Removed while the query ran: `complete` finds no row to send with.
  it("says no provider is saved when it is removed before the send", async () => {
    m.complete.mockRejectedValue(new ModelProviderNotConfiguredError());
    const res = await post(body());
    expect(res.status).toBe(400);
    expect(await reasonOf(res)).toEqual({ reason: "not_configured" });
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("sends nothing for a result with no rows", async () => {
    m.execute.mockResolvedValue({ data: [], truncated: false });
    const res = await post(body());
    expect(res.status).toBe(422);
    expect(await reasonOf(res)).toEqual({ reason: "no_rows" });
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("answers a refused query without the database's words, and logs none of them", async () => {
    m.execute.mockRejectedValue(new Error('invalid input: "ROW-SECRET-0"'));
    const res = await post(body());
    expect(res.status).toBe(422);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("query_failed");
    expect(text).not.toContain("SECRET");
    // The line is written, with the query and no words of the database's.
    expect(logged()).toContain("query_failed");
    expect(logged()).not.toContain("ROW-SECRET");
    expect(m.complete).not.toHaveBeenCalled();
  });

  // The query never ran: the scheduler's own 503, not "could not be run".
  it.each([
    ["a full queue", new QueueRejectedError("queue_full", "full"), "2"],
    ["a wait that ran out", new QueueTimeoutError(), "5"],
  ])("answers %s with 503 and when to retry", async (_n, error, after) => {
    m.execute.mockRejectedValue(error);
    const res = await post(body());
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe(after);
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("throws away an empty answer", async () => {
    m.complete.mockImplementation(answering("  \n "));
    const res = await post(body());
    expect(res.status).toBe(422);
    expect(await reasonOf(res)).toEqual({ reason: "no_summary" });
  });

  it("answers and logs an unexpected error without its words", async () => {
    m.complete.mockImplementation(answering(new Error("ROW-SECRET-0")));
    const res = await post(body());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("SECRET");
    expect(logged()).toContain("Summary failed");
    expect(logged()).not.toContain("ROW-SECRET");
  });
});

describe("POST /api/ai/summary: what the run gives (#2852)", () => {
  const request = (signal: AbortSignal) =>
    Object.assign(makeRequest(body(), "http://localhost/api/ai/summary"), {
      signal,
    });

  it("says cut when the connector's own cap was smaller", async () => {
    m.execute.mockResolvedValue({ data: people(100), truncated: true });
    const res = await post(body());
    expect((await res.json()).data).toMatchObject({ sent: 100, cut: true });
    expect(sent()).toContain("the first 100 of the result");
  });

  it("gives the query the browser's abort signal, and answers 499 once it has gone", async () => {
    const ctl = new AbortController();
    let given: AbortSignal | undefined;
    m.execute.mockImplementation(async (...args: unknown[]) => {
      given = (args[3] as { signal?: AbortSignal }).signal;
      ctl.abort();
      throw new Error("cancelled");
    });
    const res = await POST(request(ctl.signal));
    expect(given).toBe(ctl.signal);
    expect(res.status).toBe(499);
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("refuses a result too wide to send, and nothing leaves", async () => {
    const row = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`c${i}`, "x".repeat(200)]),
    );
    m.execute.mockResolvedValue({
      data: Array.from({ length: 200 }, () => row),
      truncated: false,
    });
    const res = await post(body());
    expect(res.status).toBe(422);
    expect(await reasonOf(res)).toEqual({ reason: "too_wide" });
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});
