import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterAll,
} from "vitest";
import {
  CallbackRouteError,
  CredentialsSignin,
  JWTSessionError,
} from "@auth/core/errors";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { redactSecrets } from "@/lib/log-redact";

// ---------------------------------------------------------------------------
// vi.hoisted runs BEFORE vi.mock factories, so these are available there.
// TENANT_ID must be set here so it's available when NextAuth lazy init runs.
// ---------------------------------------------------------------------------
const {
  callbacks,
  events,
  authorize,
  mockDbSelect,
  mockUpdateThen,
  mockInsertValues,
  mockDeleteWhere,
  loggedEvents,
  captured,
  originalTenantId,
  sso,
  mockUpdateSet,
} = vi.hoisted(() => {
  const orig = process.env.TENANT_ID;
  process.env.TENANT_ID = "test-tenant";
  const callbacks = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    jwt: null as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    session: null as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    signIn: null as any,
  };
  const events = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    signOut: null as any,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const authorize = { fn: null as any };
  const mockDbSelect = vi.fn();
  const mockInsertValues = vi.fn();
  const mockDeleteWhere = vi.fn();
  // Default: invoke success callback so the fire-and-forget lastLoginAt
  // update succeeds. Tests that want to exercise the rejection branch
  // override this with mockReturnValueOnce.
  const mockUpdateThen = vi.fn(
    (successCb: (value: unknown) => void, _errorCb?: (err: unknown) => void) =>
      successCb(undefined),
  );
  const loggedEvents: Array<{
    level: string;
    obj: Record<string, unknown>;
    msg: string;
  }> = [];
  return {
    callbacks,
    events,
    authorize,
    mockDbSelect,
    mockUpdateThen,
    mockInsertValues,
    mockDeleteWhere,
    loggedEvents,
    captured: {
      adapter: null as unknown,
      pages: null as unknown,
      logger: null as null | { error: (e: Error) => void },
    },
    mockUpdateSet: vi.fn(),
    sso: {
      claimMappings: null as null | { claimKey: string },
      role: "creator",
      autoProvision: true,
      linkedUser: vi.fn(),
      enforced: vi.fn(),
      breakGlass: vi.fn(),
    },
    originalTenantId: orig,
  };
});

const logEnv = vi.hoisted(() => ({ anonymize: false }));

vi.mock("@/lib/logger", () => {
  const make = (level: string) => (obj: Record<string, unknown>, msg: string) =>
    loggedEvents.push({ level, obj, msg });
  const child = {
    info: make("info"),
    warn: make("warn"),
    error: make("error"),
    debug: make("debug"),
  };
  return {
    get LOG_ANONYMIZE() {
      return logEnv.anonymize;
    },
    logger: child,
    authLogger: child,
    queryLogger: child,
    apiLogger: child,
  };
});

vi.mock("next-auth", () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  default: (configOrFn: any) => {
    // Support both static config and lazy init (async function)
    const resolve = async () => {
      const config =
        typeof configOrFn === "function" ? await configOrFn() : configOrFn;
      callbacks.jwt = config.callbacks.jwt;
      callbacks.session = config.callbacks.session;
      callbacks.signIn = config.callbacks.signIn;
      captured.adapter = config.adapter;
      captured.pages = config.pages;
      captured.logger = config.logger ?? null;
      events.signOut = config.events?.signOut ?? null;
      authorize.fn = config.providers[0].authorize;
    };
    resolve();
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
}));

vi.mock("next-auth/providers/credentials", () => ({
  default: (opts: unknown) => opts,
}));

vi.mock("@/lib/auth/tenant-adapter", () => ({
  tenantScopedAdapter: (tenantId: string) => ({
    scopedTo: tenantId,
    getUserByAccount: (key: unknown) => sso.linkedUser(key),
  }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    update: () => ({
      set: (v: unknown) => ({
        ...(mockUpdateSet(v) as object),
        where: () => ({
          then: (
            successCb: (value: unknown) => void,
            errorCb?: (err: unknown) => void,
          ) => mockUpdateThen(successCb, errorCb),
        }),
      }),
    }),
    insert: () => ({
      values: (v: unknown) => ({
        onConflictDoNothing: () => mockInsertValues(v),
      }),
    }),
    delete: () => ({ where: (w: unknown) => mockDeleteWhere(w) }),
  },
}));

vi.mock("@/lib/db/schema", () => ({
  users: {
    id: "id",
    email: "email",
    role: "role",
    name: "name",
    canWrite: "canWrite",
    disabledAt: "disabledAt",
    forcePasswordChange: "forcePasswordChange",
    passwordHash: "passwordHash",
    passwordChangedAt: "passwordChangedAt",
    image: "image",
    lastLoginAt: "lastLoginAt",
    tenantId: "tenantId",
  },
  revokedSessions: {
    tenantId: "rs.tenantId",
    sid: "rs.sid",
    expiresAt: "rs.expiresAt",
  },
  accounts: {},
  sessions: {},
  verificationTokens: {},
}));

vi.mock("@/lib/crypto/rate-limiter", () => ({
  loginRateLimiter: { check: vi.fn(() => ({ allowed: true })) },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((a: unknown, b: unknown) => ({ field: a, value: b })),
  and: vi.fn((...args: unknown[]) => args),
  lt: vi.fn((a: unknown, b: unknown) => ({ lt: a, value: b })),
}));

vi.mock("bcryptjs", () => ({
  default: { compare: vi.fn() },
}));

vi.mock("@/lib/auth/sso/provider-cache", () => ({
  getCachedSsoProviders: vi.fn(async () => [
    {
      id: "sso-p1",
      metadata: {
        get claimMappings() {
          return sso.claimMappings;
        },
        get autoProvision() {
          return sso.autoProvision;
        },
        defaultRole: "creator",
      },
    },
  ]),
}));

vi.mock("@/lib/auth/sso/claim-mapping", () => ({
  resolveRoleFromClaims: vi.fn(() => sso.role),
}));

vi.mock("@/lib/auth/sso/policy", () => ({
  isSsoEnforced: (tenantId: string) => sso.enforced(tenantId),
  isBreakGlassEmail: (email: string) => sso.breakGlass(email),
}));

import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
// Import triggers NextAuth() which captures callbacks via the async resolve()
import "../config";

// The lazy init runs asynchronously — give it time to resolve before tests
beforeAll(async () => {
  await new Promise((r) => setTimeout(r, 50));
});

afterAll(() => {
  if (originalTenantId !== undefined) {
    process.env.TENANT_ID = originalTenantId;
  } else {
    delete process.env.TENANT_ID;
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(sso, {
    claimMappings: null,
    role: "creator",
    autoProvision: true,
  });
  sso.linkedUser.mockResolvedValue(null);
  sso.enforced.mockResolvedValue(false);
  sso.breakGlass.mockReturnValue(false);
});

// ---------------------------------------------------------------------------
// Helper: mock DB select chain returning given rows
// ---------------------------------------------------------------------------
function mockDbRows(rows: Record<string, unknown>[]) {
  const query = {
    leftJoin: vi.fn((): unknown => query),
    where: vi.fn().mockReturnValue({
      limit: vi.fn().mockReturnValue({
        then: vi
          .fn()
          .mockImplementation((cb: (rows: Record<string, unknown>[]) => void) =>
            cb(rows),
          ),
      }),
    }),
  };
  mockDbSelect.mockReturnValue({ from: vi.fn().mockReturnValue(query) });
  return query;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("JWT callback", () => {
  it("copies name from user on initial login", async () => {
    const token: Record<string, unknown> = {};
    const user = {
      id: "u1",
      name: "Alice",
      role: "admin",
      canWrite: true,
      forcePasswordChange: false,
    };

    mockDbRows([
      {
        role: "admin",
        canWrite: true,
        disabledAt: null,
        forcePasswordChange: false,
        name: "Alice",
      },
    ]);

    const result = (await callbacks.jwt({ token, user })) as Record<
      string,
      unknown
    >;
    expect(result.name).toBe("Alice");
  });

  it("re-fetches name from DB on token refresh", async () => {
    const token: Record<string, unknown> = {
      id: "u1",
      name: "Old Name",
      role: "admin",
    };

    mockDbRows([
      {
        role: "admin",
        canWrite: true,
        disabledAt: null,
        forcePasswordChange: false,
        name: "Updated Name",
      },
    ]);

    const result = (await callbacks.jwt({ token })) as Record<string, unknown>;
    expect(result.name).toBe("Updated Name");
  });

  // The lookup is the revocation check: disabled, deleted, password changed.
  describe("when the users lookup fails (#2004)", () => {
    function mockDbDown() {
      const query = {
        leftJoin: () => query,
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockRejectedValue(new Error("connection refused")),
        }),
      };
      mockDbSelect.mockReturnValue({ from: vi.fn().mockReturnValue(query) });
    }

    it("refuses a sign-in, which it could not check", async () => {
      mockDbDown();
      const user = { id: "u1", name: "Alice", role: "admin", canWrite: true };

      expect(await callbacks.jwt({ token: {}, user })).toBeNull();
    });

    it("keeps an existing session's token as it was", async () => {
      mockDbDown();
      const token = {
        id: "u1",
        name: "Alice",
        role: "reader",
        canWrite: false,
        sid: "s1",
        authTime: 1,
      };

      expect(await callbacks.jwt({ token: { ...token } })).toEqual(token);
    });
  });

  // A session read in flight at sign-out re-sets the cookie (#2138).
  it.each([
    { revokedSid: "s1", signedIn: false },
    { revokedSid: null, signedIn: true },
  ])(
    "looks up this session's own sid: revoked $revokedSid → signed in $signedIn",
    async ({ revokedSid, signedIn }) => {
      const query = mockDbRows([
        { role: "admin", disabledAt: null, revokedSid },
      ]);

      const result = await callbacks.jwt({
        token: { id: "u1", tenantId: "t1", sid: "s1" },
      });

      expect(result !== null).toBe(signedIn);
      // In the join's ON clause: moved to WHERE it would drop every
      // unrevoked session's user row and sign them all out.
      expect(query.leftJoin).toHaveBeenCalledWith(
        { tenantId: "rs.tenantId", sid: "rs.sid", expiresAt: "rs.expiresAt" },
        [
          { field: "rs.tenantId", value: "t1" },
          { field: "rs.sid", value: "s1" },
        ],
      );
    },
  );

  // Auth.js re-stamps iat on every re-sign, so only authTime dates the sign-in (#2160).
  const changedAt = 1_700_000_000_000;
  it.each([
    { authTime: changedAt - 31_000, iat: changedAt / 1000 + 60, kept: false },
    { authTime: changedAt - 29_000, iat: changedAt / 1000 + 60, kept: true },
    { authTime: undefined, iat: (changedAt - 31_000) / 1000, kept: false },
  ])(
    "a password change keeps a session with authTime $authTime, iat $iat: $kept",
    async ({ authTime, iat, kept }) => {
      mockDbRows([
        { disabledAt: null, passwordChangedAt: new Date(changedAt) },
      ]);

      const result = await callbacks.jwt({
        token: { id: "u1", sid: "s1", authTime, iat },
      });

      expect(result !== null).toBe(kept);
    },
  );
});

describe("session callback", () => {
  it("copies name from token to session.user", async () => {
    const session = {
      user: { id: "", name: "", role: "", canWrite: true },
    } as Record<string, unknown>;
    const token = {
      id: "u1",
      name: "Alice",
      role: "admin",
      canWrite: true,
      forcePasswordChange: false,
      tenantId: "default",
    };

    const result = (await callbacks.session({ session, token })) as {
      user: Record<string, unknown>;
    };
    expect(result.user.name).toBe("Alice");
  });
});

describe("email case (#2001)", () => {
  it("authorize looks the user up by the email lowercased and trimmed", async () => {
    mockDbRows([]);
    await authorize.fn(
      { email: " Alice@Example.com ", password: "abcdef" },
      { headers: { get: () => null } },
    );
    expect(eq).toHaveBeenCalledWith("email", "alice@example.com");
  });

  it("the SSO signIn callback looks up and hands on the IdP email lowercased", async () => {
    mockDbRows([]);
    const user = { email: " Alice@Example.com " };
    const ok = await callbacks.signIn({
      user,
      account: { provider: "sso-p1" },
      profile: {},
    });
    expect(ok).toBe(true);
    expect(eq).toHaveBeenCalledWith("email", "alice@example.com");
    // The same object reaches the adapter's getUserByEmail and createUser.
    expect(user.email).toBe("alice@example.com");
  });
});

// The bare Drizzle adapter finds and creates users with no tenant (#2018).
describe("pages", () => {
  it("lands a refused or failed SSO sign-in on /login with its reason", () => {
    expect(captured.pages).toEqual({ signIn: "/login", error: "/login" });
  });
});

// An SSO user may have no password to change, so the gate on the database flag
// is for password sessions only (#2690).
describe("forced password change and SSO (#2690)", () => {
  it.each([
    ["sso-env-oidc", false],
    ["credentials", true],
  ])(
    "a sign-in by %s is gated: %s, and stays so on refresh",
    async (provider, gated) => {
      mockDbRows([{ disabledAt: null, forcePasswordChange: true }]);

      const token = await callbacks.jwt({
        token: {},
        user: { id: "u1", forcePasswordChange: true },
        account: { provider },
      });
      expect(token.forcePasswordChange).toBe(gated);

      const next = await callbacks.jwt({ token });
      expect(next.forcePasswordChange).toBe(gated);
    },
  );
});

describe("adapter", () => {
  it("is the one scoped to this deployment's tenant", () => {
    expect(captured.adapter).toMatchObject({ scopedTo: "test-tenant" });
  });
});

describe("SSO role at sign-in (#2690)", () => {
  const signInAs = (user: Record<string, unknown>) =>
    callbacks.signIn({
      user,
      account: { provider: "sso-p1", providerAccountId: "sub-1" },
      profile: {},
    });

  it.each([
    ["reader", false],
    ["creator", true],
    ["admin", true],
  ])(
    "a first sign-in mapped to %s hands that role to createUser",
    async (role, canWrite) => {
      sso.claimMappings = { claimKey: "groups" };
      sso.role = role;
      mockDbRows([]);
      const user: Record<string, unknown> = { email: "new@example.com" };

      expect(await signInAs(user)).toBe(true);
      expect(user).toMatchObject({ role, canWrite });
    },
  );

  it.each([
    [{ claimKey: "groups" }, { role: "reader", canWrite: false }],
    [null, {}],
  ])(
    "claim mapping %j sets an existing user's role to %j",
    async (mapping, set) => {
      sso.claimMappings = mapping;
      sso.role = "reader";
      mockDbRows([{ id: "u1", disabledAt: null }]);

      await signInAs({ email: "old@example.com" });

      expect(mockUpdateSet).toHaveBeenCalledWith({
        ...set,
        lastLoginAt: expect.any(Date),
      });
    },
  );

  it("finds a linked user by account when the IdP email changed", async () => {
    sso.claimMappings = { claimKey: "groups" };
    sso.autoProvision = false;
    sso.linkedUser.mockResolvedValue({ id: "u1", disabledAt: null });
    mockDbRows([]);

    expect(await signInAs({ email: "renamed@example.com" })).toBe(true);
    expect(sso.linkedUser).toHaveBeenCalledWith({
      provider: "sso-p1",
      providerAccountId: "sub-1",
    });
    expect(eq).toHaveBeenCalledWith("id", "u1");
  });

  it("refuses an unknown user when auto-provisioning is off", async () => {
    sso.autoProvision = false;
    mockDbRows([]);

    expect(await signInAs({ email: "new@example.com" })).toBe(false);
  });
});

describe("password sign-in under Enforce SSO (#2690)", () => {
  const attempt = () =>
    authorize.fn(
      { email: "bob@example.com", password: "abcdef" },
      { headers: { get: () => null } },
    );
  const bob = { id: "u2", email: "bob@example.com", passwordHash: "h" };

  it.each([
    [true, false, null],
    [true, true, "u2"],
    [false, false, "u2"],
  ])(
    "enforced=%j break-glass=%j signs in %j",
    async (enforced, breakGlass, id) => {
      sso.enforced.mockResolvedValue(enforced);
      sso.breakGlass.mockReturnValue(breakGlass);
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      mockDbRows([bob]);

      expect((await attempt())?.id ?? null).toBe(id);
    },
  );
});

// signIn runs before the jwt callback refuses a disabled user, so anything it
// writes is committed first: a role an admin set by hand would be overwritten
// from the IdP's claims, with no audit event (#2005).
describe("SSO sign-in by a disabled user (#2005)", () => {
  const signInAs = () =>
    callbacks.signIn({
      user: { email: "alice@example.com" },
      account: { provider: "sso-p1" },
      profile: {},
    });

  it("is refused before the role sync writes anything", async () => {
    mockDbRows([{ id: "u1", disabledAt: new Date() }]);

    expect(await signInAs()).toBe(false);
    expect(mockUpdateThen).not.toHaveBeenCalled();
  });

  it("still syncs an enabled user's role from the claims", async () => {
    mockDbRows([{ id: "u1", disabledAt: null }]);

    expect(await signInAs()).toBe(true);
    expect(mockUpdateThen).toHaveBeenCalledTimes(1);
  });
});

describe("Auth event logging", () => {
  beforeEach(() => {
    loggedEvents.length = 0;
  });

  describe("sign_in success", () => {
    it("logs sign_in with userId, tenantId, and requestId when authorize succeeds", async () => {
      mockDbRows([
        {
          id: "user-1",
          passwordHash: "hash",
          disabledAt: null,
          name: "Alice",
          email: "a@b.co",
          role: "admin",
          canWrite: true,
          forcePasswordChange: false,
          tenantId: "tenant-1",
          image: null,
        },
      ]);
      const bcrypt = (await import("bcryptjs")).default;
      (bcrypt.compare as ReturnType<typeof vi.fn>).mockResolvedValue(true);

      const req = {
        headers: {
          get: (name: string) => (name === "x-request-id" ? "req-123" : null),
        },
      };
      await authorize.fn({ email: "a@b.co", password: "abcdef" }, req);

      const signIn = loggedEvents.find((e) => e.msg === "sign_in");
      expect(signIn).toBeDefined();
      expect(signIn?.level).toBe("info");
      expect(signIn?.obj.userId).toBe("user-1");
      expect(signIn?.obj.tenantId).toBe("tenant-1");
      expect(signIn?.obj.requestId).toBe("req-123");
    });
  });

  describe("sign_in_failed", () => {
    it("logs invalid_input when the credentials schema rejects the payload", async () => {
      const result = await authorize.fn(
        { email: "not-an-email", password: "" },
        { headers: { get: () => null } },
      );

      expect(result).toBeNull();
      const entry = loggedEvents[0];
      expect(entry.msg).toBe("sign_in_failed");
      expect(entry.level).toBe("warn");
      expect(entry.obj.reason).toBe("invalid_input");
      expect(entry.obj.email).toBe("not-an-email");
    });

    it("logs last_login_update_failed when the lastLoginAt update rejects", async () => {
      mockDbRows([
        {
          id: "user-9",
          passwordHash: "hash",
          disabledAt: null,
          name: "Bob",
          email: "a@b.co",
          role: "creator",
          canWrite: true,
          forcePasswordChange: false,
          tenantId: "tenant-9",
          image: null,
        },
      ]);
      const bcrypt = (await import("bcryptjs")).default;
      (bcrypt.compare as ReturnType<typeof vi.fn>).mockResolvedValue(true);
      // First call (lastLoginAt update) rejects; subsequent calls default.
      mockUpdateThen.mockImplementationOnce((_success, errorCb) => {
        errorCb?.(new Error("db down"));
      });

      await authorize.fn(
        { email: "a@b.co", password: "abcdef" },
        { headers: { get: () => null } },
      );

      const entry = loggedEvents.find(
        (e) => e.msg === "last_login_update_failed",
      );
      expect(entry).toBeDefined();
      expect(entry?.level).toBe("warn");
      expect(entry?.obj.userId).toBe("user-9");
    });

    it("logs rate_limited when the IP is throttled", async () => {
      const { loginRateLimiter } = await import("@/lib/crypto/rate-limiter");
      (loginRateLimiter.check as ReturnType<typeof vi.fn>).mockReturnValueOnce({
        allowed: false,
      });

      const result = await authorize.fn(
        { email: "a@b.co", password: "abcdef" },
        { headers: { get: () => null } },
      );

      expect(result).toBeNull();
      const entry = loggedEvents[0];
      expect(entry.msg).toBe("sign_in_failed");
      expect(entry.level).toBe("warn");
      expect(entry.obj.reason).toBe("rate_limited");
      expect(entry.obj.email).toBe("a@b.co");
    });

    it("logs user_not_found when the email does not exist", async () => {
      mockDbRows([]);

      const result = await authorize.fn(
        { email: "a@b.co", password: "abcdef" },
        { headers: { get: () => null } },
      );

      expect(result).toBeNull();
      expect(loggedEvents[0].obj.reason).toBe("user_not_found");
    });

    it("logs user_disabled when the account is disabled", async () => {
      mockDbRows([
        {
          id: "u1",
          passwordHash: "h",
          disabledAt: new Date("2026-01-01"),
          email: "a@b.co",
          role: "reader",
          canWrite: false,
          tenantId: "t1",
        },
      ]);

      const result = await authorize.fn(
        { email: "a@b.co", password: "abcdef" },
        { headers: { get: () => null } },
      );

      expect(result).toBeNull();
      expect(loggedEvents[0].obj.reason).toBe("user_disabled");
    });

    it("logs bad_password when bcrypt compare fails", async () => {
      mockDbRows([
        {
          id: "u1",
          passwordHash: "h",
          disabledAt: null,
          email: "a@b.co",
          role: "reader",
          canWrite: true,
          tenantId: "t1",
        },
      ]);
      const bcrypt = (await import("bcryptjs")).default;
      (bcrypt.compare as ReturnType<typeof vi.fn>).mockResolvedValue(false);

      const result = await authorize.fn(
        { email: "a@b.co", password: "abcdef" },
        { headers: { get: () => null } },
      );

      expect(result).toBeNull();
      expect(loggedEvents[0].obj.reason).toBe("bad_password");
    });

    it("never includes the password in failure logs", async () => {
      mockDbRows([]);
      await authorize.fn(
        { email: "a@b.co", password: "super-secret" },
        { headers: { get: () => null } },
      );
      const entry = loggedEvents[0];
      const serialised = JSON.stringify(entry);
      expect(serialised).not.toContain("super-secret");
    });
  });

  describe("sign_out event", () => {
    it("logs sign_out with userId when the token carries an id", async () => {
      await events.signOut({ token: { id: "user-42" } });
      const entry = loggedEvents[0];
      expect(entry.msg).toBe("sign_out");
      expect(entry.level).toBe("info");
      expect(entry.obj.userId).toBe("user-42");
    });

    it("logs sign_out with undefined userId when token is absent", async () => {
      await events.signOut({ session: { user: {} } });
      expect(loggedEvents[0].obj.userId).toBeUndefined();
      expect(mockInsertValues).not.toHaveBeenCalled();
    });

    it("revokes the session until every token carrying its sid has expired, and drops the tenant's expired rows (#2138)", async () => {
      vi.useFakeTimers({ now: 1_000_000 });
      try {
        await events.signOut({
          token: { id: "u1", tenantId: "t1", sid: "s1" },
        });
      } finally {
        vi.useRealTimers();
      }

      expect(mockInsertValues).toHaveBeenCalledWith({
        tenantId: "t1",
        sid: "s1",
        expiresAt: new Date(1_000_000 + (28_800 + 60) * 1000),
      });
      expect(mockDeleteWhere).toHaveBeenCalledWith([
        { field: "rs.tenantId", value: "t1" },
        { lt: "rs.expiresAt", value: new Date(1_000_000) },
      ]);
    });
  });
});

describe("Auth.js errors (#2862)", () => {
  it("go to the app's logger, not to the console with their parameters", () => {
    const failed = new DrizzleQueryError(
      "select $1",
      ["planted.zq9@example.test"],
      new Error("zq cause"),
    );
    const before = loggedEvents.length;
    // How Auth.js builds it: the thrown error becomes `cause.err`.
    const Wrapping = CallbackRouteError as unknown as new (
      err: Error,
      options: { provider: string },
    ) => Error;
    captured.logger?.error(new Wrapping(failed, { provider: "credentials" }));
    captured.logger?.error(new CallbackRouteError("no inner error"));
    const [withCause, without] = loggedEvents.slice(before);
    const out = JSON.stringify(redactSecrets(withCause.obj));
    expect(out).not.toContain("planted.zq9");
    expect(out).toContain("Failed query: select $1");
    expect(withCause.obj).toMatchObject({
      event: "auth_error",
      authError: "CallbackRouteError",
      provider: "credentials",
    });
    expect(JSON.stringify(redactSecrets(without.obj))).toContain(
      "no inner error",
    );
  });
});

describe("Auth.js error lines (#2862)", () => {
  const Wrapping = CallbackRouteError as unknown as new (
    err: Error,
    options: { provider: string },
  ) => Error;

  it("says why the identity provider refused, and nothing else of the cause", () => {
    const body = {
      error: "invalid_client",
      error_description: "AADSTS7000215: Invalid client secret provided",
      access_token: "zq-planted-token",
      claims: { sub: "zq-planted-claim" },
      params: ["zq-planted-parameter"],
    };
    // oauth4webapi's ResponseBodyError: the parsed body is its `cause`, which
    // Auth.js spreads into its own.
    const refused = Object.assign(
      new Error("server responded with an error in the response body"),
      { cause: body, error: body.error },
    );
    const before = loggedEvents.length;
    captured.logger?.error(new Wrapping(refused, { provider: "sso-x" }));
    const line = JSON.stringify(redactSecrets(loggedEvents[before].obj));
    expect(loggedEvents[before].obj).toMatchObject({
      provider: "sso-x",
      providerError: "invalid_client",
      providerErrorDescription: body.error_description,
    });
    expect(line).not.toContain("zq-planted");
  });

  const describedAs = (description: string) => {
    const refused = Object.assign(new Error("refused"), {
      cause: { error_description: description },
    });
    const before = loggedEvents.length;
    captured.logger?.error(new Wrapping(refused, { provider: "sso-x" }));
    return redactSecrets(loggedEvents[before].obj) as {
      providerErrorDescription: string;
    };
  };

  it.each([
    [false, "'planted.zq9@example.test'"],
    [true, "'[value]'"],
  ])(
    "keeps the provider's words and, with LOG_ANONYMIZE=%s, logs a quoted value as %s",
    (anonymize, logged) => {
      logEnv.anonymize = anonymize;
      try {
        const line = describedAs(
          "AADSTS50034: account 'planted.zq9@example.test' does not exist",
        );
        expect(line.providerErrorDescription).toBe(
          `AADSTS50034: account ${logged} does not exist`,
        );
      } finally {
        logEnv.anonymize = false;
      }
    },
  );

  it("caps the provider's words, after the password in a URL is masked", () => {
    // Cut first, the `@` is lost and the password is no longer recognised.
    const line = describedAs(
      `${"a".repeat(480)} https://u:zq-planted-password@idp.example.test/x`,
    );
    expect(line.providerErrorDescription).toHaveLength(500);
    expect(line.providerErrorDescription).not.toContain("zq-pla");
  });

  it.each([
    ["warn", new CredentialsSignin()],
    ["warn", new JWTSessionError("bad token")],
    ["error", new CallbackRouteError("broken")],
  ])("logs at %s for %s", (level, error) => {
    const before = loggedEvents.length;
    captured.logger?.error(error);
    expect(loggedEvents[before].level).toBe(level);
  });
});
