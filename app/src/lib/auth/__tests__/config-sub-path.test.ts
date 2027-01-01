import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { encode } from "next-auth/jwt";

/**
 * #2691 — the real Auth.js under a sub-path, and at the root: what it names the
 * session cookie, where it scopes it and where it sends the browser.
 */

const SECRET = "sub-path-test-secret-0123456789abcdef";
const PASSWORD = "correct-horse-battery";

const incoming = vi.hoisted(() => ({
  headers: new Headers(),
  jar: [] as { name: string; options: Record<string, unknown> }[],
}));

vi.mock("next/headers", () => ({
  headers: async () => incoming.headers,
  cookies: async () => ({
    set: (name: string, _value: string, options: Record<string, unknown>) =>
      incoming.jar.push({ name, options }),
  }),
}));

vi.mock("@/lib/logger", () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { logger: log, authLogger: log, LOG_ANONYMIZE: false };
});

vi.mock("@/lib/auth/sso/provider-cache", () => ({
  getCachedSsoProviders: async () => [],
}));
vi.mock("@/lib/auth/sso/policy", () => ({
  isSsoEnforced: async () => false,
  isBreakGlassEmail: () => false,
}));
vi.mock("@/lib/auth/tenant-adapter", () => ({
  tenantScopedAdapter: () => undefined,
}));

vi.mock("@/lib/db", async () => {
  const { hash } = await import("bcryptjs");
  const user = {
    id: "u1",
    email: "a@example.com",
    name: "A",
    role: "admin",
    canWrite: true,
    tenantId: "default",
    passwordHash: await hash("correct-horse-battery", 4),
  };
  const rows = () => {
    const found = Promise.resolve([user]);
    const chain = {
      leftJoin: () => chain,
      where: () => chain,
      limit: () => found,
    };
    return chain;
  };
  return {
    db: {
      select: () => ({ from: rows }),
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
      insert: () => ({
        values: () => ({ onConflictDoNothing: () => Promise.resolve() }),
      }),
      delete: () => ({ where: () => Promise.resolve() }),
    },
  };
});

/** The modules as a build with this `BASE_PATH` and a server at `url` has them. */
async function built(base: string, url: string | undefined) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_BASE_PATH", base);
  vi.stubEnv("NEXTAUTH_URL", url);
  vi.stubEnv("AUTH_URL", undefined);
  return {
    config: await import("../config"),
    route: await import("@/app/api/auth/[...nextauth]/route"),
    proxy: await import("@/proxy"),
  };
}
type Built = Awaited<ReturnType<typeof built>>;

/** A browser: keeps cookies, and asks the path Next hands the route handler. */
function browser(app: Built, origin: string) {
  const jar = new Map<string, string>();
  const headers = () => ({
    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    ...(origin.startsWith("https") && { "x-forwarded-proto": "https" }),
  });
  async function ask(action: string, body?: Record<string, string>) {
    const res = await app.route[body ? "POST" : "GET"](
      new NextRequest(`${origin}/api/auth/${action}`, {
        method: body ? "POST" : "GET",
        headers: {
          ...headers(),
          ...(body && {
            "content-type": "application/x-www-form-urlencoded",
            "x-auth-return-redirect": "1",
          }),
        },
        body: body && new URLSearchParams(body).toString(),
      }),
    );
    for (const line of res.headers.getSetCookie()) {
      const [name, value] = line.split(";")[0].split("=");
      if (value) jar.set(name, value);
    }
    return res;
  }
  const csrf = async () => (await (await ask("csrf")).json()).csrfToken;
  async function post(action: string, body: Record<string, string> = {}) {
    const res = await ask(action, { csrfToken: await csrf(), ...body });
    return { res, url: (await res.json()).url as string };
  }
  const signIn = (body: Record<string, string> = {}) =>
    post("callback/credentials", {
      email: "a@example.com",
      password: PASSWORD,
      ...body,
    });
  return { ask, post, signIn, jar, headers };
}

/** A session cookie's line without its value and date. */
const sessionLine = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((line) => line.includes("session-token="))
    ?.replace(/=[^;]*/, "")
    .replace(/; Expires=[^;]*/, "");

const HTTP = "http://h.example";
const HTTPS = "https://h.example";

beforeEach(() => {
  vi.stubEnv("NEXTAUTH_SECRET", SECRET);
  incoming.headers = new Headers();
  incoming.jar.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the session cookie", () => {
  it.each([
    ["", HTTP, "authjs.session-token; Path=/; HttpOnly; SameSite=Lax"],
    [
      "",
      HTTPS,
      "__Secure-authjs.session-token; Path=/; HttpOnly; Secure; SameSite=Lax",
    ],
    [
      "/reports",
      HTTP,
      "authjs.reports.session-token; Path=/reports; HttpOnly; SameSite=Lax",
    ],
    [
      "/reports",
      HTTPS,
      "__Secure-authjs.reports.session-token; Path=/reports; HttpOnly; Secure; SameSite=Lax",
    ],
    // Two sub-paths on one host differ too.
    [
      "/a/b",
      HTTP,
      "authjs.a%2Fb.session-token; Path=/a/b; HttpOnly; SameSite=Lax",
    ],
  ])("built for %j at %s is %s", async (base, origin, expected) => {
    const app = await built(base, origin);
    const { res } = await browser(app, origin).signIn();
    expect(sessionLine(res)).toBe(expected);
  });

  it("is named for the forwarded protocol without NEXTAUTH_URL", async () => {
    const app = await built("/reports", undefined);
    const { res } = await browser(app, HTTPS).signIn();
    expect(sessionLine(res)).toMatch(
      /^__Secure-authjs\.reports\.session-token;/,
    );
  });

  // The password route reissues it this way (C5): no request reaches config.
  it.each([
    ["/reports", "__Secure-authjs.reports.session-token", "/reports"],
    ["", "__Secure-authjs.session-token", "/"],
  ])(
    "built for %j, a session update reissues %s on %s",
    async (base, name, path) => {
      for (const url of [HTTPS, undefined]) {
        const app = await built(base, url);
        const web = browser(app, HTTPS);
        await web.signIn();
        incoming.headers = new Headers({
          host: "h.example",
          ...web.headers(),
        });
        incoming.jar.length = 0;
        await app.config.unstable_update({});
        const session = incoming.jar.filter((c) =>
          c.name.includes("session-token"),
        );
        expect(session.map((c) => [c.name, c.options.path])).toEqual([
          [name, path],
        ]);
      }
    },
  );
});

// A browser still holds the cookie of the root install this one replaced, or of
// a root NeoBoard on the same host with the same secrets: it must count for
// nothing, or nothing under the sub-path can clear it and /login loops.
describe("a root install's cookie", () => {
  const old = "authjs.session-token";
  const withCookie = async (path: string, name: string) =>
    new NextRequest(`${HTTP}/reports${path}`, {
      nextConfig: { basePath: "/reports" },
      headers: {
        cookie: `${name}=${await encode({
          token: { id: "u1", tenantId: "default" },
          secret: SECRET,
          salt: name,
        })}`,
      },
    });

  it.each([
    ["/reports", old, "/users", `${HTTP}/reports/login?callbackUrl=%2Fusers`],
    ["/reports", old, "/login", null],
    ["/reports", "authjs.reports.session-token", "/users", null],
    ["/reports", "authjs.reports.session-token", "/login", `${HTTP}/reports`],
  ])(
    "under %s, %s asking %s goes to %s",
    async (base, name, path, location) => {
      const app = await built(base, HTTP);
      const res = await app.proxy.proxy(await withCookie(path, name));
      expect(res.headers.get("location")).toBe(location);
    },
  );

  it("is not a session for Auth.js either", async () => {
    const app = await built("/reports", HTTP);
    const web = browser(app, HTTP);
    const token = await encode({
      token: { id: "u1", tenantId: "default" },
      secret: SECRET,
      salt: old,
    });
    web.jar.set(old, token);
    expect(await (await web.ask("session")).json()).toBeNull();
  });
});

// Auth.js falls back to the host's root for a destination it lacks or refuses.
describe("where Auth.js sends the browser", () => {
  const home = `${HTTP}/reports`;
  it.each([
    [undefined, home],
    ["https://evil.example", home],
    ["//evil.example", home],
    ["/\\evil.example", home],
    [`${HTTP}.evil.example/x`, home],
    ["/a/..//evil.example", home],
    ["/", home],
    [HTTP, home],
    [`${HTTP}/`, home],
    ["/reports/users?a=1#b", `${HTTP}/reports/users?a=1#b`],
    [`${HTTP}/reports/users`, `${HTTP}/reports/users`],
  ])("after sign-in and sign-out, %j is %s", async (callbackUrl, expected) => {
    const app = await built("/reports", HTTP);
    const body: Record<string, string> = {};
    if (callbackUrl !== undefined) body.callbackUrl = callbackUrl;
    expect((await browser(app, HTTP).signIn(body)).url).toBe(expected);
    expect((await browser(app, HTTP).post("signout", body)).url).toBe(expected);
  });

  // A caller that keeps only the CSRF cookie has no callback-url cookie either.
  it("stays inside for a call that brings no destination at all", async () => {
    const app = await built("/reports", HTTP);
    const web = browser(app, HTTP);
    const { csrfToken } = await (await web.ask("csrf")).json();
    for (const name of web.jar.keys())
      if (name.endsWith("callback-url")) web.jar.delete(name);
    const res = await web.ask("signout", { csrfToken });
    expect((await res.json()).url).toBe(home);
  });

  it.each(["", "/reports"])(
    "built for %j, a refused password lands on its own login page",
    async (base) => {
      const app = await built(base, HTTP);
      const { url } = await browser(app, HTTP).signIn({ password: "wrong!!" });
      expect(url).toBe(
        `${HTTP}${base}/login?error=CredentialsSignin&code=credentials`,
      );
    },
  );

  it.each([
    [undefined, HTTP],
    ["https://evil.example", HTTP],
    ["//evil.example", `${HTTP}//evil.example`],
  ])("at the root, %j is %s as before", async (callbackUrl, expected) => {
    const app = await built("", HTTP);
    const body: Record<string, string> = {};
    if (callbackUrl !== undefined) body.callbackUrl = callbackUrl;
    expect((await browser(app, HTTP).post("signout", body)).url).toBe(expected);
  });
});
