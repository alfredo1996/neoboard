import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  makeSelectChain,
  resetDbMock,
  makeUpdateChain,
  makeDeleteChain,
  sqlColumns,
  sqlValues,
} from "@/__tests__/helpers/drizzle-mocks";
import { makeRequest, makeParams } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import type { ConnectionUsage } from "@/lib/db/connection-usage";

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
const mockEncryptJson = vi.fn((v: unknown) => `enc:${JSON.stringify(v)}`);
/** What the decrypt mock yields, named so assertions can refer to it. */
const STORED_CONFIG = {
  uri: "bolt://localhost:7687",
  username: "neo4j",
  password: "secret",
  database: "neo4j",
  connectionTimeout: 5000,
};
const mockDecryptJson = vi.fn(() => ({ ...STORED_CONFIG }));
const mockPrefetchSchema = vi.fn();
// Default: connection is NOT in use. Individual tests override per-scenario.
// The explicit generic is load-bearing — without it, vi.fn's return type is
// inferred from the default literal `dashboards: []`, pinning the array
// element type to `never` and breaking every `.mockResolvedValue(...)` that
// passes a real dashboard row.
const mockGetConnectionUsage = vi.fn<() => Promise<ConnectionUsage>>(
  async () => ({
    widgetCount: 0,
    dashboards: [],
  }),
);

const mockDb = {
  select: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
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

vi.mock("@/lib/auth/session", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/db", () => ({ db: mockDb }));
vi.mock("@/lib/crypto/crypto", () => ({
  encryptJson: mockEncryptJson,
  decryptJson: mockDecryptJson,
}));
vi.mock("@/lib/connector/schema-prefetch", () => ({
  prefetchSchema: mockPrefetchSchema,
}));
const mockToolsOfConnection = vi.fn();
const mockAuditTools = vi.fn();
vi.mock("@/lib/mcp/template-lock", () => ({
  toolsOfConnection: mockToolsOfConnection,
  auditTools: mockAuditTools,
}));
vi.mock("@/lib/db/connection-usage", () => ({
  getConnectionUsage: mockGetConnectionUsage,
}));
const mockCloseConnection = vi.fn();
vi.mock("@/lib/query/query-executor", () => ({
  closeConnection: mockCloseConnection,
}));
const mockForgetDeadConnector = vi.fn();
vi.mock("@/lib/query/middleware/dead-connector", () => ({
  forgetDeadConnector: mockForgetDeadConnector,
}));
const mockForgetIntrospections = vi.fn();
vi.mock("@/lib/connector/schema-cache", () => ({
  forgetIntrospections: mockForgetIntrospections,
}));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/auth/errors", () => ({ UnauthorizedError, ForbiddenError }));

const SESSION = {
  userId: "user-1",
  role: "creator",
  canWrite: true,
  tenantId: "t1",
};
const ADMIN_SESSION = {
  userId: "admin-1",
  role: "admin",
  canWrite: true,
  tenantId: "t1",
};

// ---------------------------------------------------------------------------
// GET /api/connections/[id]
// ---------------------------------------------------------------------------

describe("GET /api/connections/[id]", () => {
  let GET: (
    req: Request,
    ctx: { params: Promise<{ id: string }> },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    resetDbMock(mockDb);
    const mod = await import("../route");
    GET = mod.GET;
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireSession.mockRejectedValue(new UnauthorizedError());
    const res = await GET(makeRequest({}), makeParams("c1"));
    expect(res.status).toBe(401);
  });

  it("returns connection metadata in envelope (owner)", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const createdAt = new Date();
    const conn = {
      id: "c1",
      name: "My DB",
      type: "postgresql",
      createdAt,
      updatedAt: createdAt,
      visibility: "private",
      ownerId: "user-1",
    };
    const chain = makeSelectChain([conn]);
    mockDb.select.mockReturnValue(chain);

    const res = await GET(makeRequest({}), makeParams("c1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    // ownerId is replaced by the isOwner boolean (#901)
    expect(body.data.id).toBe("c1");
    expect(body.data.isOwner).toBe(true);
    expect(body.data.ownerId).toBeUndefined();
    expect(body.error).toBeNull();

    // The lookup is by id AND session tenant AND own-or-shared (#1607).
    expect(chain.calls.where).toHaveLength(1);
    const [expr] = chain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(
      expect.arrayContaining(["id", "tenant_id", "userId", "visibility"]),
    );
    expect(sqlValues(expr)).toEqual(
      expect.arrayContaining(["c1", "t1", "user-1", "shared"]),
    );
  });

  it("non-owner can read a tenant-shared connection's metadata, never the owner id (#901)", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const conn = {
      id: "c-shared",
      name: "Admin Postgres",
      type: "postgresql",
      createdAt: new Date(),
      updatedAt: new Date(),
      visibility: "shared",
      ownerId: "admin-1",
    };
    mockDb.select.mockReturnValue(makeSelectChain([conn]));

    const res = await GET(makeRequest({}), makeParams("c-shared"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.isOwner).toBe(false);
    expect(body.data.ownerId).toBeUndefined();
    expect(body.data.visibility).toBe("shared");
  });

  it("admin can view any connection in tenant", async () => {
    mockRequireSession.mockResolvedValue(ADMIN_SESSION);
    const conn = {
      id: "c1",
      name: "Other DB",
      type: "neo4j",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    // First select (owner check) returns empty
    mockDb.select.mockReturnValueOnce(makeSelectChain([]));
    // Second select (admin fallback) returns the connection
    const fallback = makeSelectChain([conn]);
    mockDb.select.mockReturnValueOnce(fallback);

    const res = await GET(makeRequest({}), makeParams("c1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.id).toBe("c1");

    // "Any connection" still means any in the admin's own tenant.
    expect(fallback.calls.where).toHaveLength(1);
    const [expr] = fallback.calls.where[0];
    expect(sqlColumns(expr)).toEqual(["id", "tenant_id"]);
    expect(sqlValues(expr)).toEqual(["c1", "t1"]);
  });

  it("returns 404 when not found or not owned", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.select.mockReturnValue(makeSelectChain([]));

    const res = await GET(makeRequest({}), makeParams("nonexistent"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("does not expose configEncrypted", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const conn = {
      id: "c1",
      name: "DB",
      type: "neo4j",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockDb.select.mockReturnValue(makeSelectChain([conn]));

    const res = await GET(makeRequest({}), makeParams("c1"));
    const body = await res.json();
    expect(body.data.configEncrypted).toBeUndefined();
  });

  it("returns decrypted config without password", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const conn = {
      id: "c1",
      name: "DB",
      type: "neo4j",
      configEncrypted: "enc:data",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockDb.select.mockReturnValue(makeSelectChain([conn]));

    const res = await GET(makeRequest({}), makeParams("c1"));
    const body = await res.json();
    expect(body.data.config).toBeDefined();
    expect(body.data.config.uri).toBe("bolt://localhost:7687");
    expect(body.data.config.username).toBe("neo4j");
    expect(body.data.config.database).toBe("neo4j");
    expect(body.data.config.connectionTimeout).toBe(5000);
    expect(body.data.config.password).toBeUndefined();
  });

  it("returns metadata with undefined config when configEncrypted is corrupted", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDecryptJson.mockImplementationOnce(() => {
      throw new Error("bad cipher");
    });
    const conn = {
      id: "c1",
      name: "DB",
      type: "neo4j",
      configEncrypted: "enc:corrupted",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockDb.select.mockReturnValue(makeSelectChain([conn]));

    const res = await GET(makeRequest({}), makeParams("c1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.config).toBeUndefined();
    expect(body.data.id).toBe("c1");
  });

  it("returns metadata with undefined config when configEncrypted is missing", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const conn = {
      id: "c1",
      name: "DB",
      type: "postgresql",
      createdAt: new Date(),
      updatedAt: new Date(),
      // no configEncrypted
    };
    mockDb.select.mockReturnValue(makeSelectChain([conn]));

    const res = await GET(makeRequest({}), makeParams("c1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.config).toBeUndefined();
  });

  it("admin fallback returns 404 when not found in tenant", async () => {
    mockRequireSession.mockResolvedValue(ADMIN_SESSION);
    // Both owner and admin fallback selects return empty
    mockDb.select.mockReturnValueOnce(makeSelectChain([]));
    const fallback = makeSelectChain([]);
    mockDb.select.mockReturnValueOnce(fallback);

    const res = await GET(makeRequest({}), makeParams("nonexistent"));
    expect(res.status).toBe(404);

    // "Not found in tenant": the fallback looked in the admin's tenant only.
    expect(fallback.calls.where).toHaveLength(1);
    const [expr] = fallback.calls.where[0];
    expect(sqlColumns(expr)).toEqual(["id", "tenant_id"]);
    expect(sqlValues(expr)).toEqual(["nonexistent", "t1"]);
  });

  it("returns 500 on unexpected error", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.select.mockImplementation(() => {
      throw new Error("db down");
    });

    const res = await GET(makeRequest({}), makeParams("c1"));
    expect(res.status).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/connections/[id]
// ---------------------------------------------------------------------------

describe("PATCH /api/connections/[id]", () => {
  let PATCH: (
    req: Request,
    ctx: { params: Promise<{ id: string }> },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    resetDbMock(mockDb);
    const mod = await import("../route");
    PATCH = mod.PATCH;
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireSession.mockRejectedValue(new UnauthorizedError());
    const res = await PATCH(
      makeRequest({ name: "New name" }),
      makeParams("c1"),
    );
    expect(res.status).toBe(401);
  });

  it("returns 403 for readers — must not update connection credentials/URIs (#971)", async () => {
    mockRequireSession.mockResolvedValue({
      ...SESSION,
      role: "reader",
      canWrite: false,
    });
    const res = await PATCH(
      makeRequest({ config: { uri: "postgresql://10.0.0.1:5432/db" } }),
      makeParams("c1"),
    );
    expect(res.status).toBe(403);
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  // #1983: a body naming nothing to change used to reach `.set({})`, which
  // Drizzle refuses — answered 500 "No values to set" for the caller's request.
  it("answers an empty body 400 and touches nothing", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const res = await PATCH(makeRequest({}), makeParams("c1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Nothing to update: send name, config or visibility",
    });
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("rejects visibility changes from non-admins (#901)", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const res = await PATCH(
      makeRequest({ visibility: "shared" }),
      makeParams("c1"),
    );
    expect(res.status).toBe(403);
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("admin can share an owned connection tenant-wide (#901)", async () => {
    mockRequireSession.mockResolvedValue(ADMIN_SESSION);
    const chain = makeUpdateChain([
      { id: "c1", name: "DB", type: "postgresql", visibility: "shared" },
    ]);
    mockDb.update.mockReturnValue(chain);

    const res = await PATCH(
      makeRequest({ visibility: "shared" }),
      makeParams("c1"),
    );
    expect(res.status).toBe(200);
    expect(chain.calls.set[0][0]).toMatchObject({ visibility: "shared" });

    // Sharing stays owner-scoped and tenant-scoped even for admins: the
    // where-clause is id + owner + session tenant (#901, #1607).
    expect(chain.calls.where).toHaveLength(1);
    const [expr] = chain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(
      expect.arrayContaining(["id", "userId", "tenant_id"]),
    );
    expect(sqlValues(expr)).toEqual(
      expect.arrayContaining(["c1", "admin-1", "t1"]),
    );
  });

  // #1997: nothing in the schema or database bumps updatedAt, so the route
  // must write it on every update path.
  describe("bumps updatedAt", () => {
    const FIXED = new Date("2026-01-02T03:04:05.000Z");

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(FIXED);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ["name", SESSION, { name: "New name" }],
      ["visibility", ADMIN_SESSION, { visibility: "shared" }],
      [
        "config",
        SESSION,
        { config: { uri: "bolt://new-host", username: "neo4j" } },
      ],
    ])("on a %s update", async (_, session, patch) => {
      mockRequireSession.mockResolvedValue(session);
      mockDb.select.mockReturnValue(
        makeSelectChain([{ configEncrypted: "enc:existing", type: "neo4j" }]),
      );
      const chain = makeUpdateChain([{ id: "c1" }]);
      mockDb.update.mockReturnValue(chain);

      const res = await PATCH(makeRequest(patch), makeParams("c1"));

      expect(res.status).toBe(200);
      expect(chain.calls.set[0][0]).toMatchObject({ updatedAt: FIXED });
    });
  });

  it("returns 404 when connection not owned", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.update.mockReturnValue(makeUpdateChain([]));
    const res = await PATCH(
      makeRequest({ name: "New name" }),
      makeParams("c1"),
    );
    expect(res.status).toBe(404);
  });

  it("updates name and returns envelope", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const updated = {
      id: "c1",
      name: "New name",
      type: "neo4j",
      updatedAt: new Date(),
    };
    const chain = makeUpdateChain([updated]);
    mockDb.update.mockReturnValue(chain);

    const res = await PATCH(
      makeRequest({ name: "New name" }),
      makeParams("c1"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual(updated);
    expect(body.error).toBeNull();

    // The update is scoped to id + owner + session tenant (#1607).
    expect(chain.calls.where).toHaveLength(1);
    const [expr] = chain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(
      expect.arrayContaining(["id", "userId", "tenant_id"]),
    );
    expect(sqlValues(expr)).toEqual(
      expect.arrayContaining(["c1", "user-1", "t1"]),
    );
  });

  it("re-encrypts config and triggers prefetch", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const existing = {
      configEncrypted: "enc:existing",
      type: "neo4j",
    };
    const selectChain = makeSelectChain([existing]);
    mockDb.select.mockReturnValue(selectChain);
    const updated = {
      id: "c1",
      name: "Neo4j",
      type: "neo4j",
      updatedAt: new Date(),
    };
    mockDb.update.mockReturnValue(makeUpdateChain([updated]));

    await PATCH(
      makeRequest({
        config: {
          uri: "bolt://new-host",
          username: "neo4j",
          password: "newpass",
        },
      }),
      makeParams("c1"),
    );

    // The stored-credentials read that feeds the password merge is scoped
    // to id + owner + session tenant — a cross-tenant read here would leak
    // another tenant's password into the merged config (#1607).
    expect(selectChain.calls.where).toHaveLength(1);
    const [expr] = selectChain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(
      expect.arrayContaining(["id", "userId", "tenant_id"]),
    );
    expect(sqlValues(expr)).toEqual(
      expect.arrayContaining(["c1", "user-1", "t1"]),
    );

    expect(mockEncryptJson).toHaveBeenCalledWith({
      uri: "bolt://new-host",
      username: "neo4j",
      password: "newpass",
    });
    // A repointed connection must be dialled again at once: the memo would
    // otherwise replay the old host's failure for its whole TTL (#1888).
    expect(mockForgetDeadConnector).toHaveBeenCalledExactlyOnceWith("t1", "c1");
    expect(mockForgetIntrospections).toHaveBeenCalledExactlyOnceWith(
      "t1",
      "c1",
    );
    expect(mockCloseConnection).toHaveBeenCalledWith("neo4j", {
      uri: "bolt://localhost:7687",
      username: "neo4j",
      password: "secret",
      database: "neo4j",
      connectionTimeout: 5000,
    });
    expect(mockPrefetchSchema).toHaveBeenCalledWith(
      "neo4j",
      {
        uri: "bolt://new-host",
        username: "neo4j",
        password: "newpass",
      },
      {
        tenantId: "t1",
        connectionId: "c1",
        configEncrypted: expect.any(String),
      },
    );
  });

  it("recomputes the stored address when the config changes (#2265)", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.select.mockReturnValue(
      makeSelectChain([{ configEncrypted: "enc:existing", type: "neo4j" }]),
    );
    const chain = makeUpdateChain([{ id: "c1", type: "neo4j" }]);
    mockDb.update.mockReturnValue(chain);

    await PATCH(
      makeRequest({
        config: { uri: "bolt://new-host:7687", username: "neo4j" },
      }),
      makeParams("c1"),
    );

    expect(chain.calls.set[0][0]).toMatchObject({
      displayAddress: "bolt://new-host:7687",
    });
  });

  it("allows config without password (merges with existing)", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    // First select to fetch existing encrypted config
    const existing = {
      id: "c1",
      configEncrypted: "enc:existing",
      type: "neo4j",
    };
    mockDb.select.mockReturnValue(makeSelectChain([existing]));
    const updated = {
      id: "c1",
      name: "Neo4j",
      type: "neo4j",
      updatedAt: new Date(),
    };
    mockDb.update.mockReturnValue(makeUpdateChain([updated]));

    const res = await PATCH(
      makeRequest({
        config: { uri: "bolt://new-host", username: "neo4j", database: "mydb" },
      }),
      makeParams("c1"),
    );

    expect(res.status).toBe(200);
    // Should merge existing password into new config
    expect(mockEncryptJson).toHaveBeenCalledWith(
      expect.objectContaining({
        uri: "bolt://new-host",
        username: "neo4j",
        password: "secret",
      }),
    );
  });

  it("still calls prefetchSchema when the password is omitted", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const existing = {
      configEncrypted: "enc:existing",
      type: "neo4j",
    };
    mockDb.select.mockReturnValue(makeSelectChain([existing]));
    const updated = {
      id: "c1",
      name: "Neo4j",
      type: "neo4j",
      updatedAt: new Date(),
    };
    mockDb.update.mockReturnValue(makeUpdateChain([updated]));

    await PATCH(
      makeRequest({
        config: { uri: "bolt://new-host", username: "neo4j" },
      }),
      makeParams("c1"),
    );

    // prefetchSchema should still be called because the merged config has a password
    // (merged from existing encrypted config)
    expect(mockPrefetchSchema).toHaveBeenCalled();
  });

  it("answers 404 for a config update on a connection the caller does not own, and stores nothing", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    // The owner- and tenant-scoped read finds no row.
    mockDb.select.mockReturnValue(makeSelectChain([]));

    const res = await PATCH(
      makeRequest({
        config: { uri: "bolt://new-host", username: "neo4j" },
      }),
      makeParams("c1"),
    );

    expect(res.status).toBe(404);
    expect(mockEncryptJson).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockPrefetchSchema).not.toHaveBeenCalled();
  });

  it("returns 400 with a per-field message when the config fails its descriptor", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.select.mockReturnValue(
      makeSelectChain([{ configEncrypted: "enc:existing", type: "neo4j" }]),
    );
    const res = await PATCH(
      makeRequest({ config: { uri: "", maxPoolSize: 0 } }),
      makeParams("c1"),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.details.fields).toEqual({
      uri: "URI is required",
      username: "Username is required",
      maxPoolSize: "Max Pool Size must be at least 1",
    });
    expect(mockEncryptJson).not.toHaveBeenCalled();
  });

  it("returns 400 when stored credentials are corrupted and password is omitted", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDecryptJson.mockImplementationOnce(() => {
      throw new Error("bad cipher");
    });
    const existing = { configEncrypted: "enc:corrupted", type: "neo4j" };
    mockDb.select.mockReturnValue(makeSelectChain([existing]));

    const res = await PATCH(
      makeRequest({
        config: { uri: "bolt://new-host", username: "neo4j" }, // no password
      }),
      makeParams("c1"),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toMatch(/re-enter the password/i);
    // Must NOT have proceeded to encrypt or update
    expect(mockEncryptJson).not.toHaveBeenCalled();
  });

  it("updates only name without touching config when config is omitted", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const updated = {
      id: "c1",
      name: "Renamed",
      type: "neo4j",
      updatedAt: new Date(),
    };
    const chain = makeUpdateChain([updated]);
    mockDb.update.mockReturnValue(chain);

    const res = await PATCH(makeRequest({ name: "Renamed" }), makeParams("c1"));

    expect(res.status).toBe(200);
    expect(mockEncryptJson).not.toHaveBeenCalled();
    expect(mockPrefetchSchema).not.toHaveBeenCalled();
    // A rename keeps the stored address (#2265).
    expect(Object.keys(chain.calls.set[0][0] as object)).not.toContain(
      "displayAddress",
    );
  });

  it("returns 500 on unexpected error during PATCH", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.update.mockImplementation(() => {
      throw new Error("db down");
    });

    const res = await PATCH(
      makeRequest({ name: "New name" }),
      makeParams("c1"),
    );
    expect(res.status).toBe(500);
  });

  it("calls prefetchSchema when password is explicitly provided", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    // PATCH reads the existing row to merge the config (route.ts:132-137).
    // This test passed only when an earlier one happened to leave a select
    // stub behind (#1630).
    mockDb.select.mockReturnValue(
      makeSelectChain([{ configEncrypted: "enc", type: "postgresql" }]),
    );
    const updated = {
      id: "c1",
      name: "PostgreSQL",
      type: "postgresql",
      updatedAt: new Date(),
    };
    mockDb.update.mockReturnValue(makeUpdateChain([updated]));

    await PATCH(
      makeRequest({
        config: {
          uri: "postgresql://localhost:5432",
          username: "pg",
          password: "newpass",
        },
      }),
      makeParams("c1"),
    );

    expect(mockPrefetchSchema).toHaveBeenCalledWith(
      "postgresql",
      {
        uri: "postgresql://localhost:5432",
        username: "pg",
        password: "newpass",
      },
      {
        tenantId: "t1",
        connectionId: "c1",
        configEncrypted: expect.any(String),
      },
    );
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/connections/[id]
// ---------------------------------------------------------------------------

describe("DELETE /api/connections/[id]", () => {
  let DELETE: (
    req: Request,
    ctx: { params: Promise<{ id: string }> },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<any>;

  // Helper: Request stub with a URL so `new URL(request.url)` resolves.
  // The route parses `?force=true` from this URL.
  const req = (url = "http://localhost/api/connections/c1") =>
    ({ url }) as unknown as Request;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    resetDbMock(mockDb);
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 0,
      dashboards: [],
    });
    mockToolsOfConnection.mockResolvedValue([]);
    // DELETE reads the row before deleting it, to evict the cached driver
    // (route.ts:269-277). Every test here needs that select; they were getting
    // it from whatever an earlier describe had left behind (#1630).
    mockDb.select.mockReturnValue(
      makeSelectChain([
        { name: "PostgreSQL", type: "postgresql", configEncrypted: null },
      ]),
    );
    const mod = await import("../route");
    DELETE = mod.DELETE;
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireSession.mockRejectedValue(new UnauthorizedError());
    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(401);
  });

  it("returns 404 when connection not found", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.delete.mockReturnValue(makeDeleteChain([]));
    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(404);
  });

  it("deletes and returns envelope when no widgets reference the connection", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const selectChain = makeSelectChain([
      { name: "PostgreSQL", type: "postgresql", configEncrypted: null },
    ]);
    mockDb.select.mockReturnValue(selectChain);
    const deleteChain = makeDeleteChain([{ id: "c1" }]);
    mockDb.delete.mockReturnValue(deleteChain);
    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.deleted).toBe(true);
    expect(body.error).toBeNull();
    // Nothing left to remember (#1888).
    expect(mockForgetDeadConnector).toHaveBeenCalledExactlyOnceWith("t1", "c1");
    expect(mockForgetIntrospections).toHaveBeenCalledExactlyOnceWith(
      "t1",
      "c1",
    );

    // Both the pre-delete read and the delete itself are scoped to
    // id + owner + session tenant (#1607).
    for (const chain of [selectChain, deleteChain]) {
      expect(chain.calls.where).toHaveLength(1);
      const [expr] = chain.calls.where[0];
      expect(sqlColumns(expr)).toEqual(
        expect.arrayContaining(["id", "userId", "tenant_id"]),
      );
      expect(sqlValues(expr)).toEqual(
        expect.arrayContaining(["c1", "user-1", "t1"]),
      );
    }
  });

  // The cached driver holds an open pool, so a delete has to evict it — but
  // only when the stored config can still be read.
  it("evicts the cached driver when the stored config decrypts", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.select.mockReturnValue(
      makeSelectChain([
        { name: "PostgreSQL", type: "postgresql", configEncrypted: "enc:data" },
      ]),
    );
    mockDb.delete.mockReturnValue(makeDeleteChain([{ id: "c1" }]));

    const res = await DELETE(req(), makeParams("c1"));

    expect(res.status).toBe(200);
    expect(mockCloseConnection).toHaveBeenCalledExactlyOnceWith(
      "postgresql",
      STORED_CONFIG,
    );
  });

  it("still deletes when the stored config cannot be decrypted, and evicts nothing", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    // Once, so the default implementation survives for whichever test the
    // shuffle runs next.
    mockDecryptJson.mockImplementationOnce(() => {
      throw new Error("bad key");
    });
    mockDb.select.mockReturnValue(
      makeSelectChain([
        {
          name: "PostgreSQL",
          type: "postgresql",
          configEncrypted: "enc:corrupted",
        },
      ]),
    );
    mockDb.delete.mockReturnValue(makeDeleteChain([{ id: "c1" }]));

    const res = await DELETE(req(), makeParams("c1"));

    expect(res.status).toBe(200);
    expect((await res.json()).data.deleted).toBe(true);
    // Nothing to evict — a corrupted config leaves no credentials to key the
    // cached pool by, and the row must still go.
    expect(mockCloseConnection).not.toHaveBeenCalled();
    expect(mockForgetDeadConnector).toHaveBeenCalledExactlyOnceWith("t1", "c1");
  });

  // -------------------------------------------------------------------------
  // #509 — in-use guard
  // -------------------------------------------------------------------------

  it("returns 409 CONFLICT when widgets reference the connection and !force", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 3,
      dashboards: [
        { id: "d1", name: "Sales Overview", widgetCount: 2 },
        { id: "d2", name: "Inventory", widgetCount: 1 },
      ],
    });

    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(409);

    const body = await res.json();
    expect(body.error.code).toBe("CONFLICT");
    expect(body.error.message).toMatch(/3 widgets.*2 dashboards/);
    expect(body.error.details.usage.widgetCount).toBe(3);
    expect(body.error.details.usage.dashboards).toHaveLength(2);

    // Critically: the delete MUST NOT have been called.
    expect(mockDb.delete).not.toHaveBeenCalled();
  });

  it("returns 409 when only tools use the connection, naming them, and deletes nothing (F2)", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockToolsOfConnection.mockResolvedValue([{ id: "tool1", slug: "actors" }]);
    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.message).toBe("Connection is in use by 1 tool");
    expect(body.error.details.usage.tools).toEqual(["saved_actors"]);
    expect(mockDb.delete).not.toHaveBeenCalled();
  });

  it("?force=true audits one tool.delete row per tool the connection takes with it (F2)", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const tools = [
      { id: "tool1", slug: "actors" },
      { id: "tool2", slug: "movies" },
    ];
    mockToolsOfConnection.mockResolvedValue(tools);
    mockDb.delete.mockReturnValue(makeDeleteChain([{ id: "c1" }]));
    const res = await DELETE(
      req("http://localhost/api/connections/c1?force=true"),
      makeParams("c1"),
    );
    expect(res.status).toBe(200);
    expect(mockAuditTools).toHaveBeenCalledWith(
      expect.anything(),
      { userId: SESSION.userId, tenantId: SESSION.tenantId },
      tools,
      "tool.delete",
      { cause: "connection deleted", connectionId: "c1" },
    );
  });

  it("audits no tool row when the delete finds no connection", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockToolsOfConnection.mockResolvedValue([{ id: "tool1", slug: "a" }]);
    mockDb.delete.mockReturnValue(makeDeleteChain([]));
    const res = await DELETE(
      req("http://localhost/api/connections/c1?force=true"),
      makeParams("c1"),
    );
    expect(res.status).toBe(404);
    expect(mockAuditTools).not.toHaveBeenCalled();
  });

  it("pluralizes correctly when exactly 1 widget blocks the delete", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 1,
      dashboards: [{ id: "d1", name: "Dashboard A", widgetCount: 1 }],
    });
    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.message).toBe(
      "Connection is in use by 1 widget across 1 dashboard",
    );
  });

  it("?force=true bypasses the guard and deletes the in-use connection", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 3,
      dashboards: [{ id: "d1", name: "In-use", widgetCount: 3 }],
    });
    mockDb.delete.mockReturnValue(makeDeleteChain([{ id: "c1" }]));

    const res = await DELETE(
      req("http://localhost/api/connections/c1?force=true"),
      makeParams("c1"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.deleted).toBe(true);
    // Usage helper is skipped entirely on the force path — no need to
    // compute a breakdown we're about to ignore.
    expect(mockGetConnectionUsage).not.toHaveBeenCalled();
    expect(mockDb.delete).toHaveBeenCalled();
  });

  it("admin delete goes through the in-use guard too", async () => {
    mockRequireSession.mockResolvedValue(ADMIN_SESSION);
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 2,
      dashboards: [{ id: "d1", name: "Tenant dash", widgetCount: 2 }],
    });

    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(409);
    // Admins still need to pass ?force=true to actually delete.
    expect(mockDb.delete).not.toHaveBeenCalled();
  });

  it("admin deletes using tenant-only WHERE clause (no owner match required)", async () => {
    mockRequireSession.mockResolvedValue(ADMIN_SESSION);
    const selectChain = makeSelectChain([
      { name: "PostgreSQL", type: "postgresql", configEncrypted: null },
    ]);
    mockDb.select.mockReturnValue(selectChain);
    const deleteChain = makeDeleteChain([{ id: "c1" }]);
    mockDb.delete.mockReturnValue(deleteChain);

    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.deleted).toBe(true);
    expect(mockDb.delete).toHaveBeenCalled();

    // Exactly id + tenant: no owner column, but never tenant-less (#1607).
    for (const chain of [selectChain, deleteChain]) {
      expect(chain.calls.where).toHaveLength(1);
      const [expr] = chain.calls.where[0];
      expect(sqlColumns(expr)).toEqual(["id", "tenant_id"]);
      expect(sqlValues(expr)).toEqual(["c1", "t1"]);
    }
  });

  it("returns 500 on unexpected error during DELETE", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockGetConnectionUsage.mockRejectedValue(new Error("usage query failed"));

    const res = await DELETE(req(), makeParams("c1"));
    expect(res.status).toBe(500);
  });

  it("force=anything-other-than-true does NOT bypass the guard", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 1,
      dashboards: [{ id: "d1", name: "A", widgetCount: 1 }],
    });

    const res = await DELETE(
      req("http://localhost/api/connections/c1?force=1"),
      makeParams("c1"),
    );
    expect(res.status).toBe(409);
    expect(mockGetConnectionUsage).toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // #1995 — readers cannot delete connections, even ones they own (a demoted
  // creator or admin keeps their rows)
  // -------------------------------------------------------------------------

  const READER_SESSION = { ...SESSION, role: "reader", canWrite: false };

  it.each([
    ["a plain delete", "http://localhost/api/connections/c1"],
    ["?force=true", "http://localhost/api/connections/c1?force=true"],
  ])(
    "returns 403 for a reader on %s, before any DB read",
    async (_label, url) => {
      mockRequireSession.mockResolvedValue(READER_SESSION);
      mockDb.delete.mockReturnValue(makeDeleteChain([{ id: "c1" }]));

      const res = await DELETE(req(url), makeParams("c1"));

      expect(res.status).toBe(403);
      expect(mockGetConnectionUsage).not.toHaveBeenCalled();
      expect(mockDb.select).not.toHaveBeenCalled();
      expect(mockDb.delete).not.toHaveBeenCalled();
    },
  );

  it("returns 403, not 409, for a reader on an in-use connection — no usage breakdown", async () => {
    mockRequireSession.mockResolvedValue(READER_SESSION);
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 3,
      dashboards: [{ id: "d1", name: "Shared dash", widgetCount: 3 }],
    });

    const res = await DELETE(req(), makeParams("c1"));

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.details?.usage).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // #1996 — the owner/tenant lookup runs before the in-use guard, so only a
  // caller who may delete the connection ever sees the 409 breakdown
  // -------------------------------------------------------------------------

  it("returns 404, not 409, for a non-owner or an id with no row (a dangling widget reference left by a force delete)", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    // At the mock layer both cases are the same: the scoped select finds nothing.
    mockDb.select.mockReturnValue(makeSelectChain([]));
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 3,
      dashboards: [{ id: "d1", name: "Someone else's", widgetCount: 3 }],
    });

    const res = await DELETE(req(), makeParams("c1"));

    expect(res.status).toBe(404);
    expect(mockGetConnectionUsage).not.toHaveBeenCalled();
    expect(mockDb.delete).not.toHaveBeenCalled();
  });

  it("returns 404, not 409, for an admin when the id has no row in the tenant", async () => {
    mockRequireSession.mockResolvedValue(ADMIN_SESSION);
    mockDb.select.mockReturnValue(makeSelectChain([]));
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 2,
      dashboards: [{ id: "d1", name: "Tenant dash", widgetCount: 2 }],
    });

    const res = await DELETE(req(), makeParams("c1"));

    expect(res.status).toBe(404);
    expect(mockGetConnectionUsage).not.toHaveBeenCalled();
    expect(mockDb.delete).not.toHaveBeenCalled();
  });

  it("looks the row up by id + owner + tenant before computing usage", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    const selectChain = makeSelectChain([
      { name: "PostgreSQL", type: "postgresql", configEncrypted: null },
    ]);
    mockDb.select.mockReturnValue(selectChain);
    mockGetConnectionUsage.mockResolvedValue({
      widgetCount: 1,
      dashboards: [{ id: "d1", name: "A", widgetCount: 1 }],
    });

    const res = await DELETE(req(), makeParams("c1"));

    expect(res.status).toBe(409);
    expect(selectChain.calls.where).toHaveLength(1);
    const [expr] = selectChain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(["id", "userId", "tenant_id"]);
    expect(sqlValues(expr)).toEqual(["c1", "user-1", "t1"]);
    expect(mockDb.select.mock.invocationCallOrder[0]).toBeLessThan(
      mockGetConnectionUsage.mock.invocationCallOrder[0],
    );
  });

  it("returns 404 on ?force=true when the owner has no such row, without deleting", async () => {
    mockRequireSession.mockResolvedValue(SESSION);
    mockDb.select.mockReturnValue(makeSelectChain([]));
    mockDb.delete.mockReturnValue(makeDeleteChain([]));

    const res = await DELETE(
      req("http://localhost/api/connections/c1?force=true"),
      makeParams("c1"),
    );

    expect(res.status).toBe(404);
    expect(mockDb.delete).not.toHaveBeenCalled();
  });
});
