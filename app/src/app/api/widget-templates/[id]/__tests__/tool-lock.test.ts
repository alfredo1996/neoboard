import { describe, it, expect, vi, beforeEach } from "vitest";

// A template a tool uses is changed or deleted only by a tool manager (#2419,
// AC12). Seams: the handlers, the session, the rows the database answers with
// in the order the route asks, and the audit rows.
const mockRequireSession = vi.fn();
const mockAuditRequest = vi.fn();
const mockResolveApiKeyAuth = vi.fn();
const selectQueue: unknown[][] = [];
const updates: Record<string, unknown>[] = [];
const locks: string[] = [];
let txDepth = 0;
let writesOutsideTx = 0;
let deleted = 0;

class ForbiddenError extends Error {}
class UnauthorizedError extends Error {}

vi.mock("@/lib/auth/session", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/auth/errors", () => ({ ForbiddenError, UnauthorizedError }));
vi.mock("@/lib/auth/api-key", () => ({
  resolveApiKeyAuth: mockResolveApiKeyAuth,
}));
// Any connector type string: the registry is not what these tests are about.
vi.mock("@/lib/shared/schemas", async () => {
  const { z } = await import("zod");
  return { connectorTypeSchema: z.string().min(1) };
});
vi.mock("@/lib/audit/audit", () => ({ auditRequest: mockAuditRequest }));
vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {
    then: (resolve: (v: unknown) => void) => resolve(selectQueue.shift() ?? []),
  };
  for (const m of ["select", "from", "where", "limit"]) chain[m] = () => chain;
  chain.for = (mode: string) => {
    locks.push(mode);
    return chain;
  };
  const db = {
    select: () => chain,
    transaction: async (cb: (tx: unknown) => unknown) => {
      txDepth += 1;
      try {
        return await cb(db);
      } finally {
        txDepth -= 1;
      }
    },
    update: () => ({
      set: (v: Record<string, unknown>) => {
        if (txDepth === 0) writesOutsideTx += 1;
        updates.push(v);
        return {
          where: () => ({
            returning: () => Promise.resolve([{ id: "tpl1" }]),
          }),
        };
      },
    }),
    delete: () => ({
      where: () => {
        if (txDepth === 0) writesOutsideTx += 1;
        deleted += 1;
        return Promise.resolve();
      },
    }),
  };
  return { db };
});

const template = {
  id: "tpl1",
  createdBy: "u1",
  tenantId: "t1",
  query: "RETURN 1",
  chartType: "bar",
  connectorType: "kind-a",
};
const tools = [
  { id: "tool1", slug: "one", connectionId: "c1" },
  { id: "tool2", slug: "two", connectionId: "c1" },
];
const manager = { canManageTools: true, canWrite: true };
const usable = [{ id: "c1", type: "kind-a" }];
const owner = { userId: "u1", tenantId: "t1", role: "creator", canWrite: true };
const stranger = { ...owner, userId: "u2" };
const ctx = { params: Promise.resolve({ id: "tpl1" }) };
const put = (body: unknown) =>
  ({ json: async () => body, headers: new Headers() }) as Request;

describe("templates a tool uses", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- handlers' union return type; the route test does the same
  let route: Record<"PUT" | "DELETE", (...a: any[]) => Promise<any>>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    selectQueue.length = 0;
    updates.length = 0;
    locks.length = 0;
    txDepth = 0;
    writesOutsideTx = 0;
    deleted = 0;
    mockResolveApiKeyAuth.mockResolvedValue(null);
    mockRequireSession.mockResolvedValue(owner);
    route = await import("../route");
  });

  it("refuses the owner who is not a tool manager, on change and on delete", async () => {
    selectQueue.push([template], tools, [
      { canManageTools: false, canWrite: true },
    ]);
    expect((await route.PUT(put({ name: "x" }), ctx)).status).toBe(403);
    selectQueue.push([template], tools, [
      { canManageTools: false, canWrite: true },
    ]);
    expect((await route.DELETE(put({}), ctx)).status).toBe(403);
    expect(updates).toHaveLength(0);
    expect(deleted).toBe(0);
  });

  it("lets a tool manager change it, owner or not, and audits the query change on each tool without the text", async () => {
    mockRequireSession.mockResolvedValue(stranger);
    selectQueue.push([template], tools, [manager], usable);
    const res = await route.PUT(put({ query: "RETURN 2" }), ctx);
    expect(res.status).toBe(200);
    expect(mockAuditRequest.mock.calls.map(([, e]) => e)).toEqual(
      tools.map((t) => ({
        tenantId: "t1",
        userId: "u2",
        action: "tool.update",
        resourceType: "tool",
        resourceId: t.id,
        details: { tool: `saved_${t.slug}`, changed: ["query"] },
      })),
    );
    expect(JSON.stringify(mockAuditRequest.mock.calls)).not.toContain("RETURN");
  });

  it("does not audit a change that leaves the query alone", async () => {
    selectQueue.push([template], tools, [manager], usable);
    await route.PUT(put({ name: "Renamed" }), ctx);
    expect(mockAuditRequest).not.toHaveBeenCalled();
  });

  it("lets a tool manager delete it, and audits the tools that go with it", async () => {
    selectQueue.push([template], tools, [manager], usable);
    const res = await route.DELETE(put({}), ctx);
    expect(res.status).toBe(200);
    expect(deleted).toBe(1);
    expect(mockAuditRequest.mock.calls.map(([, e]) => e.action)).toEqual([
      "tool.delete",
      "tool.delete",
    ]);
  });

  it("refuses a tool manager who cannot use a tool's connection, on change and on delete (F1)", async () => {
    mockRequireSession.mockResolvedValue(stranger);
    selectQueue.push([template], tools, [manager], []);
    expect((await route.PUT(put({ query: "RETURN 2" }), ctx)).status).toBe(403);
    selectQueue.push([template], tools, [manager], []);
    expect((await route.DELETE(put({}), ctx)).status).toBe(403);
    expect(updates).toHaveLength(0);
    expect(deleted).toBe(0);
  });

  it("refuses an API key, a tool manager's too, on a template tools use (F1)", async () => {
    mockResolveApiKeyAuth.mockResolvedValue({ userId: "u1" });
    selectQueue.push([template], tools, [manager], usable);
    expect((await route.PUT(put({ name: "x" }), ctx)).status).toBe(403);
    selectQueue.push([template], tools, [manager], usable);
    expect((await route.DELETE(put({}), ctx)).status).toBe(403);
    expect(updates).toHaveLength(0);
    expect(deleted).toBe(0);
  });

  it("locks the template row and writes inside the same transaction (C4, C8)", async () => {
    selectQueue.push([template], []);
    await route.PUT(put({ name: "Renamed" }), ctx);
    selectQueue.push([template], []);
    await route.DELETE(put({}), ctx);
    expect(locks).toEqual(["update", "update"]);
    expect(updates).toHaveLength(1);
    expect(deleted).toBe(1);
    expect(writesOutsideTx).toBe(0);
  });

  it.each([
    ["a form", { chartType: "form" }],
    ["an empty query", { query: "  " }],
    ["the row-limit parameter", { query: "RETURN $param_limit" }],
    ["another kind of connection", { connectorType: "kind-b" }],
  ])(
    "refuses an edit that would turn the tool's query into %s (F5, C7)",
    async (_name, change) => {
      selectQueue.push([template], tools, [manager], usable);
      const res = await route.PUT(put(change), ctx);
      expect(res.status).toBe(400);
      expect(updates).toHaveLength(0);
    },
  );

  it("lets an edit through that keeps the query a tool can run", async () => {
    selectQueue.push([template], tools, [manager], usable);
    const res = await route.PUT(
      put({ query: "RETURN $param_year", connectorType: "kind-a" }),
      ctx,
    );
    expect(res.status).toBe(200);
  });

  it("keeps the old rule for a template no tool uses: a stranger is refused", async () => {
    mockRequireSession.mockResolvedValue(stranger);
    selectQueue.push([template], []);
    expect((await route.PUT(put({ name: "x" }), ctx)).status).toBe(403);
    expect(updates).toHaveLength(0);
  });
});
