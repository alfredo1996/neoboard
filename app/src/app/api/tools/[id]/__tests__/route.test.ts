import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireSession = vi.fn();
const mockResolveApiKeyAuth = vi.fn();
const mockAuditRequest = vi.fn();
const mockUsableConnection = vi.fn();
const selectQueue: unknown[][] = [];
const updates: Record<string, unknown>[] = [];
const locks: string[] = [];
let deleted = 0;

class ForbiddenError extends Error {}
class UnauthorizedError extends Error {}

vi.mock("@/lib/auth/session", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/auth/api-key", () => ({
  resolveApiKeyAuth: mockResolveApiKeyAuth,
}));
vi.mock("@/lib/auth/errors", () => ({ ForbiddenError, UnauthorizedError }));
vi.mock("@/lib/audit/audit", () => ({ auditRequest: mockAuditRequest }));
vi.mock("@/lib/db/connection-access", () => ({
  usableConnection: mockUsableConnection,
}));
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
    transaction: (cb: (tx: unknown) => unknown) => cb(db),
    update: () => ({
      set: (v: Record<string, unknown>) => {
        updates.push(v);
        return {
          where: () => ({
            returning: () => Promise.resolve([{ id: "tool1", ...v }]),
          }),
        };
      },
    }),
    delete: () => ({
      where: () => {
        deleted += 1;
        return Promise.resolve();
      },
    }),
  };
  return { db };
});

const admin = { userId: "a1", tenantId: "t1", role: "admin", canWrite: true };
const creator = {
  userId: "u1",
  tenantId: "t1",
  role: "creator",
  canWrite: true,
};
const tool = {
  id: "tool1",
  slug: "actors_per_movie",
  templateId: "tpl1",
  connectionId: "c1",
  enabled: true,
};
const template = {
  id: "tpl1",
  chartType: "bar",
  connectorType: "kind-a",
  query: "RETURN $param_year",
};
const connection = {
  id: "c1",
  type: "kind-a",
  name: "Movies",
  allowPerCardDb: true,
};

const ctx = { params: Promise.resolve({ id: "tool1" }) };
const patch = (payload: unknown) =>
  new Request("http://localhost/api/tools/tool1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
const del = () =>
  new Request("http://localhost/api/tools/tool1", { method: "DELETE" });

describe("/api/tools/[id]", () => {
  let route: typeof import("../route");

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    selectQueue.length = 0;
    updates.length = 0;
    locks.length = 0;
    deleted = 0;
    mockResolveApiKeyAuth.mockResolvedValue(null);
    mockRequireSession.mockResolvedValue(admin);
    route = await import("../route");
  });

  it("refuses an API key on change and on delete", async () => {
    mockResolveApiKeyAuth.mockResolvedValue(admin);
    expect((await route.PATCH(patch({ enabled: false }), ctx)).status).toBe(
      403,
    );
    expect((await route.DELETE(del(), ctx)).status).toBe(403);
    expect(updates).toHaveLength(0);
    expect(deleted).toBe(0);
  });

  it("refuses a creator without the option", async () => {
    mockRequireSession.mockResolvedValue(creator);
    selectQueue.push([{ canManageTools: false, canWrite: true }]);
    expect((await route.DELETE(del(), ctx)).status).toBe(403);
    expect(deleted).toBe(0);
  });

  it("refuses a tool manager a tool on a connection they cannot use", async () => {
    mockRequireSession.mockResolvedValue(creator);
    selectQueue.push([{ canManageTools: true, canWrite: true }]); // the option
    selectQueue.push([tool]);
    selectQueue.push([]); // the connection is not theirs
    expect((await route.DELETE(del(), ctx)).status).toBe(403);
    expect(mockUsableConnection).toHaveBeenCalledWith("u1", "creator");
    expect(deleted).toBe(0);
  });

  it("answers 404 for a tool of no one in this tenant", async () => {
    selectQueue.push([]);
    expect((await route.DELETE(del(), ctx)).status).toBe(404);
  });

  it("switches a tool off and audits it as a change of `enabled`, nothing else", async () => {
    selectQueue.push([tool], [connection]);
    const res = await route.PATCH(patch({ enabled: false }), ctx);
    expect(res.status).toBe(200);
    expect(updates[0]).toMatchObject({ enabled: false });
    expect(updates[0]).not.toHaveProperty("params");
    expect(mockAuditRequest.mock.calls[0][1]).toEqual({
      tenantId: "t1",
      userId: "a1",
      action: "tool.update",
      resourceType: "tool",
      resourceId: "tool1",
      details: {
        tool: "saved_actors_per_movie",
        templateId: "tpl1",
        connectionId: "c1",
        changed: ["enabled"],
      },
    });
  });

  it("refuses a new connection of another kind, beside its field", async () => {
    selectQueue.push(
      [tool],
      [connection],
      [template],
      [{ id: "c2", type: "kind-b", name: "Other" }],
    );
    const res = await route.PATCH(patch({ connectionId: "c2" }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error.details).toEqual({ field: "connectionId" });
    expect(updates).toHaveLength(0);
  });

  it("keeps parameter specs only for names the query has", async () => {
    selectQueue.push([tool], [connection], [template]);
    await route.PATCH(
      patch({ params: { year: { type: "number" }, gone: { type: "text" } } }),
      ctx,
    );
    expect(updates[0]).toMatchObject({ params: { year: { type: "number" } } });
  });

  it("does not take a new name: the tool's name is not editable", async () => {
    selectQueue.push([tool], [connection]);
    await route.PATCH(patch({ slug: "other", enabled: true }), ctx);
    expect(updates[0]).not.toHaveProperty("slug");
  });

  it("deletes a tool and audits it by name", async () => {
    selectQueue.push([tool], [connection]);
    const res = await route.DELETE(del(), ctx);
    expect(res.status).toBe(200);
    expect(deleted).toBe(1);
    expect(mockAuditRequest.mock.calls[0][1]).toEqual({
      tenantId: "t1",
      userId: "a1",
      action: "tool.delete",
      resourceType: "tool",
      resourceId: "tool1",
      details: {
        tool: "saved_actors_per_movie",
        templateId: "tpl1",
        connectionId: "c1",
      },
    });
  });

  describe("review round (F5, F6, V5)", () => {
    it("audits only what changed: a description sent with the connection it already has is a description change", async () => {
      selectQueue.push([tool], [connection]);
      await route.PATCH(
        patch({ description: "New words.", connectionId: "c1" }),
        ctx,
      );
      expect(mockAuditRequest.mock.calls[0][1].details).toEqual({
        tool: "saved_actors_per_movie",
        templateId: "tpl1",
        connectionId: "c1",
        changed: ["description"],
      });
    });

    it("switching a tool back on re-checks its template under a share lock", async () => {
      selectQueue.push(
        [{ ...tool, enabled: false }],
        [connection],
        [{ ...template, query: "RETURN $param_limit" }],
      );
      const res = await route.PATCH(patch({ enabled: true }), ctx);
      expect(res.status).toBe(400);
      expect((await res.json()).error.details).toEqual({
        field: "templateId",
      });
      expect(locks).toEqual(["update", "share"]);
      expect(updates).toHaveLength(0);
    });

    it("refuses a database on a connection that does not allow one per query, beside its field", async () => {
      selectQueue.push(
        [tool],
        [connection],
        [template],
        [{ ...connection, allowPerCardDb: false }],
      );
      const res = await route.PATCH(patch({ database: "movies" }), ctx);
      expect(res.status).toBe(400);
      expect((await res.json()).error.details).toEqual({ field: "database" });
      expect(updates).toHaveLength(0);
    });

    it("plans from the row it locked, not the one read first: a tool moved meanwhile still takes the explicit connection (D2)", async () => {
      // The tool sits on c2 by the time the lock is taken; the request names c1.
      selectQueue.push(
        [{ ...tool, connectionId: "c2", params: {} }],
        [{ ...connection, id: "c2" }],
        [template],
        [connection],
      );
      const res = await route.PATCH(
        patch({ connectionId: "c1", database: "movies" }),
        ctx,
      );
      expect(res.status).toBe(200);
      expect(locks[0]).toBe("update");
      expect(updates[0]).toMatchObject({
        connectionId: "c1",
        database: "movies",
      });
    });

    it("answers 404 when the tool is gone by the time the lock is taken (D2)", async () => {
      selectQueue.push([]);
      expect((await route.PATCH(patch({ enabled: false }), ctx)).status).toBe(
        404,
      );
      expect(updates).toHaveLength(0);
    });
  });
});
