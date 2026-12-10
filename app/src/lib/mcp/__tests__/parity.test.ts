import { describe, it, expect, vi, beforeEach } from "vitest";

// AC5: the tools list what GET /api/dashboards and GET /api/connections list
// because both call the same shared function with the same session. The
// shared functions are spies: a tool that passed another user, or a promoted
// role, would show in what they were called with.
const mockRequireSession = vi.fn();
const mockListDashboards = vi.fn();
const mockListConnections = vi.fn();

vi.mock("@/lib/auth/session", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/audit/audit", () => ({ auditRequest: vi.fn() }));
// Saved tools read their own table; this file compares the built-in tools.
vi.mock("@/lib/mcp/saved-tools", () => ({
  registerSavedTools: async () => {},
}));
vi.mock("@/lib/dashboard/list-dashboards", () => ({
  listDashboards: mockListDashboards,
}));
vi.mock("@/lib/connector/visible-connections", () => ({
  listVisibleConnections: mockListConnections,
}));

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
    pageCount: 1,
    widgetCount: 2,
  },
  {
    id: "d1",
    name: "A",
    description: "x",
    tags: ["t"],
    updatedAt: "2026-01-01T00:00:00.000Z",
    pageCount: 0,
    widgetCount: 0,
  },
];
const connectionRows = [
  { id: "c1", name: "One", type: "neo4j", displayAddress: "h:1" },
  { id: "c2", name: "Two", type: "postgresql", displayAddress: "h:2" },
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
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue(session);
    mockListDashboards.mockResolvedValue({ rows: dashboardRows, total: 2 });
    mockListConnections.mockResolvedValue({ rows: connectionRows, total: 2 });
  });

  it("list_dashboards calls the shared function with the route's session and page", async () => {
    const { GET } = await import("@/app/api/dashboards/route");
    const rest = await (
      await GET(new Request("http://localhost/api/dashboards?limit=50"))
    ).json();
    const tool = await toolData("list_dashboards");
    const [route, viaTool] = mockListDashboards.mock.calls;
    expect(route[0]).toBe(session);
    expect(viaTool[0]).toBe(session);
    expect(viaTool[1]).toEqual(route[1]);
    expect(tool.dashboards.map((d: { id: string }) => d.id)).toEqual(
      rest.data.map((d: { id: string }) => d.id),
    );
    expect(tool.total).toBe(rest.meta.total);
  });

  it("list_connections calls the shared function with the route's session and the same ids come back", async () => {
    const { GET } = await import("@/app/api/connections/route");
    const rest = await (
      await GET(new Request("http://localhost/api/connections"))
    ).json();
    const tool = await toolData("list_connections");
    const [route, viaTool] = mockListConnections.mock.calls;
    expect(route[0]).toBe(session);
    expect(viaTool[0]).toBe(session);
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
