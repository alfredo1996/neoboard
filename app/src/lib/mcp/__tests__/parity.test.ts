import { describe, it, expect, vi, beforeEach } from "vitest";

// AC5: for the same user, the tools list what GET /api/dashboards and
// GET /api/connections list. The real shared functions run over a stubbed db
// that answers its queued results in order.
const queue: unknown[][] = [];
const mockRequireSession = vi.fn();

vi.mock("@/lib/auth/session", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/audit/audit", () => ({ auditRequest: vi.fn() }));
vi.mock("@/lib/db/connection-usage", () => ({
  getConnectionWidgetCounts: async () => ({}),
}));
vi.mock("@/lib/db", () => {
  const next = () => {
    const rows = queue.shift() ?? [];
    const chain: Record<string, unknown> = {};
    for (const m of [
      "from",
      "leftJoin",
      "where",
      "orderBy",
      "limit",
      "offset",
    ]) {
      chain[m] = () => chain;
    }
    chain.then = (resolve: (v: unknown[]) => unknown) =>
      Promise.resolve(rows).then(resolve);
    return chain;
  };
  return { db: { select: next, selectDistinctOn: next } };
});

const session = {
  userId: "u1",
  tenantId: "t1",
  role: "creator",
  canWrite: true,
};
const dashboardRows = [
  {
    id: "d2",
    name: "B",
    description: null,
    tags: [],
    updatedAt: "2026-02-01T00:00:00.000Z",
    layoutJson: { pages: [{ widgets: [{}, {}] }] },
  },
  {
    id: "d1",
    name: "A",
    description: "x",
    tags: ["t"],
    updatedAt: "2026-01-01T00:00:00.000Z",
    layoutJson: { pages: [] },
  },
];
const connectionRows = [
  {
    id: "c1",
    name: "One",
    type: "neo4j",
    displayAddress: "h:1",
    ownerId: "u1",
  },
  {
    id: "c2",
    name: "Two",
    type: "postgresql",
    displayAddress: "h:2",
    ownerId: "u2",
  },
];

function rpcCall(name: string, args: unknown) {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer nb_k",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
}

async function toolData(name: string, args: unknown = {}) {
  const { POST } = await import("@/app/api/mcp/route");
  const res = await POST(rpcCall(name, args));
  return JSON.parse((await res.json()).result.content[0].text);
}

describe("tools list what the REST routes list (AC5)", () => {
  beforeEach(() => {
    queue.length = 0;
    mockRequireSession.mockResolvedValue(session);
  });

  it("list_dashboards returns the ids GET /api/dashboards returns, in order", async () => {
    const { GET } = await import("@/app/api/dashboards/route");
    queue.push([{ count: 2 }], dashboardRows, [{ count: 2 }], dashboardRows);
    const rest = await (
      await GET(new Request("http://localhost/api/dashboards?limit=50"))
    ).json();
    const tool = await toolData("list_dashboards");
    expect(tool.dashboards.map((d: { id: string }) => d.id)).toEqual(
      rest.data.map((d: { id: string }) => d.id),
    );
    expect(tool.dashboards.map((d: { id: string }) => d.id)).toEqual([
      "d2",
      "d1",
    ]);
    expect(tool.total).toBe(rest.meta.total);
    expect(tool.dashboards[0]).toMatchObject({ widgetCount: 2, pageCount: 1 });
  });

  it("list_connections returns the ids GET /api/connections returns", async () => {
    const { GET } = await import("@/app/api/connections/route");
    queue.push([{ count: 2 }], connectionRows, [{ count: 2 }], connectionRows);
    const rest = await (
      await GET(new Request("http://localhost/api/connections"))
    ).json();
    const tool = await toolData("list_connections");
    expect(tool.connections.map((c: { id: string }) => c.id)).toEqual(
      rest.data.map((c: { id: string }) => c.id),
    );
    expect(tool.total).toBe(2);
    expect(tool.connections[0]).toEqual({
      id: "c1",
      name: "One",
      type: "neo4j",
      queryLanguage: "cypher",
    });
  });
});
