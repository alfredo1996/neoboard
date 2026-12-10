import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  makeSelectChain,
  makeInsertChain,
  sqlColumns,
  sqlValues,
} from "@/__tests__/helpers/drizzle-mocks";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockRequireSession = vi.fn<
  () => Promise<{
    userId: string;
    role: string;
    canWrite: boolean;
    tenantId: string;
  }>
>();

const mockDb = {
  select: vi.fn(),
  insert: vi.fn(),
};

class UnauthorizedError extends Error {
  constructor() {
    super("Unauthorized");
  }
}
class ForbiddenError extends Error {
  constructor() {
    super("Forbidden");
  }
}

vi.mock("@/lib/auth/session", () => ({
  requireSession: mockRequireSession,
  requireUserId: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: mockDb }));
vi.mock("next/server", () => nextResponseMockFactory());
// The list's tool badge has its own test (tool-badge.test.ts).
vi.mock("@/lib/mcp/template-lock", () => ({
  toolNamesByTemplate: async () => new Map(),
}));
vi.mock("@/lib/auth/errors", () => ({ UnauthorizedError, ForbiddenError }));
// #1900: the route validates against the REGISTRY, not a hardcoded union, so
// the stub decides what is installed — including a connector nothing in app/
// has heard of.
vi.mock("@/lib/connector/registered-types", () => ({
  isRegisteredConnectorType: (t: string) =>
    ["neo4j", "postgresql", "acme-sheets"].includes(t),
}));

// ---------------------------------------------------------------------------
// Tests — GET /api/widget-templates
// ---------------------------------------------------------------------------

describe("GET /api/widget-templates", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let GET: (req: Request) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    const mod = await import("../route");
    GET = mod.GET;
  });

  function makeRequest(params?: Record<string, string>) {
    const url = new URL("http://localhost/api/widget-templates");
    if (params) {
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    }
    return { url: url.toString() } as Request;
  }

  it("returns 401 when unauthenticated", async () => {
    mockRequireSession.mockRejectedValue(new UnauthorizedError());
    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
  });

  it("returns all tenant templates with pagination meta", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      // Non-default, so a filter hard-coded to "default" cannot pass (#1607).
      tenantId: "tenant-x",
    });
    const template = {
      id: "t1",
      name: "My Template",
      chartType: "bar",
      connectorType: "neo4j",
    };
    // First call -> count query ([{ total: 1 }]), second call -> rows
    const countChain = makeSelectChain([{ total: 1 }]);
    const rowsChain = makeSelectChain([template]);
    mockDb.select
      .mockReturnValueOnce(countChain)
      .mockReturnValueOnce(rowsChain);

    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.meta).toMatchObject({ total: 1, limit: 25, offset: 0 });
    // Both the count and the page are scoped to the session tenant (#1607).
    for (const chain of [countChain, rowsChain]) {
      expect(chain.calls.where).toHaveLength(1);
      const [expr] = chain.calls.where[0];
      expect(sqlColumns(expr)).toContain("tenant_id");
      expect(sqlValues(expr)).toContain("tenant-x");
    }
  });

  it("supports filtering by chartType", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    mockDb.select
      .mockReturnValueOnce(makeSelectChain([{ total: 0 }]))
      .mockReturnValueOnce(makeSelectChain([]));
    const res = await GET(makeRequest({ chartType: "bar" }));
    expect(res.status).toBe(200);
  });

  // #1900: a template whose widget needs no connection (markdown, iframe) has
  // no connectorType, and must be offered on EVERY connection. Filtering with
  // a plain equality hid exactly those templates — which is what storing a
  // hardcoded connector type was papering over.
  it("offers connector-less templates alongside the filtered ones", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    const rows = makeSelectChain([]);
    mockDb.select
      .mockReturnValueOnce(makeSelectChain([{ total: 0 }]))
      .mockReturnValueOnce(rows);

    await GET(makeRequest({ connectorType: "neo4j" }));

    // The filter must be an OR over (type matches, type IS NULL) — a bare
    // equality would exclude the connector-less ones. Drizzle renders the
    // operator into the SQL chunks; `table` and `decoder` are circular.
    const sql = JSON.stringify(rows.calls.where, (k, v) =>
      k === "table" || k === "decoder" ? undefined : v,
    );
    expect(sql).toContain(" is null");
    expect(sql).toContain(" or ");
  });

  it("supports filtering by connectorType", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    mockDb.select
      .mockReturnValueOnce(makeSelectChain([{ total: 0 }]))
      .mockReturnValueOnce(makeSelectChain([]));
    const res = await GET(makeRequest({ connectorType: "neo4j" }));
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Tests — POST /api/widget-templates
// ---------------------------------------------------------------------------

describe("POST /api/widget-templates", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let POST: (req: Request) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    const mod = await import("../route");
    POST = mod.POST;
  });

  function makeRequest(body: unknown) {
    return { json: async () => body, headers: new Headers() } as Request;
  }

  it("returns 401 when unauthenticated", async () => {
    mockRequireSession.mockRejectedValue(new UnauthorizedError());
    const res = await POST(
      makeRequest({ name: "T", chartType: "bar", connectorType: "neo4j" }),
    );
    expect(res.status).toBe(401);
  });

  it("returns 403 for reader role", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "reader",
      canWrite: false,
      tenantId: "default",
    });
    const res = await POST(
      makeRequest({ name: "T", chartType: "bar", connectorType: "neo4j" }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.message).toBe("Forbidden");
  });

  it("returns 400 when name is missing", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    const res = await POST(
      makeRequest({ chartType: "bar", connectorType: "neo4j" }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when chartType is missing", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    const res = await POST(makeRequest({ name: "T", connectorType: "neo4j" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when connectorType is invalid", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    const res = await POST(
      makeRequest({ name: "T", chartType: "bar", connectorType: "mysql" }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when name exceeds 255 characters", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    const res = await POST(
      makeRequest({
        name: "x".repeat(256),
        chartType: "bar",
        connectorType: "neo4j",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when description exceeds 1000 characters", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    const res = await POST(
      makeRequest({
        name: "T",
        chartType: "bar",
        connectorType: "neo4j",
        description: "x".repeat(1001),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when tags exceed 20 items", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    const tags = Array.from({ length: 21 }, (_, i) => `tag-${i}`);
    const res = await POST(
      makeRequest({
        name: "T",
        chartType: "bar",
        connectorType: "neo4j",
        tags,
      }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when a tag exceeds 100 characters", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    const res = await POST(
      makeRequest({
        name: "T",
        chartType: "bar",
        connectorType: "neo4j",
        tags: ["x".repeat(101)],
      }),
    );
    expect(res.status).toBe(400);
  });

  it("creates template and returns 201 with envelope", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "tenant-x",
    });
    const created = {
      id: "t1",
      name: "My Template",
      chartType: "bar",
      connectorType: "neo4j",
      createdBy: "user-1",
    };
    const chain = makeInsertChain([created]);
    mockDb.insert.mockReturnValue(chain);

    const res = await POST(
      makeRequest({
        name: "My Template",
        chartType: "bar",
        connectorType: "neo4j",
        // Must be ignored: the tenant comes from the session, never the body.
        tenantId: "evil-tenant",
        createdBy: "someone-else",
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data).toEqual(created);
    expect(body.error).toBeNull();
    expect(chain.calls.values).toHaveLength(1);
    expect(chain.calls.values[0][0]).toMatchObject({
      tenantId: "tenant-x",
      createdBy: "user-1",
    });
  });

  // #1900: which types are valid is the REGISTRY's answer, not a union in the
  // app. "mysql" above is rejected because nothing registers it — not because
  // it is absent from a hardcoded list.
  it("accepts a template for a connector the app has never heard of", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      role: "creator",
      canWrite: true,
      tenantId: "default",
    });
    mockDb.insert.mockReturnValue(makeInsertChain([{ id: "t1" }]));

    const res = await POST(
      makeRequest({
        name: "Acme table",
        chartType: "table",
        connectorType: "acme-sheets",
      }),
    );

    expect(res.status).toBe(201);
  });
});
