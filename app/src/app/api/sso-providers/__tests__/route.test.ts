import { describe, it, expect, vi, beforeEach } from "vitest";
import { DrizzleQueryError } from "drizzle-orm";
import {
  makeSelectChain,
  resetDbMock,
  makeInsertChain,
  makeDeleteChain,
  makeUpdateChain,
  sqlColumns,
  sqlValues,
} from "@/__tests__/helpers/drizzle-mocks";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockRequireAdmin =
  vi.fn<() => Promise<{ userId: string; tenantId: string; role: string }>>();
const mockEncrypt = vi.fn((s: string) => `encrypted:${s}`);

const mockDb = {
  select: vi.fn(),
  insert: vi.fn(),
  delete: vi.fn(),
  update: vi.fn(),
};
const mockInvalidateCache = vi.fn();
// vi.hoisted: vi.mock factories are hoisted above top-level consts, so the
// mock must be created in the hoisted scope to stay safe if a future refactor
// switches this file to a static import of the route.
const { mockAuditRequest } = vi.hoisted(() => ({ mockAuditRequest: vi.fn() }));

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

vi.mock("@/lib/auth/session", () => ({ requireAdmin: mockRequireAdmin }));
vi.mock("@/lib/db", () => ({ db: mockDb }));
// Audit is mocked so route assertions aren't polluted by its own db.insert.
vi.mock("@/lib/audit/audit", () => ({
  auditRequest: mockAuditRequest,
  auditLog: vi.fn(),
}));
vi.mock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/auth/sso/provider-cache", () => ({
  invalidateProviderCache: mockInvalidateCache,
}));

// A load spy: the route must not pull in the connectors and their drivers.
const connectorLibrary = vi.hoisted(() => ({ loaded: false }));
vi.mock("@neoboard/connection", () => {
  connectorLibrary.loaded = true;
  return {};
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADMIN_SESSION = {
  userId: "admin-1",
  tenantId: "default",
  role: "admin",
  canWrite: true,
};

const validProvider = {
  name: "Company SSO",
  issuer: "https://idp.example.com",
  clientId: "client-123",
  clientSecret: "secret-456",
  scopes: "openid profile email",
};

// ---------------------------------------------------------------------------
// Tests — GET /api/sso-providers
// ---------------------------------------------------------------------------

it("loads no connector library", async () => {
  await import("../route");
  expect(connectorLibrary.loaded).toBe(false);
});

describe("GET /api/sso-providers", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let GET: (req: Request) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    resetDbMock(mockDb);
    vi.doMock("@/lib/auth/session", () => ({
      requireAdmin: mockRequireAdmin,
    }));
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("@/lib/audit/audit", () => ({
      auditRequest: mockAuditRequest,
      auditLog: vi.fn(),
    }));
    vi.doMock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
    vi.doMock("next/server", () => nextResponseMockFactory());
    vi.doMock("@/lib/auth/sso/provider-cache", () => ({
      invalidateProviderCache: mockInvalidateCache,
    }));
    vi.stubEnv("NEOBOARD_EDITION", "enterprise");
    const mod = await import("../route");
    GET = mod.GET;
  });

  it("returns 402 ENTERPRISE_REQUIRED when NEOBOARD_EDITION is not enterprise", async () => {
    vi.stubEnv("NEOBOARD_EDITION", "");
    // Re-import to pick up the env change
    vi.resetModules();
    vi.doMock("@/lib/auth/session", () => ({
      requireAdmin: mockRequireAdmin,
    }));
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("@/lib/audit/audit", () => ({
      auditRequest: mockAuditRequest,
      auditLog: vi.fn(),
    }));
    vi.doMock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
    vi.doMock("next/server", () => nextResponseMockFactory());
    vi.doMock("@/lib/auth/sso/provider-cache", () => ({
      invalidateProviderCache: mockInvalidateCache,
    }));
    const mod = await import("../route");
    const res = await mod.GET();
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.error.code).toBe("ENTERPRISE_REQUIRED");
    expect(body.error.message).toMatch(/sso|enterprise/i);
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireAdmin.mockRejectedValue(new UnauthorizedError());
    const res = await GET(makeRequest(null));
    expect(res.status).toBe(401);
  });

  it("returns 403 when non-admin", async () => {
    mockRequireAdmin.mockRejectedValue(new ForbiddenError());
    const res = await GET(makeRequest(null));
    expect(res.status).toBe(403);
  });

  it("returns empty array when no providers configured", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.select.mockReturnValue(makeSelectChain([]));
    const res = await GET(makeRequest(null));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([]);
  });

  it("returns providers without client secrets", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const rows = [
      {
        id: "sso-1",
        name: "Company SSO",
        protocol: "oidc",
        issuer: "https://idp.example.com",
        clientId: "client-123",
        scopes: "openid profile email",
        claimMappings: null,
        autoProvision: true,
        defaultRole: "creator",
        enforceSso: false,
        enabled: true,
        createdAt: new Date("2026-01-01"),
        updatedAt: new Date("2026-01-01"),
      },
    ];
    const chain = makeSelectChain(rows);
    mockDb.select.mockReturnValue(chain);
    const res = await GET(makeRequest(null));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).not.toHaveProperty("clientSecretEncrypted");
    expect(body.data[0].name).toBe("Company SSO");
    // The list is scoped to the session tenant (#1607).
    expect(chain.calls.where).toHaveLength(1);
    const [expr] = chain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(["tenant_id"]);
    expect(sqlValues(expr)).toEqual(["default"]);
  });
});

// ---------------------------------------------------------------------------
// Tests — POST /api/sso-providers
// ---------------------------------------------------------------------------

describe("POST /api/sso-providers", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let POST: (req: Request) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    resetDbMock(mockDb);
    vi.doMock("@/lib/auth/session", () => ({
      requireAdmin: mockRequireAdmin,
    }));
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("@/lib/audit/audit", () => ({
      auditRequest: mockAuditRequest,
      auditLog: vi.fn(),
    }));
    vi.doMock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
    vi.doMock("next/server", () => nextResponseMockFactory());
    vi.mock("@/lib/auth/errors", () => ({ UnauthorizedError, ForbiddenError }));
    // Pin enterprise so these tests are deterministic; community-mode is
    // exercised by the dedicated 402 contract tests below.
    vi.stubEnv("NEOBOARD_EDITION", "enterprise");
    const mod = await import("../route");
    POST = mod.POST;
  });

  it("returns 402 ENTERPRISE_REQUIRED on community edition", async () => {
    vi.stubEnv("NEOBOARD_EDITION", "");
    vi.resetModules();
    vi.doMock("@/lib/auth/session", () => ({
      requireAdmin: mockRequireAdmin,
    }));
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("@/lib/audit/audit", () => ({
      auditRequest: mockAuditRequest,
      auditLog: vi.fn(),
    }));
    vi.doMock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
    vi.doMock("next/server", () => nextResponseMockFactory());
    vi.doMock("@/lib/auth/sso/provider-cache", () => ({
      invalidateProviderCache: mockInvalidateCache,
    }));
    const mod = await import("../route");
    const res = await mod.POST(makeRequest(validProvider));
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.error.code).toBe("ENTERPRISE_REQUIRED");
    expect(body.error.message).toMatch(/sso|enterprise/i);
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireAdmin.mockRejectedValue(new UnauthorizedError());
    const res = await POST(makeRequest(validProvider));
    expect(res.status).toBe(401);
  });

  it("returns 400 when name is missing", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const res = await POST(makeRequest({ ...validProvider, name: undefined }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when issuer is not a valid URL", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const res = await POST(
      makeRequest({ ...validProvider, issuer: "not-a-url" }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when clientId is missing", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const res = await POST(
      makeRequest({ ...validProvider, clientId: undefined }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when clientSecret is missing", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const res = await POST(
      makeRequest({ ...validProvider, clientSecret: undefined }),
    );
    expect(res.status).toBe(400);
  });

  // The shape a real database gives (duplicate-issuer.db.test.ts): drizzle's
  // wrapper, whose message holds only the query, around the driver's error.
  it.each([
    ["sso_provider_tenant_issuer_unique", 409, "CONFLICT"],
    ["sso_provider_pkey", 500, "INTERNAL_ERROR"],
  ])("answers a violation of %s with %i", async (constraint, status, code) => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.select.mockReturnValue(makeSelectChain([]));
    const driverError = Object.assign(
      new Error(
        `duplicate key value violates unique constraint "${constraint}"`,
      ),
      { code: "23505", constraint_name: constraint },
    );
    mockDb.insert.mockReturnValue({
      values: () => ({
        returning: () =>
          Promise.reject(
            new DrizzleQueryError(
              'insert into "sso_provider"',
              [],
              driverError,
            ),
          ),
      }),
    });

    const res = await POST(makeRequest(validProvider));
    const { error } = await res.json();

    expect(res.status).toBe(status);
    expect(error.code).toBe(code);
    expect(
      error.message === "An SSO provider with this issuer already exists",
    ).toBe(status === 409);
  });

  it("returns 409 when max providers (5) reached", async () => {
    mockRequireAdmin.mockResolvedValue({
      ...ADMIN_SESSION,
      tenantId: "tenant-x",
    });
    // Count check: 5 existing providers (at limit)
    const chain = makeSelectChain([
      { id: "1" },
      { id: "2" },
      { id: "3" },
      { id: "4" },
      { id: "5" },
    ]);
    mockDb.select.mockReturnValue(chain);
    const res = await POST(makeRequest(validProvider));
    expect(res.status).toBe(409);
    // The limit is per tenant, so the count must be scoped to the session's.
    expect(chain.calls.where).toHaveLength(1);
    const [expr] = chain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(["tenant_id"]);
    expect(sqlValues(expr)).toEqual(["tenant-x"]);
  });

  it("encrypts client secret before storing", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    // Count check: under limit
    mockDb.select.mockReturnValue(makeSelectChain([]));

    let capturedValues: Record<string, unknown> | null = null;
    const insertChain = {
      values: (vals: Record<string, unknown>) => {
        capturedValues = vals;
        return insertChain;
      },
      returning: () =>
        Promise.resolve([
          {
            id: "new-sso",
            name: "Company SSO",
            protocol: "oidc",
            issuer: "https://idp.example.com",
            clientId: "client-123",
            enabled: true,
            createdAt: new Date(),
          },
        ]),
    };
    mockDb.insert.mockReturnValue(insertChain);

    await POST(makeRequest(validProvider));

    expect(capturedValues).not.toBeNull();
    expect(mockEncrypt).toHaveBeenCalledWith("secret-456");
    expect(capturedValues!.clientSecretEncrypted).toBe("encrypted:secret-456");
    // Raw secret must NOT be stored
    expect(capturedValues!).not.toHaveProperty("clientSecret");
  });

  it("returns 201 with created provider on valid request", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.select
      .mockReturnValueOnce(makeSelectChain([]))
      .mockReturnValueOnce(makeSelectChain([]));

    const insertedRow = {
      id: "new-sso",
      name: "Company SSO",
      protocol: "oidc",
      issuer: "https://idp.example.com",
      clientId: "client-123",
      scopes: "openid profile email",
      claimMappings: null,
      autoProvision: true,
      defaultRole: "creator",
      enforceSso: false,
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockDb.insert.mockReturnValue(makeInsertChain([insertedRow]));
    const res = await POST(makeRequest(validProvider));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.name).toBe("Company SSO");
    expect(body.data).not.toHaveProperty("clientSecretEncrypted");
  });

  it("records an sso.provider.create audit entry with no secret (#1234)", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.select
      .mockReturnValueOnce(makeSelectChain([]))
      .mockReturnValueOnce(makeSelectChain([]));
    mockDb.insert.mockReturnValue(
      makeInsertChain([
        {
          id: "new-sso",
          name: "Company SSO",
          issuer: "https://idp.example.com",
        },
      ]),
    );

    await POST(makeRequest(validProvider));

    expect(mockAuditRequest).toHaveBeenCalledTimes(1);
    const [, entry] = mockAuditRequest.mock.calls[0];
    expect(entry).toMatchObject({
      action: "sso.provider.create",
      resourceType: "sso_provider",
      resourceId: "new-sso",
      tenantId: ADMIN_SESSION.tenantId,
      userId: ADMIN_SESSION.userId,
    });
    // The client secret — raw or encrypted — must never reach the trail.
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("secret-456");
    expect(serialized).not.toContain("encrypted:");
  });

  it("writes no audit entry when the payload is rejected (#1234)", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);

    const res = await POST(makeRequest({ ...validProvider, name: "" }));

    expect(res.status).toBe(400);
    expect(mockAuditRequest).not.toHaveBeenCalled();
  });

  it("stores tenantId from session", async () => {
    mockRequireAdmin.mockResolvedValue({
      ...ADMIN_SESSION,
      tenantId: "tenant-x",
    });
    mockDb.select.mockReturnValue(makeSelectChain([]));
    const insertChain = makeInsertChain([
      { id: "sso-1", name: "SSO", createdAt: new Date() },
    ]);
    mockDb.insert.mockReturnValue(insertChain);

    // The body carries a tenantId too; the session one must win.
    await POST(makeRequest({ ...validProvider, tenantId: "tenant-evil" }));
    expect(insertChain.calls.values).toHaveLength(1);
    expect(insertChain.calls.values[0][0]).toMatchObject({
      tenantId: "tenant-x",
    });
  });

  it("accepts optional claim mappings", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.select
      .mockReturnValueOnce(makeSelectChain([]))
      .mockReturnValueOnce(makeSelectChain([]));

    let capturedValues: Record<string, unknown> | null = null;
    const insertChain = {
      values: (vals: Record<string, unknown>) => {
        capturedValues = vals;
        return insertChain;
      },
      returning: () =>
        Promise.resolve([{ id: "sso-1", name: "SSO", createdAt: new Date() }]),
    };
    mockDb.insert.mockReturnValue(insertChain);

    const claimMappings = {
      claimKey: "groups",
      adminValue: "neoboard-admins",
      creatorValue: "neoboard-editors",
      readerValue: "neoboard-viewers",
    };

    await POST(makeRequest({ ...validProvider, claimMappings }));
    expect(capturedValues).not.toBeNull();
    expect(capturedValues!.claimMappings).toEqual(claimMappings);
  });
});

// ---------------------------------------------------------------------------
// Tests — DELETE /api/sso-providers
// ---------------------------------------------------------------------------

describe("DELETE /api/sso-providers", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let DELETE: (req: Request) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    resetDbMock(mockDb);
    vi.doMock("@/lib/auth/session", () => ({
      requireAdmin: mockRequireAdmin,
    }));
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("@/lib/audit/audit", () => ({
      auditRequest: mockAuditRequest,
      auditLog: vi.fn(),
    }));
    vi.doMock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
    vi.doMock("next/server", () => nextResponseMockFactory());
    vi.doMock("@/lib/auth/sso/provider-cache", () => ({
      invalidateProviderCache: mockInvalidateCache,
    }));
    vi.stubEnv("NEOBOARD_EDITION", "enterprise");
    const mod = await import("../route");
    DELETE = mod.DELETE;
  });

  it("returns 402 ENTERPRISE_REQUIRED on community edition", async () => {
    vi.stubEnv("NEOBOARD_EDITION", "");
    vi.resetModules();
    vi.doMock("@/lib/auth/session", () => ({
      requireAdmin: mockRequireAdmin,
    }));
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("@/lib/audit/audit", () => ({
      auditRequest: mockAuditRequest,
      auditLog: vi.fn(),
    }));
    vi.doMock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
    vi.doMock("next/server", () => nextResponseMockFactory());
    vi.doMock("@/lib/auth/sso/provider-cache", () => ({
      invalidateProviderCache: mockInvalidateCache,
    }));
    const mod = await import("../route");
    const res = await mod.DELETE(
      makeRequest(null, "http://localhost/api/sso-providers?id=sso-1"),
    );
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.error.code).toBe("ENTERPRISE_REQUIRED");
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireAdmin.mockRejectedValue(new UnauthorizedError());
    const res = await DELETE(
      makeRequest(null, "http://localhost/api/sso-providers?id=sso-1"),
    );
    expect(res.status).toBe(401);
  });

  it("returns 400 when id is missing", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const res = await DELETE(
      makeRequest(null, "http://localhost/api/sso-providers"),
    );
    expect(res.status).toBe(400);
  });

  it("returns 404 when provider not found", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.delete.mockReturnValue(makeDeleteChain([]));
    const res = await DELETE(
      makeRequest(null, "http://localhost/api/sso-providers?id=nonexistent"),
    );
    expect(res.status).toBe(404);
  });

  it("returns 200 when provider deleted successfully", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const chain = makeDeleteChain([{ id: "sso-1", name: "Company SSO" }]);
    mockDb.delete.mockReturnValue(chain);
    const res = await DELETE(
      makeRequest(null, "http://localhost/api/sso-providers?id=sso-1"),
    );
    expect(res.status).toBe(200);
    expect(mockInvalidateCache).toHaveBeenCalledWith("default");
    // Deleting by id alone would let one tenant remove another's provider.
    expect(chain.calls.where).toHaveLength(1);
    const [expr] = chain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(
      expect.arrayContaining(["id", "tenant_id"]),
    );
    expect(sqlValues(expr)).toEqual(
      expect.arrayContaining(["sso-1", "default"]),
    );
  });

  it("records an sso.provider.delete audit entry (#1234)", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.delete.mockReturnValue(
      makeDeleteChain([{ id: "sso-1", name: "Company SSO" }]),
    );

    await DELETE(
      makeRequest(null, "http://localhost/api/sso-providers?id=sso-1"),
    );

    expect(mockAuditRequest).toHaveBeenCalledTimes(1);
    const [, entry] = mockAuditRequest.mock.calls[0];
    expect(entry).toMatchObject({
      action: "sso.provider.delete",
      resourceType: "sso_provider",
      resourceId: "sso-1",
      tenantId: ADMIN_SESSION.tenantId,
      userId: ADMIN_SESSION.userId,
    });
  });

  it("writes no audit entry when the provider is not found (#1234)", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.delete.mockReturnValue(makeDeleteChain([]));

    const res = await DELETE(
      makeRequest(null, "http://localhost/api/sso-providers?id=nope"),
    );

    expect(res.status).toBe(404);
    expect(mockAuditRequest).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Tests — PATCH /api/sso-providers
// ---------------------------------------------------------------------------

describe("PATCH /api/sso-providers", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let PATCH: (req: Request) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    resetDbMock(mockDb);
    vi.doMock("@/lib/auth/session", () => ({
      requireAdmin: mockRequireAdmin,
    }));
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("@/lib/audit/audit", () => ({
      auditRequest: mockAuditRequest,
      auditLog: vi.fn(),
    }));
    vi.doMock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
    vi.doMock("next/server", () => nextResponseMockFactory());
    vi.doMock("@/lib/auth/sso/provider-cache", () => ({
      invalidateProviderCache: mockInvalidateCache,
    }));
    // Pin enterprise so admin-path tests are deterministic.
    vi.stubEnv("NEOBOARD_EDITION", "enterprise");
    const mod = await import("../route");
    PATCH = mod.PATCH;
  });

  it("returns 402 ENTERPRISE_REQUIRED on community edition", async () => {
    vi.stubEnv("NEOBOARD_EDITION", "");
    vi.resetModules();
    vi.doMock("@/lib/auth/session", () => ({
      requireAdmin: mockRequireAdmin,
    }));
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("@/lib/audit/audit", () => ({
      auditRequest: mockAuditRequest,
      auditLog: vi.fn(),
    }));
    vi.doMock("@/lib/crypto/crypto", () => ({ encrypt: mockEncrypt }));
    vi.doMock("next/server", () => nextResponseMockFactory());
    vi.doMock("@/lib/auth/sso/provider-cache", () => ({
      invalidateProviderCache: mockInvalidateCache,
    }));
    const mod = await import("../route");
    const res = await mod.PATCH(makeRequest({ id: "sso-1", name: "X" }));
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.error.code).toBe("ENTERPRISE_REQUIRED");
  });

  it("returns 403 for non-admin", async () => {
    mockRequireAdmin.mockRejectedValue(new ForbiddenError());
    const res = await PATCH(makeRequest({ id: "sso-1", name: "Updated" }));
    expect(res.status).toBe(403);
  });

  it("returns 400 when id is missing", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const res = await PATCH(makeRequest({ name: "Updated" }));
    expect(res.status).toBe(400);
  });

  it("updates provider and invalidates cache", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    const chain = makeUpdateChain([
      {
        id: "sso-1",
        name: "Updated SSO",
        issuer: "https://idp.example.com",
        enabled: true,
      },
    ]);
    mockDb.update.mockReturnValue(chain);
    const res = await PATCH(
      makeRequest({ id: "sso-1", name: "Updated SSO", enforceSso: true }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.name).toBe("Updated SSO");
    expect(mockInvalidateCache).toHaveBeenCalledWith("default");
    // The update is scoped to the session tenant as well as the id (#1607).
    expect(chain.calls.where).toHaveLength(1);
    const [expr] = chain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(
      expect.arrayContaining(["id", "tenant_id"]),
    );
    expect(sqlValues(expr)).toEqual(
      expect.arrayContaining(["sso-1", "default"]),
    );
  });

  it("encrypts clientSecret when provided", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.update.mockReturnValue(
      makeUpdateChain([{ id: "sso-1", name: "SSO" }]),
    );
    await PATCH(makeRequest({ id: "sso-1", clientSecret: "new-secret-789" }));
    expect(mockEncrypt).toHaveBeenCalledWith("new-secret-789");
  });

  it("returns 404 when provider not found", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.update.mockReturnValue(makeUpdateChain([]));
    const res = await PATCH(makeRequest({ id: "nonexistent", name: "Nope" }));
    expect(res.status).toBe(404);
  });

  it("records an sso.provider.update audit entry with no secret (#1234)", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.update.mockReturnValue(
      makeUpdateChain([{ id: "sso-1", name: "Updated SSO" }]),
    );

    await PATCH(
      makeRequest({
        id: "sso-1",
        name: "Updated SSO",
        clientSecret: "new-secret-789",
      }),
    );

    expect(mockAuditRequest).toHaveBeenCalledTimes(1);
    const [, entry] = mockAuditRequest.mock.calls[0];
    expect(entry).toMatchObject({
      action: "sso.provider.update",
      resourceType: "sso_provider",
      resourceId: "sso-1",
      tenantId: ADMIN_SESSION.tenantId,
      userId: ADMIN_SESSION.userId,
    });
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("new-secret-789");
    expect(serialized).not.toContain("encrypted:");
  });

  it("writes no audit entry when the provider is not found (#1234)", async () => {
    mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
    mockDb.update.mockReturnValue(makeUpdateChain([]));

    const res = await PATCH(makeRequest({ id: "nonexistent", name: "Nope" }));

    expect(res.status).toBe(404);
    expect(mockAuditRequest).not.toHaveBeenCalled();
  });
});
