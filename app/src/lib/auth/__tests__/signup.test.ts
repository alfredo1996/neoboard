import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  makeSelectChain as makeTrackedSelectChain,
  sqlValues,
} from "@/__tests__/helpers/drizzle-mocks";
import { DrizzleQueryError } from "drizzle-orm/errors";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

function makeSelectChain(rows: unknown[]) {
  const c = {
    from: () => c,
    where: () => c,
    limit: () => Promise.resolve(rows),
  };
  return c;
}

const mockDb = {
  select: vi.fn(),
  insert: vi.fn(),
  transaction: vi.fn(),
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeForm(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

/** Mocks db.transaction to execute the callback with a fake tx. */
function setupTx(selectResults: unknown[][]) {
  let callCount = 0;
  const txInsert = vi
    .fn()
    .mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
  const selectChains: ReturnType<typeof makeTrackedSelectChain>[] = [];
  const txSelect = vi.fn(() => {
    const c = makeTrackedSelectChain(selectResults[callCount++] ?? []);
    selectChains.push(c);
    return c;
  });
  const tx = { select: txSelect, insert: txInsert };
  mockDb.transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(tx),
  );
  return { txInsert, txSelect, selectChains };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("areUsersEmpty", () => {
  let areUsersEmpty: () => Promise<boolean>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("bcryptjs", () => ({
      default: { hash: vi.fn().mockResolvedValue("hashed") },
    }));
    const mod = await import("../signup");
    areUsersEmpty = mod.areUsersEmpty;
  });

  it("returns true when no users exist", async () => {
    mockDb.select.mockReturnValue(makeSelectChain([]));
    expect(await areUsersEmpty()).toBe(true);
  });

  it("returns false when users exist", async () => {
    mockDb.select.mockReturnValue(makeSelectChain([{ id: "user-1" }]));
    expect(await areUsersEmpty()).toBe(false);
  });
});

describe("signup", () => {
  let signup: (
    formData: FormData,
  ) => Promise<{ success: boolean; error?: string }>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("bcryptjs", () => ({
      default: { hash: vi.fn().mockResolvedValue("hashed") },
    }));
    vi.doMock("next/headers", () => ({
      headers: vi
        .fn()
        .mockResolvedValue(new Map([["x-forwarded-for", "127.0.0.1"]])),
    }));
    vi.doMock("@/lib/crypto/rate-limiter", () => ({
      signupRateLimiter: {
        check: vi.fn().mockReturnValue({ allowed: true, remaining: 2 }),
      },
    }));
    const mod = await import("../signup");
    signup = mod.signup;
  });

  // Always clean up env vars so a throwing assertion
  // can't leak them to subsequent tests.
  afterEach(() => {
    delete process.env.ADMIN_BOOTSTRAP_TOKEN;
    delete process.env.REGISTRATION_ENABLED;
    vi.unstubAllEnvs();
  });

  it.each([
    [undefined, "default"],
    ["", "default"],
    ["   ", "default"],
    ["acme", "acme"],
  ])(
    "TENANT_ID=%j creates the user in tenant %j (#1728)",
    async (value, tenant) => {
      process.env.REGISTRATION_ENABLED = "true";
      vi.stubEnv("TENANT_ID", value);
      mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
      const { txInsert } = setupTx([[]]); // tx: email not taken
      const res = await signup(
        makeForm({ name: "Bob", email: "bob@b.com", password: "bobpass12" }),
      );
      expect(res.success).toBe(true);
      expect(txInsert.mock.results[0].value.values).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: tenant }),
      );
    },
  );

  it("returns error when name is missing", async () => {
    const res = await signup(
      makeForm({ name: "", email: "a@b.com", password: "password1" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toMatch(/name/i);
  });

  it("returns error for invalid email", async () => {
    const res = await signup(
      makeForm({ name: "Alice", email: "not-an-email", password: "password1" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toMatch(/email/i);
  });

  it("returns error for password shorter than 8 characters", async () => {
    const res = await signup(
      makeForm({ name: "Alice", email: "a@b.com", password: "12345" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toMatch(/password/i);
  });

  it("requires bootstrap token when DB is empty", async () => {
    mockDb.select.mockReturnValueOnce(makeSelectChain([])); // areUsersEmpty → true
    const res = await signup(
      makeForm({ name: "Admin", email: "admin@b.com", password: "adminpass1" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toMatch(/bootstrap token/i);
  });

  it("rejects wrong bootstrap token", async () => {
    process.env.ADMIN_BOOTSTRAP_TOKEN = "correct-secret";
    mockDb.select.mockReturnValueOnce(makeSelectChain([]));
    const form = makeForm({
      name: "Admin",
      email: "admin@b.com",
      password: "adminpass1",
    });
    form.append("bootstrapToken", "wrong-token");
    const res = await signup(form);
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toMatch(/bootstrap token/i);
  });

  it("creates first admin when bootstrap token matches", async () => {
    process.env.ADMIN_BOOTSTRAP_TOKEN = "correct-secret";
    mockDb.select.mockReturnValueOnce(makeSelectChain([])); // areUsersEmpty → true
    setupTx([[], []]); // tx: email not taken, admin re-check → still empty
    const form = makeForm({
      name: "Admin",
      email: "admin@b.com",
      password: "adminpass1",
    });
    form.append("bootstrapToken", "correct-secret");
    const res = await signup(form);
    expect(res.success).toBe(true);
  });

  it("creates creator when DB is non-empty", async () => {
    process.env.REGISTRATION_ENABLED = "true";
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    setupTx([[]]); // tx: email not taken (no admin re-check for creator)
    const res = await signup(
      makeForm({ name: "Bob", email: "bob@b.com", password: "bobpass12" }),
    );
    expect(res.success).toBe(true);
  });

  it.each([
    [
      "user count",
      (err: Error) =>
        mockDb.select.mockImplementationOnce(() => {
          throw err;
        }),
    ],
    [
      "insert",
      (err: Error) => {
        mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }]));
        mockDb.transaction.mockRejectedValueOnce(err);
      },
    ],
  ])(
    "answers a failed %s itself and logs the error object (#2862)",
    async (_name, fail) => {
      process.env.REGISTRATION_ENABLED = "true";
      const { authLogger } = await import("@/lib/logger");
      const logged = vi.spyOn(authLogger, "error").mockImplementation(() => {});
      const err = new DrizzleQueryError(
        "select $1",
        ["zq9-planted"],
        new Error("zq cause"),
      );
      fail(err);
      const res = await signup(
        makeForm({ name: "Bob", email: "bob@b.com", password: "bobpass12" }),
      );
      expect(res).toEqual({
        success: false,
        error: "Sign-up failed. Please try again.",
      });
      // The object itself: the logger reads the parameters off its shape.
      expect(logged).toHaveBeenCalledOnce();
      expect((logged.mock.calls[0][0] as { err: unknown }).err).toBe(err);
      logged.mockRestore();
    },
  );

  it("returns error when email is already taken", async () => {
    process.env.REGISTRATION_ENABLED = "true";
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    setupTx([[{ id: "u2" }]]); // tx: email already taken
    const res = await signup(
      makeForm({ name: "Bob", email: "existing@b.com", password: "bobpass12" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toMatch(/already exists/i);
  });

  it("checks for and stores the email lowercased and trimmed (#2001)", async () => {
    process.env.REGISTRATION_ENABLED = "true";
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    const { txInsert, selectChains } = setupTx([[]]); // tx: email not taken
    const res = await signup(
      makeForm({ name: "Bob", email: " Bob@B.com ", password: "bobpass12" }),
    );
    expect(res.success).toBe(true);
    expect(sqlValues(selectChains[0].calls.where[0][0])).toContain("bob@b.com");
    expect(txInsert.mock.results[0].value.values).toHaveBeenCalledWith(
      expect.objectContaining({ email: "bob@b.com" }),
    );
  });

  it("refuses an email that differs from an existing one only by case (#2001)", async () => {
    process.env.REGISTRATION_ENABLED = "true";
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    const { selectChains } = setupTx([[{ id: "u2" }]]); // tx: email already taken
    const res = await signup(
      makeForm({ name: "Bob", email: "BOB@b.com", password: "bobpass12" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toMatch(/already exists/i);
    expect(sqlValues(selectChains[0].calls.where[0][0])).toContain("bob@b.com");
  });

  // -------------------------------------------------------------------------
  // REGISTRATION_ENABLED gate (issue #681)
  // -------------------------------------------------------------------------

  it("rejects signup when REGISTRATION_ENABLED=false and users exist", async () => {
    process.env.REGISTRATION_ENABLED = "false";
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    const res = await signup(
      makeForm({ name: "Bob", email: "bob@b.com", password: "bobpass12" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toBe(
      "Registration is currently disabled.",
    );
  });

  it("rejects signup when REGISTRATION_ENABLED=False (case-insensitive)", async () => {
    process.env.REGISTRATION_ENABLED = "False";
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    const res = await signup(
      makeForm({ name: "Bob", email: "bob@b.com", password: "bobpass12" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toBe(
      "Registration is currently disabled.",
    );
  });

  it("allows bootstrap (first admin) even when REGISTRATION_ENABLED=false", async () => {
    process.env.REGISTRATION_ENABLED = "false";
    process.env.ADMIN_BOOTSTRAP_TOKEN = "correct-secret";
    mockDb.select.mockReturnValueOnce(makeSelectChain([])); // areUsersEmpty → true (bootstrap)
    setupTx([[], []]); // tx: email not taken, admin re-check → still empty
    const form = makeForm({
      name: "Admin",
      email: "admin@b.com",
      password: "adminpass1",
    });
    form.append("bootstrapToken", "correct-secret");
    const res = await signup(form);
    expect(res.success).toBe(true);
  });

  it("rejects signup when REGISTRATION_ENABLED is not set (closed by default in v1.0)", async () => {
    delete process.env.REGISTRATION_ENABLED;
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    const res = await signup(
      makeForm({ name: "Bob", email: "bob@b.com", password: "bobpass12" }),
    );
    expect(res.success).toBe(false);
    expect((res as { error: string }).error).toBe(
      "Registration is currently disabled.",
    );
  });

  it("allows signup when REGISTRATION_ENABLED=true", async () => {
    process.env.REGISTRATION_ENABLED = "true";
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    setupTx([[]]); // tx: email not taken
    const res = await signup(
      makeForm({ name: "Bob", email: "bob@b.com", password: "bobpass12" }),
    );
    expect(res.success).toBe(true);
  });

  it("allows signup when REGISTRATION_ENABLED=True (case-insensitive)", async () => {
    process.env.REGISTRATION_ENABLED = "True";
    mockDb.select.mockReturnValueOnce(makeSelectChain([{ id: "u1" }])); // areUsersEmpty → false
    setupTx([[]]); // tx: email not taken
    const res = await signup(
      makeForm({ name: "Bob", email: "bob@b.com", password: "bobpass12" }),
    );
    expect(res.success).toBe(true);
  });
});

describe("signup under Enforce SSO (#2690)", () => {
  it("refuses every sign-up, the first admin included", async () => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doMock("@/lib/db", () => ({ db: mockDb }));
    vi.doMock("next/headers", () => ({
      headers: async () => new Headers({ "x-forwarded-for": "sso-test" }),
    }));
    vi.doMock("@/lib/auth/sso/policy", () => ({
      isSsoEnforced: async () => true,
    }));
    const { signup } = await import("../signup");

    const result = await signup(
      makeForm({
        name: "Eve",
        email: "eve@example.com",
        password: "password123",
      }),
    );

    expect(result).toEqual({
      success: false,
      error: expect.stringMatching(/single sign-on/i),
    });
    expect(mockDb.select).not.toHaveBeenCalled();
    expect(mockDb.transaction).not.toHaveBeenCalled();
    vi.doUnmock("@/lib/auth/sso/policy");
  });
});
