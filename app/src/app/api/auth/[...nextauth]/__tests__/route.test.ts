import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * #2869 — a refused callback through the route and the real Auth.js. The
 * identity provider's reason must reach the log: Auth.js drops it.
 */

const ISSUER = "https://idp.example.test";
const ORIGIN = "http://localhost:3000";

const seen = vi.hoisted(() => ({
  lines: [] as {
    level: string;
    obj: Record<string, unknown>;
    msg: string;
  }[],
  requests: [] as Request[],
  anonymize: false,
}));

vi.mock("@/lib/logger", () => {
  const at = (level: string) => (obj: Record<string, unknown>, msg: string) =>
    seen.lines.push({ level, obj, msg });
  const log = {
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    debug: at("debug"),
  };
  return {
    logger: log,
    authLogger: log,
    get LOG_ANONYMIZE() {
      return seen.anonymize;
    },
  };
});

// Auth.js is the real one: this only keeps what the route hands it.
vi.mock("@/lib/auth/config", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/auth/config")>();
  const keep = (handler: typeof real.GET) => (req: NextRequest) => {
    seen.requests.push(req.clone());
    return handler(req);
  };
  return { ...real, GET: keep(real.GET), POST: keep(real.POST) };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: () => {} }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/auth/tenant-adapter", () => ({
  tenantScopedAdapter: () => undefined,
}));
vi.mock("@/lib/auth/sso/policy", () => ({
  isSsoEnforced: async () => false,
  isBreakGlassEmail: () => false,
}));
vi.mock("@/lib/auth/sso/provider-cache", () => ({
  getCachedSsoProviders: async () => [
    {
      id: "sso-acme",
      name: "Acme",
      type: "oidc",
      issuer: ISSUER,
      clientId: "neoboard",
      clientSecret: "secret",
    },
  ],
}));

beforeEach(() => {
  seen.lines.length = 0;
  seen.requests.length = 0;
  seen.anonymize = false;
  vi.resetModules();
  vi.stubEnv("NEXTAUTH_SECRET", "route-test-secret-0123456789abcdef");
  vi.stubEnv("NEXTAUTH_URL", ORIGIN);
  vi.stubGlobal("fetch", async () =>
    Response.json({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      userinfo_endpoint: `${ISSUER}/userinfo`,
      jwks_uri: `${ISSUER}/jwks`,
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const callback = (params: Record<string, string>, provider = "sso-acme") =>
  `${ORIGIN}/api/auth/callback/${provider}?${new URLSearchParams(params)}`;

async function send(url: string, form?: string) {
  const route = await import("../route");
  return route[form === undefined ? "GET" : "POST"](
    new NextRequest(url, {
      method: form === undefined ? "GET" : "POST",
      headers: form === undefined ? {} : formHeaders,
      body: form,
    }),
  );
}
const formHeaders = { "content-type": "application/x-www-form-urlencoded" };

const refusals = () =>
  seen.lines.filter((l) => l.obj.event === "sso_provider_refused");

describe("a callback the identity provider refused (#2869)", () => {
  it("logs the provider's code and description, once, and answers as before", async () => {
    const res = await send(
      callback({
        error: "access_denied",
        error_description: "User is not assigned to the application",
      }),
    );

    expect(refusals()).toEqual([
      {
        level: "warn",
        msg: "sso_provider_refused",
        obj: {
          event: "sso_provider_refused",
          provider: "sso-acme",
          providerError: "access_denied",
          providerErrorDescription: "User is not assigned to the application",
        },
      },
    ]);
    // Auth.js's own line and its answer to the browser are unchanged.
    expect(
      seen.lines.filter((l) => l.obj.event === "auth_error"),
    ).toMatchObject([{ obj: { authError: "OAuthCallbackError" } }]);
    expect(res.headers.get("location")).toContain("error=OAuthCallbackError");
  });

  it.each([
    {
      name: "a password in the description is scrubbed",
      description: "cannot reach postgres://app:hunter2@db/x",
      anonymize: false,
      expected: "cannot reach postgres://app:***@db/x",
    },
    {
      name: "a long description is cut to 500 characters",
      description: "x".repeat(2000),
      anonymize: false,
      expected: "x".repeat(500),
    },
    {
      name: "the cut comes after the scrub",
      description: `${"x".repeat(480)} postgres://app:hunter2@db/x`,
      anonymize: false,
      expected: `${"x".repeat(480)} postgres://app:***@`,
    },
    {
      name: "a quoted value is scrubbed under LOG_ANONYMIZE",
      description: 'invalid value "jane.doe"',
      anonymize: true,
      expected: 'invalid value "[value]"',
    },
  ])("$name", async ({ description, anonymize, expected }) => {
    seen.anonymize = anonymize;

    await send(
      callback({ error: "access_denied", error_description: description }),
    );

    expect(refusals()[0].obj.providerErrorDescription).toBe(expected);
  });

  it.each([
    ["encoded", "postgres%3A%2F%2Fapp:hunter2@db", "postgres://app:***@db"],
    ["malformed", "sso%E0%A4%A", "sso%E0%A4%A"],
  ])("reads an %s provider id before the scrub", async (_n, id, expected) => {
    // Auth.js's answer to such an id is its own.
    await send(callback({ error: "access_denied" }, id)).catch(() => {});

    expect(refusals()).toMatchObject([{ obj: { provider: expected } }]);
  });

  it("scrubs and cuts the code and the provider id too", async () => {
    await send(
      callback(
        { error: `password='hunter2' ${"e".repeat(600)}` },
        "p".repeat(600),
      ),
    );

    const [line] = refusals();
    expect(line.obj.provider).toBe("p".repeat(500));
    expect(line.obj.providerError).toHaveLength(500);
    expect(line.obj.providerError).not.toContain("hunter2");
  });

  it("never reads a posted body, and Auth.js gets the same request", async () => {
    const url = `${ORIGIN}/api/auth/callback/sso-acme`;
    const form = "error=access_denied&error_description=Consent+refused";

    await send(url, form);

    expect(refusals()).toEqual([]);
    const [received] = seen.requests;
    expect([received.method, received.url]).toEqual(["POST", url]);
    expect(await received.text()).toBe(form);
  });

  it("hands Auth.js the address it was asked for", async () => {
    const url = callback({ error: "access_denied", state: "abc" });

    await send(url);

    expect(seen.requests.map((r) => [r.method, r.url])).toEqual([["GET", url]]);
  });

  it("logs it under a sub-path", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/neoboard");
    vi.stubEnv("NEXTAUTH_URL", `${ORIGIN}/neoboard`);

    await send(callback({ error: "access_denied" }));

    expect(refusals()).toMatchObject([
      { obj: { provider: "sso-acme", providerError: "access_denied" } },
    ]);
  });

  it.each([
    ["a callback with a code", callback({ code: "abc" })],
    ["a callback with an empty error", callback({ error: "" })],
    ["another Auth.js address", `${ORIGIN}/api/auth/providers?error=x`],
  ])("writes no such line for %s", async (_name, url) => {
    await send(url);

    expect(refusals()).toEqual([]);
  });
});
