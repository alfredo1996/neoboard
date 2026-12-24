import { describe, it, expect, vi, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { connections } from "@/lib/db/schema";
import { sqlColumns, sqlValues } from "@/__tests__/helpers/drizzle-mocks";

// Saved tools through the real SDK server and real JSON-RPC (#2419). Seams:
// the session, the rows the loader reads, what reaches the read pipeline, and
// the audit row.
const mockRequireSession = vi.fn();
const mockAuditRequest = vi.fn();
const mockRunReadQuery = vi.fn();
const mockUsableConnection = vi.fn();
const mockLimit = vi.fn();
const wheres: unknown[] = [];
let rows: unknown[] = [];

vi.mock("@/lib/auth/session", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/audit/audit", () => ({ auditRequest: mockAuditRequest }));
vi.mock("@/lib/query/run-read-query", () => ({
  runReadQuery: mockRunReadQuery,
}));
vi.mock("@/lib/db/connection-access", () => ({
  usableConnection: mockUsableConnection,
}));
vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {
    then: (resolve: (v: unknown) => void) => resolve(rows),
    limit: (n: number) => {
      mockLimit(n);
      return chain;
    },
  };
  for (const m of ["select", "from", "innerJoin", "orderBy"]) {
    chain[m] = () => chain;
  }
  chain.where = (w: unknown) => {
    wheres.push(w);
    return chain;
  };
  return { db: { select: () => chain } };
});
vi.mock("@/lib/logger", () => {
  const stub: Record<string, unknown> = {
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    child: () => stub,
  };
  return { logger: stub, queryLogger: stub, authLogger: stub, apiLogger: stub };
});
vi.mock("@/lib/ontology/grounding", () => ({
  getGroundingModel: vi.fn(),
  GroundingStructureUnavailableError: class extends Error {},
}));
vi.mock("@/lib/dashboard/list-dashboards", () => ({ listDashboards: vi.fn() }));
vi.mock("@/lib/connector/visible-connections", () => ({
  listVisibleConnections: vi.fn(),
}));
vi.mock("@/lib/connector/connection-error-classifier", () => ({
  classificationOf: () => undefined,
}));
vi.mock("@/lib/query/scheduler", () => ({
  isQueueRejected: () => false,
  isQueueTimeout: () => false,
}));
vi.mock("@neoboard/connection", () => ({ getConnector: () => undefined }));

const session = {
  userId: "u1",
  tenantId: "t1",
  role: "creator",
  canWrite: true,
};
// Odd spacing on purpose: the text must reach the pipeline byte for byte.
const QUERY =
  "MATCH (m:Movie)\n  WHERE m.released = $param_year   AND m.title <> $param_skip\nRETURN m.title AS movie\n";
const connection = {
  id: "c1",
  type: "kind-a",
  configEncrypted: "x",
  allowPerCardDb: true,
};
const savedRow = {
  slug: "actors_per_movie",
  description: "Movies released in a given year.",
  database: "movies",
  params: {
    year: { type: "number", description: "Release year, for example 1999" },
  },
  templateName: "Actors per movie",
  query: QUERY,
  connection,
};

function post(body: unknown) {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer nb_abc",
    },
    body: JSON.stringify(body),
  });
}
const rpc = (method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id: 1,
  method,
  params,
});

describe("saved tools at /api/mcp", () => {
  let route: typeof import("../route");

  async function call(name: string, args: unknown) {
    const res = await route.POST(
      post(rpc("tools/call", { name, arguments: args })),
    );
    return res.json();
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    rows = [savedRow];
    mockRequireSession.mockResolvedValue(session);
    mockRunReadQuery.mockResolvedValue({
      data: [{ movie: "The Matrix" }],
      truncated: false,
    });
    route = await import("../route");
  });

  it("keeps the saved tools for a reader's key, without run_query (#1794)", async () => {
    mockRequireSession.mockResolvedValue({
      ...session,
      role: "reader",
      canWrite: false,
    });
    const res = await route.POST(post(rpc("tools/list")));
    const { tools } = (await res.json()).result;
    const names = tools.map((t: { name: string }) => t.name);
    expect(names).toContain("saved_actors_per_movie");
    expect(names).not.toContain("run_query");
    const { result } = await call("saved_actors_per_movie", {
      year: 1999,
      skip: "x",
    });
    expect(result.isError).toBeUndefined();
  });

  it("lists the five built-in tools and the saved tool, with one required typed argument per $param_ name plus limit (AC5, AC6)", async () => {
    const res = await route.POST(post(rpc("tools/list")));
    const tools = (await res.json()).result.tools as Array<{
      name: string;
      title?: string;
      description: string;
      inputSchema: Record<string, unknown>;
      annotations: unknown;
    }>;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_schema",
      "list_connections",
      "list_dashboards",
      "ping",
      "run_query",
      "saved_actors_per_movie",
    ]);
    const saved = tools.find((t) => t.name === "saved_actors_per_movie")!;
    expect(saved.title).toBe("Actors per movie");
    expect(saved.description).toBe("Movies released in a given year.");
    expect(saved.annotations).toEqual({ readOnlyHint: true });
    expect(saved.inputSchema).toMatchObject({
      type: "object",
      required: ["year", "skip"],
      additionalProperties: false,
      properties: {
        year: { type: "number", description: "Release year, for example 1999" },
        skip: { type: "string" },
        limit: { type: "integer" },
      },
    });
    expect(Object.keys(saved.inputSchema.properties as object).sort()).toEqual([
      "limit",
      "skip",
      "year",
    ]);
  });

  it("asks for the tenant's tools on connections this key's user can use, at most 200", async () => {
    await route.POST(post(rpc("tools/list")));
    expect(mockUsableConnection).toHaveBeenCalledWith("u1", "creator");
    expect(mockLimit).toHaveBeenCalledWith(200);
  });

  it("puts the tenant, the switch and the usable-connection rule in the query's own WHERE (F9)", async () => {
    // The mock database ignores WHERE, so the filter itself is what is read.
    mockUsableConnection.mockReturnValue(eq(connections.name, "USABLE-RULE"));
    await route.POST(post(rpc("tools/list")));
    const where = wheres.at(-1);
    expect(sqlColumns(where)).toEqual(
      expect.arrayContaining(["tenant_id", "enabled"]),
    );
    expect(sqlValues(where)).toEqual(
      expect.arrayContaining(["t1", true, "USABLE-RULE"]),
    );
  });

  it("lists no saved tool when there is none to show", async () => {
    rows = [];
    const res = await route.POST(post(rpc("tools/list")));
    const names = (await res.json()).result.tools.map(
      (t: { name: string }) => t.name,
    );
    expect(names).toHaveLength(5);
  });

  it("runs the template's query unchanged, with arguments bound by name and a number kept a number (AC7, AC8)", async () => {
    const body = await call("saved_actors_per_movie", {
      year: 1999,
      skip: "The Green Mile",
    });
    expect(mockRunReadQuery).toHaveBeenCalledTimes(1);
    expect(mockRunReadQuery.mock.calls[0][0]).toEqual({
      connection,
      userId: "u1",
      tenantId: "t1",
      query: QUERY,
      params: { param_year: 1999, param_skip: "The Green Mile" },
      database: "movies",
      rowLimit: 100,
      priority: 2,
      requestId: undefined,
      signal: expect.anything(),
    });
    expect(typeof mockRunReadQuery.mock.calls[0][0].params.param_year).toBe(
      "number",
    );
    expect(JSON.parse(body.result.content[0].text)).toEqual({
      rows: [{ movie: "The Matrix" }],
      rowCount: 1,
      truncated: false,
    });
  });

  it("passes the agent's limit to the pipeline", async () => {
    await call("saved_actors_per_movie", { year: 1, skip: "x", limit: 7 });
    expect(mockRunReadQuery.mock.calls[0][0].rowLimit).toBe(7);
  });

  it("writes one call row naming the tool and the connection, and no argument value (AC10)", async () => {
    await call("saved_actors_per_movie", { year: 1999, skip: "SECRET-VALUE" });
    expect(mockAuditRequest).toHaveBeenCalledTimes(1);
    const [, entry] = mockAuditRequest.mock.calls[0];
    expect(entry).toEqual({
      tenantId: "t1",
      userId: "u1",
      action: "mcp.tool.call",
      resourceType: "connection",
      resourceId: "c1",
      details: { tool: "saved_actors_per_movie", rowCount: 1, outcome: "ok" },
    });
    const everything = JSON.stringify(mockAuditRequest.mock.calls);
    expect(everything).not.toContain("SECRET-VALUE");
    expect(everything).not.toContain("1999");
    expect(everything).not.toContain("MATCH");
  });

  it.each([
    ["text for a number", { year: "1999", skip: "x" }],
    ["a missing argument", { year: 1999 }],
    ["an argument the tool does not have", { year: 1999, skip: "x", q: "y" }],
    ["a limit of text", { year: 1999, skip: "x", limit: "5" }],
  ])("refuses %s before anything runs", async (_n, args) => {
    const body = await call("saved_actors_per_movie", args);
    expect(body.result?.isError === true || body.error !== undefined).toBe(
      true,
    );
    expect(mockRunReadQuery).not.toHaveBeenCalled();
    expect(mockAuditRequest).not.toHaveBeenCalled();
  });

  it("answers a tool that is not listed as unknown, and runs nothing (AC5, AC11)", async () => {
    rows = [];
    const body = await call("saved_actors_per_movie", { year: 1, skip: "x" });
    expect(body.result?.isError === true || body.error !== undefined).toBe(
      true,
    );
    expect(mockRunReadQuery).not.toHaveBeenCalled();
  });

  it("reports a failed run as an error and audits the outcome, without the values", async () => {
    mockRunReadQuery.mockRejectedValue(new Error("boom"));
    const body = await call("saved_actors_per_movie", {
      year: 1999,
      skip: "SECRET-VALUE",
    });
    expect(body.result.isError).toBe(true);
    expect(mockAuditRequest.mock.calls[0][1].details).toEqual({
      tool: "saved_actors_per_movie",
      outcome: "error",
    });
    expect(JSON.stringify(mockAuditRequest.mock.calls)).not.toContain(
      "SECRET-VALUE",
    );
  });
});
