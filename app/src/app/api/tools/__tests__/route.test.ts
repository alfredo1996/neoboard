import { describe, it, expect, vi, beforeEach } from "vitest";

// Seams: the HTTP handlers, the session, the key check, the rows the database
// answers with (a queue, in the order the route asks), and the audit row.
const mockRequireSession = vi.fn();
const mockResolveApiKeyAuth = vi.fn();
const mockAuditRequest = vi.fn();
const mockUsableConnection = vi.fn();
const selectQueue: unknown[][] = [];
const inserted: Record<string, unknown>[] = [];
const locks: string[] = [];
let txDepth = 0;
let insertsOutsideTx = 0;
let insertError: unknown;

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
  for (const m of [
    "select",
    "from",
    "where",
    "limit",
    "innerJoin",
    "leftJoin",
    "orderBy",
  ]) {
    chain[m] = () => chain;
  }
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
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        if (txDepth === 0) insertsOutsideTx += 1;
        inserted.push(v);
        return {
          returning: () =>
            insertError
              ? Promise.reject(insertError)
              : Promise.resolve([{ id: "tool1", ...v }]),
        };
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
const template = {
  id: "tpl1",
  name: "Actors per movie",
  chartType: "bar",
  connectorType: "kind-a",
  query: "MATCH (m) WHERE m.released = $param_year RETURN m",
};
const body = {
  templateId: "tpl1",
  connectionId: "c1",
  database: "movies",
  slug: "actors_per_movie",
  description: "Movies released in a year.",
  params: {
    year: { type: "number", description: "Release year" },
    stale: { type: "text" },
  },
};

function post(payload: unknown) {
  return new Request("http://localhost/api/tools", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("/api/tools", () => {
  let route: typeof import("../route");

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    selectQueue.length = 0;
    inserted.length = 0;
    locks.length = 0;
    txDepth = 0;
    insertsOutsideTx = 0;
    insertError = undefined;
    mockResolveApiKeyAuth.mockResolvedValue(null);
    mockRequireSession.mockResolvedValue(admin);
    route = await import("../route");
  });

  const errorOf = async (res: Response) => (await res.json()).error;

  describe("who may manage tools (AC2)", () => {
    it("refuses an API key, even an admin's", async () => {
      mockResolveApiKeyAuth.mockResolvedValue(admin);
      expect((await route.POST(post(body))).status).toBe(403);
      expect((await route.GET()).status).toBe(403);
      expect(inserted).toHaveLength(0);
    });

    it.each([
      [
        "a creator without the option",
        creator,
        [{ canManageTools: false, canWrite: true }],
      ],
      [
        "a creator whose write access was removed",
        creator,
        [{ canManageTools: true, canWrite: false }],
      ],
      ["a creator whose row is gone", creator, []],
      ["a reader", { ...creator, role: "reader", canWrite: false }, []],
    ])("refuses %s", async (_n, session, rows) => {
      mockRequireSession.mockResolvedValue(session);
      selectQueue.push(rows);
      expect((await route.POST(post(body))).status).toBe(403);
      expect(inserted).toHaveLength(0);
    });

    it("reads the option from the user's row, not from the session", async () => {
      // The session says nothing about tools; the row says yes.
      mockRequireSession.mockResolvedValue(creator);
      selectQueue.push([{ canManageTools: true, canWrite: true }]);
      selectQueue.push([template]);
      selectQueue.push([
        { id: "c1", type: "kind-a", name: "Movies", allowPerCardDb: true },
      ]);
      expect((await route.POST(post(body))).status).toBe(201);
    });
  });

  describe("GET (F3)", () => {
    const row = (id: string, connectionId: string) => ({
      id,
      slug: id,
      connectionId,
      templateQuery: "RETURN $param_year, $param_year",
    });

    it("lists every tool and says per tool whether this manager can change it", async () => {
      mockRequireSession.mockResolvedValue(creator);
      selectQueue.push(
        [{ canManageTools: true, canWrite: true }],
        [row("a", "c1"), row("b", "c2")],
        [{ id: "c1" }], // the connections this person can use
      );
      const res = await route.GET();
      const list = (await res.json()).data;
      expect(list.map((t: { id: string }) => t.id)).toEqual(["a", "b"]);
      expect(list.map((t: { canChange: boolean }) => t.canChange)).toEqual([
        true,
        false,
      ]);
      expect(mockUsableConnection).toHaveBeenCalledWith("u1", "creator");
      expect(list[0].paramNames).toEqual(["year"]);
      expect(JSON.stringify(list)).not.toContain("RETURN");
    });
  });

  describe("POST", () => {
    function queue(
      tpl: object = template,
      conn: object | null = {
        id: "c1",
        type: "kind-a",
        name: "Movies",
        allowPerCardDb: true,
      },
    ) {
      selectQueue.push([tpl]);
      selectQueue.push(conn ? [conn] : []);
    }

    it("creates a tool, keeping parameter specs only for names in the query, and audits it without query text", async () => {
      queue();
      const res = await route.POST(post(body));
      expect(res.status).toBe(201);
      expect(inserted).toEqual([
        {
          tenantId: "t1",
          slug: "actors_per_movie",
          description: "Movies released in a year.",
          templateId: "tpl1",
          connectionId: "c1",
          database: "movies",
          params: { year: { type: "number", description: "Release year" } },
          createdBy: "a1",
        },
      ]);
      expect(mockAuditRequest).toHaveBeenCalledTimes(1);
      expect(mockAuditRequest.mock.calls[0][1]).toEqual({
        tenantId: "t1",
        userId: "a1",
        action: "tool.create",
        resourceType: "tool",
        resourceId: "tool1",
        details: {
          tool: "saved_actors_per_movie",
          templateId: "tpl1",
          connectionId: "c1",
        },
      });
    });

    it("reads the template under a share lock and inserts in the same transaction, so an edit cannot slip between (C4, C8)", async () => {
      queue();
      await route.POST(post(body));
      expect(locks).toEqual(["share"]);
      expect(inserted).toHaveLength(1);
      expect(insertsOutsideTx).toBe(0);
    });

    it.each([
      ["a name with a capital", { slug: "Top" }],
      ["a name starting with a digit", { slug: "1top" }],
      ["a name with a dash", { slug: "top-movies" }],
      ["a name over 48 characters", { slug: "a".repeat(49) }],
    ])("refuses %s beside the name field", async (_n, patch) => {
      const res = await route.POST(post({ ...body, ...patch }));
      expect(res.status).toBe(400);
      expect((await errorOf(res)).details).toEqual({ field: "slug" });
      expect(inserted).toHaveLength(0);
    });

    it("refuses a taken name beside the name field, in the mock's words", async () => {
      queue();
      insertError = { code: "23505" };
      const res = await route.POST(post(body));
      expect(res.status).toBe(400);
      const error = await errorOf(res);
      expect(error.details).toEqual({ field: "slug" });
      expect(error.message).toBe(
        "A tool named saved_actors_per_movie already exists.",
      );
      expect(mockAuditRequest).not.toHaveBeenCalled();
    });

    it("refuses a connection the person cannot use, asking the usable rule for this person", async () => {
      mockRequireSession.mockResolvedValue({ ...admin, role: "admin" });
      queue(template, null);
      const res = await route.POST(post(body));
      expect((await errorOf(res)).details).toEqual({ field: "connectionId" });
      expect(mockUsableConnection).toHaveBeenCalledWith("a1", "admin");
      expect(inserted).toHaveLength(0);
    });

    it("refuses a database on a connection that does not allow one per query, beside its field (V5)", async () => {
      queue(template, {
        id: "c1",
        type: "kind-a",
        name: "Movies",
        allowPerCardDb: false,
      });
      const res = await route.POST(post(body));
      expect(res.status).toBe(400);
      expect((await errorOf(res)).details).toEqual({ field: "database" });
      expect(inserted).toHaveLength(0);
    });

    it("refuses a connection of another kind than the query is written for", async () => {
      queue(template, { id: "c1", type: "kind-b", name: "Other" });
      const res = await route.POST(post(body));
      expect((await errorOf(res)).details).toEqual({ field: "connectionId" });
    });

    it("accepts any connection for a query written for none", async () => {
      queue(
        { ...template, connectorType: null },
        { id: "c1", type: "kind-b", name: "Other", allowPerCardDb: true },
      );
      expect((await route.POST(post(body))).status).toBe(201);
    });

    it("refuses a form template", async () => {
      queue({ ...template, chartType: "form" });
      const res = await route.POST(post(body));
      expect((await errorOf(res)).details).toEqual({ field: "templateId" });
    });

    it("refuses a template with no query", async () => {
      queue({ ...template, query: "  " });
      const res = await route.POST(post(body));
      expect((await errorOf(res)).details).toEqual({ field: "templateId" });
    });

    it("refuses a query that uses $param_limit", async () => {
      queue({ ...template, query: "RETURN $param_limit, $param_year" });
      const res = await route.POST(post(body));
      const error = await errorOf(res);
      expect(error.details).toEqual({ field: "templateId" });
      expect(error.message).toContain("$param_limit");
    });

    it("refuses a parameter type that is not text, number or yes/no", async () => {
      const res = await route.POST(
        post({ ...body, params: { year: { type: "list" } } }),
      );
      expect(res.status).toBe(400);
      expect(inserted).toHaveLength(0);
    });
  });
});
