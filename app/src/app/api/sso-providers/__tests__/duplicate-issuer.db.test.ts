/**
 * A duplicate issuer against a real PostgreSQL (#2863): the route has to
 * recognise the error drizzle and the driver actually throw, which no
 * hand-built error can prove. Requires Docker.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import path from "node:path";
import { migrateWithLock } from "@/lib/db/migrate.mjs";
import { makeRequest } from "@/__tests__/helpers/request-helpers";

vi.mock("@/lib/auth/session", () => ({
  requireAdmin: async () => ({ userId: "admin-1", tenantId: "default" }),
}));
vi.mock(import("@/lib/features/require-feature"), async (importOriginal) => ({
  ...(await importOriginal()),
  requireFeature: vi.fn(),
}));
vi.mock("@/lib/audit/audit", () => ({ auditRequest: vi.fn() }));

const provider = {
  name: "Company SSO",
  issuer: "https://idp.example.com",
  clientId: "client-123",
  clientSecret: "secret-456",
};

describe("POST /api/sso-providers on a real database", () => {
  let container: StartedPostgreSqlContainer;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    const url = container.getConnectionUri();
    await migrateWithLock(
      url,
      path.resolve(__dirname, "../../../../../drizzle/migrations"),
    );
    // lib/db and lib/crypto read these when the route is first imported.
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("ENCRYPTION_KEY", "0".repeat(64));
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await container?.stop();
  });

  it("answers 409 to a second provider with the same issuer", async () => {
    const { POST } = await import("../route");

    expect((await POST(makeRequest(provider))).status).toBe(201);

    const res = await POST(makeRequest(provider));
    expect(await res.json()).toMatchObject({
      error: {
        code: "CONFLICT",
        message: "An SSO provider with this issuer already exists",
      },
    });
    expect(res.status).toBe(409);
  });
});
