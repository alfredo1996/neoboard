import { describe, it, expect, vi, beforeEach } from "vitest";

// Seams: the HTTP route (real SDK server, real JSON-RPC), the session, the
// database rows, runPipeline's context, and the audit row.
const mockRequireSession = vi.fn();
const mockSelectRows = vi.fn<() => unknown[]>();
const mockAuditRequest = vi.fn();
const mockExecuteQuery = vi.fn();
const mockGrounding = vi.fn();
const mockListDashboards = vi.fn();
const mockListConnections = vi.fn();
const mockLogError = vi.fn();
let connectorKnown = true;
const pipelineCtxs: Array<Record<string, unknown>> = [];
const whereConditions: unknown[] = [];
let pipelineError: Error | undefined;

class UnauthorizedError extends Error {}
class GroundingStructureUnavailableError extends Error {}

vi.mock("@/lib/auth/session", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/auth/errors", () => ({
  UnauthorizedError,
  ForbiddenError: class extends Error {},
}));
vi.mock("@/lib/db/connection-access", async () => {
  const { sql } = await import("drizzle-orm");
  return { usableConnection: () => sql`usable_marker` };
});
vi.mock("@/lib/db", () => {
  const chain = {
    from: () => chain,
    where: (condition: unknown) => {
      whereConditions.push(condition);
      return chain;
    },
    limit: () => Promise.resolve(mockSelectRows()),
  };
  return { db: { select: () => chain } };
});
vi.mock("@/lib/crypto/crypto", () => ({
  decryptJson: () => ({ host: "h", database: "default-db" }),
}));
vi.mock("@/lib/logger", () => {
  const stub: Record<string, unknown> = {
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: mockLogError,
    child: () => stub,
  };
  return { logger: stub, queryLogger: stub, authLogger: stub, apiLogger: stub };
});
vi.mock("@/lib/audit/audit", () => ({ auditRequest: mockAuditRequest }));
// The five built-in tools are under test here; saved-tools.test.ts has the rest.
vi.mock("@/lib/mcp/saved-tools", () => ({
  registerSavedTools: async () => {},
}));
vi.mock("@/lib/query/query-executor", () => ({
  executeQuery: mockExecuteQuery,
  toConnectorAccessMode: (m: string) => (m === "write" ? "WRITE" : "READ"),
}));
vi.mock("@/lib/query/pipeline", () => ({
  runPipeline: async (
    ctx: Record<string, unknown>,
    core: (c: Record<string, unknown>) => Promise<unknown>,
  ) => {
    pipelineCtxs.push(ctx);
    if (pipelineError) throw pipelineError;
    return core(ctx);
  },
}));
vi.mock("@/lib/ontology/grounding", () => ({
  getGroundingModel: mockGrounding,
  GroundingStructureUnavailableError,
}));
vi.mock("@/lib/dashboard/list-dashboards", () => ({
  listDashboards: mockListDashboards,
}));
vi.mock("@/lib/connector/visible-connections", () => ({
  listVisibleConnections: mockListConnections,
}));
vi.mock("@neoboard/connection", async (orig) => ({
  ...(await orig<object>()),
  getConnector: (t: string) =>
    connectorKnown ? { queryLanguage: `lang-of-${t}` } : undefined,
}));

const session = {
  userId: "u1",
  tenantId: "t1",
  role: "creator",
  canWrite: true,
};
const KEY = "Bearer nb_abc";
const connectionRow = {
  id: "c1",
  type: "some-type",
  configEncrypted: "x",
  allowPerCardDb: false,
};

function post(body: unknown, authorization: string | null = KEY) {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}
const rpc = (method: string, params?: unknown, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
});

describe("/api/mcp", () => {
  let route: typeof import("../route");

  async function callTool(name: string, args: unknown = {}) {
    const res = await route.POST(
      post(rpc("tools/call", { name, arguments: args })),
    );
    const result = (await res.json()).result;
    const text = result?.content?.[0]?.text as string;
    return {
      isError: result?.isError === true,
      text,
      data: result?.isError ? undefined : JSON.parse(text),
    };
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    pipelineCtxs.length = 0;
    whereConditions.length = 0;
    connectorKnown = true;
    pipelineError = undefined;
    mockRequireSession.mockResolvedValue(session);
    mockSelectRows.mockReturnValue([connectionRow]);
    mockExecuteQuery.mockResolvedValue({
      data: [{ n: 1 }],
      truncated: false,
      rowLimit: 100,
    });
    route = await import("../route");
  });

  describe("authentication (AC1, AC2)", () => {
    it.each([
      ["no header", null],
      ["a non-nb_ bearer token", "Bearer abc"],
      ["basic auth", "Basic nb_abc"],
      // The key parser behind requireSession() is case-sensitive too: a gate
      // that let this through would fall back to the cookie session.
      ["a lower-case scheme", "bearer nb_abc"],
    ])(
      "answers 401 for %s, even with a valid session cookie",
      async (_n, h) => {
        // requireSession would succeed (a cookie session); the route must not ask.
        const res = await route.POST(post(rpc("tools/list"), h));
        expect(res.status).toBe(401);
        expect(mockRequireSession).not.toHaveBeenCalled();
      },
    );

    it("answers 401 when the key is wrong, expired or the user disabled", async () => {
      mockRequireSession.mockRejectedValue(new UnauthorizedError());
      const res = await route.POST(
        post(rpc("tools/call", { name: "ping", arguments: {} })),
      );
      expect(res.status).toBe(401);
      // No tool ran for the refused key, whatever other credentials came along.
      expect(mockAuditRequest).not.toHaveBeenCalled();
    });

    it.each(["GET", "DELETE"] as const)("answers 405 to %s", async (method) => {
      const res = route[method]();
      expect(res.status).toBe(405);
    });
  });

  it("lists exactly the five read-only tools (AC3)", async () => {
    const res = await route.POST(post(rpc("tools/list")));
    const names = (await res.json()).result.tools.map(
      (t: { name: string }) => t.name,
    );
    expect(names.sort()).toEqual([
      "get_schema",
      "list_connections",
      "list_dashboards",
      "ping",
      "run_query",
    ]);
  });

  it("ping answers ok and the app version", async () => {
    const { data } = await callTool("ping");
    expect(data).toEqual({ ok: true, version: expect.any(String) });
  });

  it("takes tenant and user from the key's session, never from an argument (AC4)", async () => {
    mockListDashboards.mockResolvedValue({ rows: [], total: 0 });
    await callTool("list_dashboards", { tenantId: "other" });
    expect(mockListDashboards).toHaveBeenCalledWith(session, {
      limit: 50,
      offset: 0,
    });
  });

  it("list_dashboards pages by `page` and returns the agreed fields", async () => {
    mockListDashboards.mockResolvedValue({
      rows: [
        {
          id: "d1",
          name: "Sales",
          description: "d",
          tags: ["a"],
          updatedAt: "2026-01-01T00:00:00.000Z",
          pageCount: 2,
          widgetCount: 5,
          ownerName: "secret-not-returned",
        },
      ],
      total: 7,
    });
    const { data } = await callTool("list_dashboards", { limit: 3, page: 3 });
    expect(mockListDashboards).toHaveBeenCalledWith(session, {
      limit: 3,
      offset: 6,
    });
    expect(data).toEqual({
      dashboards: [
        {
          id: "d1",
          name: "Sales",
          description: "d",
          tags: ["a"],
          updatedAt: "2026-01-01T00:00:00.000Z",
          pageCount: 2,
          widgetCount: 5,
        },
      ],
      total: 7,
      page: 3,
      limit: 3,
    });
  });

  it("list_connections returns id, name, type and the registry's query language, no address", async () => {
    mockListConnections.mockResolvedValue({
      rows: [
        { id: "c1", name: "Main", type: "some-type", displayAddress: "h:1" },
      ],
      total: 1,
    });
    const { data, text } = await callTool("list_connections");
    expect(data).toEqual({
      connections: [
        {
          id: "c1",
          name: "Main",
          type: "some-type",
          queryLanguage: "lang-of-some-type",
        },
      ],
      total: 1,
    });
    expect(text).not.toContain("h:1");
  });

  describe("get_schema (AC6)", () => {
    it("returns the grounding model", async () => {
      mockGrounding.mockResolvedValue({ version: "v", terms: [] });
      const { data } = await callTool("get_schema", { connectionId: "c1" });
      expect(mockGrounding).toHaveBeenCalledWith(session, "c1");
      expect(data).toEqual({
        version: "v",
        terms: [],
        scope: "default database",
      });
    });

    it("answers 'not found' for an unusable connection", async () => {
      mockGrounding.mockResolvedValue(null);
      const r = await callTool("get_schema", { connectionId: "nope" });
      expect(r.isError).toBe(true);
      expect(r.text).toBe("Connection not found");
    });

    it("names the connection when its structure cannot be read", async () => {
      mockGrounding.mockRejectedValue(new GroundingStructureUnavailableError());
      const r = await callTool("get_schema", { connectionId: "c1" });
      expect(r.isError).toBe(true);
      expect(r.text).toBe("The structure of connection c1 cannot be read");
    });
  });

  // A reader's key runs saved queries only (#1794).
  describe("a reader's key", () => {
    beforeEach(() => {
      mockRequireSession.mockResolvedValue({
        ...session,
        role: "reader",
        canWrite: false,
      });
    });

    it("is not offered run_query, nor pointed at it", async () => {
      const res = await route.POST(post(rpc("tools/list")));
      const { tools } = (await res.json()).result;
      expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
        "get_schema",
        "list_connections",
        "list_dashboards",
        "ping",
      ]);
      expect(JSON.stringify(tools)).not.toContain("run_query");
    });

    it("cannot call run_query by name, and nothing runs", async () => {
      const res = await route.POST(
        post(
          rpc("tools/call", {
            name: "run_query",
            arguments: { connectionId: "c1", query: "q" },
          }),
        ),
      );
      const { result } = await res.json();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("run_query not found");
      expect(mockExecuteQuery).not.toHaveBeenCalled();
    });
  });

  describe("run_query (AC7)", () => {
    it("reaches the pipeline read-only, priority 2, 100 rows, query byte for byte", async () => {
      const query = "  MATCH (n)\n  RETURN n  ;; ";
      const r = await callTool("run_query", {
        connectionId: "c1",
        query,
        params: { a: 1 },
      });
      expect(pipelineCtxs).toHaveLength(1);
      expect(pipelineCtxs[0]).toMatchObject({
        query,
        params: { a: 1 },
        connectionId: "c1",
        userId: "u1",
        tenantId: "t1",
        accessMode: "read",
        metadata: { priority: 2 },
      });
      expect(mockExecuteQuery).toHaveBeenCalledWith(
        "some-type",
        expect.anything(),
        { query, params: { a: 1 } },
        expect.objectContaining({ accessMode: "READ", rowLimit: 100 }),
      );
      expect(r.data).toEqual({
        rows: [{ n: 1 }],
        rowCount: 1,
        truncated: false,
      });
    });

    it("passes a larger limit through and reports truncation", async () => {
      mockExecuteQuery.mockResolvedValue({
        data: [{ n: 1 }, { n: 2 }],
        truncated: true,
        rowLimit: 2,
      });
      const r = await callTool("run_query", {
        connectionId: "c1",
        query: "q",
        limit: 2,
      });
      expect(mockExecuteQuery.mock.calls[0][3]).toMatchObject({ rowLimit: 2 });
      expect(r.data).toMatchObject({ rowCount: 2, truncated: true });
    });

    it("applies `database` only where the connection allows it", async () => {
      await callTool("run_query", {
        connectionId: "c1",
        query: "q",
        database: "other",
      });
      expect(mockExecuteQuery.mock.calls[0][1]).toMatchObject({
        database: "default-db",
      });
      mockSelectRows.mockReturnValue([
        { ...connectionRow, allowPerCardDb: true },
      ]);
      await callTool("run_query", {
        connectionId: "c1",
        query: "q",
        database: "other",
      });
      expect(mockExecuteQuery.mock.calls[1][1]).toMatchObject({
        database: "other",
      });
    });

    it("never reaches the pipeline for an unusable or foreign connection", async () => {
      mockSelectRows.mockReturnValue([]);
      const r = await callTool("run_query", { connectionId: "c9", query: "q" });
      expect(r.isError).toBe(true);
      expect(r.text).toBe("Connection not found");
      expect(pipelineCtxs).toHaveLength(0);
    });

    it("looks the connection up by id, tenant and usableConnection", async () => {
      await callTool("run_query", { connectionId: "c1", query: "q" });
      const { PgDialect } = await import("drizzle-orm/pg-core");
      const { sql, params } = new PgDialect().sqlToQuery(
        whereConditions[0] as never,
      );
      // Dropping the usable rule would let a key reach another user's private
      // connection in the same tenant.
      expect(sql).toContain("usable_marker");
      expect(params).toEqual(expect.arrayContaining(["c1", "t1"]));
    });

    it.each(["QueueRejectedError", "QueueTimeoutError"])(
      "tells the agent to retry on %s",
      async (name) => {
        pipelineError = Object.assign(new Error("x"), { name });
        const r = await callTool("run_query", {
          connectionId: "c1",
          query: "q",
        });
        expect(r.isError).toBe(true);
        expect(r.text).toBe("The server is busy, try again");
      },
    );

    it("returns a result that is not a list as the connector gave it", async () => {
      const object = { columns: ["n"], rows: [[1]] };
      mockExecuteQuery.mockResolvedValue({ data: object, truncated: false });
      const r = await callTool("run_query", { connectionId: "c1", query: "q" });
      expect(r.data).toEqual({ rows: object, truncated: false });
      expect(mockAuditRequest.mock.calls[0][1].details).toEqual({
        tool: "run_query",
        outcome: "ok",
      });
    });

    it("says 'Query failed' for a rejection that is not an Error", async () => {
      mockExecuteQuery.mockRejectedValue("boom");
      const r = await callTool("run_query", { connectionId: "c1", query: "q" });
      expect(r.text).toBe("Query failed");
    });

    it("returns the database's own error for a refused write", async () => {
      mockExecuteQuery.mockRejectedValue(
        new Error("Writing in read access mode not allowed"),
      );
      const r = await callTool("run_query", {
        connectionId: "c1",
        query: "CREATE (n)",
      });
      expect(r.isError).toBe(true);
      expect(r.text).toBe("Writing in read access mode not allowed");
    });
  });

  describe("error logging", () => {
    it("logs an unexpected failure with its error, tool and request id, never the query", async () => {
      mockListDashboards.mockRejectedValue(new Error("Failed query: db down"));
      const r = await callTool("list_dashboards");
      expect(r.isError).toBe(true);
      expect(mockLogError).toHaveBeenCalledTimes(1);
      const [fields] = mockLogError.mock.calls[0];
      expect(fields).toMatchObject({
        event: "mcp_tool_error",
        tool: "list_dashboards",
        err: expect.objectContaining({ message: "Failed query: db down" }),
      });
    });

    it("does not log what the agent is told to retry or fix", async () => {
      await callTool("run_query", { connectionId: "c1", query: "SECRET" }); // ok
      mockSelectRows.mockReturnValue([]);
      await callTool("run_query", { connectionId: "c9", query: "q" }); // not found
      pipelineError = Object.assign(new Error("x"), {
        name: "QueueRejectedError",
      });
      mockSelectRows.mockReturnValue([connectionRow]);
      await callTool("run_query", { connectionId: "c1", query: "q" });
      expect(mockLogError).not.toHaveBeenCalled();
    });

    it("does not log the caller's own statement fault", async () => {
      mockExecuteQuery.mockRejectedValue(
        Object.assign(new Error("syntax error"), {
          name: "ConnectorError",
          classification: { type: "QUERY", statementFault: true },
        }),
      );
      const r = await callTool("run_query", { connectionId: "c1", query: "q" });
      expect(r.text).toBe("syntax error");
      expect(mockLogError).not.toHaveBeenCalled();
    });

    it("answers an empty query language when the connector is not installed", async () => {
      connectorKnown = false;
      mockListConnections.mockResolvedValue({
        rows: [{ id: "c1", name: "Main", type: "gone" }],
        total: 1,
      });
      const { data } = await callTool("list_connections");
      expect(data.connections[0].queryLanguage).toBe("");
    });
  });

  describe("audit (AC9)", () => {
    it("writes one row per call with tool, connection, row count and outcome, never the query", async () => {
      await callTool("run_query", {
        connectionId: "c1",
        query: "SECRET QUERY TEXT",
        params: { p: "SECRET PARAM" },
      });
      expect(mockAuditRequest).toHaveBeenCalledTimes(1);
      const entry = mockAuditRequest.mock.calls[0][1];
      expect(entry).toEqual({
        tenantId: "t1",
        userId: "u1",
        action: "mcp.tool.call",
        resourceType: "connection",
        resourceId: "c1",
        details: { tool: "run_query", rowCount: 1, outcome: "ok" },
      });
      expect(JSON.stringify(entry)).not.toContain("SECRET");
    });

    it("records a failed call as outcome error", async () => {
      mockSelectRows.mockReturnValue([]);
      await callTool("run_query", { connectionId: "c9", query: "q" });
      expect(mockAuditRequest.mock.calls[0][1].details).toEqual({
        tool: "run_query",
        outcome: "error",
      });
    });

    it("rejects a connection id over 64 characters before any audit row is written", async () => {
      const r = await callTool("run_query", {
        connectionId: "x".repeat(65),
        query: "q",
      });
      expect(r.isError).toBe(true);
      expect(mockAuditRequest).not.toHaveBeenCalled();
      const s = await callTool("get_schema", { connectionId: "x".repeat(65) });
      expect(s.isError).toBe(true);
      expect(mockAuditRequest).not.toHaveBeenCalled();
    });

    it("writes a row for ping too", async () => {
      await callTool("ping");
      expect(mockAuditRequest.mock.calls[0][1]).toMatchObject({
        action: "mcp.tool.call",
        details: { tool: "ping", outcome: "ok" },
      });
    });
  });
});
