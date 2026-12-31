import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockGetToken = vi.fn();

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

// Import after mocks
const { proxy, config } = await import("../proxy");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRequest(
  pathname: string,
  options?: { headers?: Record<string, string>; method?: string },
): NextRequest {
  const url = new URL(pathname, "http://localhost:3000");
  return {
    nextUrl: url,
    method: options?.method ?? "GET",
    headers: new Headers(options?.headers ?? {}),
  } as unknown as NextRequest;
}

function matchesRoute(pathname: string): boolean {
  const pattern = config.matcher[0];
  const regex = new RegExp(`^${pattern}$`);
  return regex.test(pathname);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    mockGetToken.mockResolvedValue(null);
  });

  describe("matcher config", () => {
    it("excludes static assets", () => {
      expect(matchesRoute("/_next/static/chunk.js")).toBe(false);
      expect(matchesRoute("/_next/image/foo")).toBe(false);
      expect(matchesRoute("/favicon.ico")).toBe(false);
    });

    // Public files stay matched so the HTTPS redirect and x-request-id still
    // apply; proxy() itself lets them past the auth gate.
    it.each(["/og-image.svg", "/logo.svg", "/site.webmanifest"])(
      "still matches the public file %s",
      (path) => {
        expect(matchesRoute(path)).toBe(true);
      },
    );

    it("includes page routes", () => {
      expect(matchesRoute("/")).toBe(true);
      expect(matchesRoute("/connections")).toBe(true);
      expect(matchesRoute("/login")).toBe(true);
    });

    it("includes API routes", () => {
      expect(matchesRoute("/api/dashboards")).toBe(true);
      expect(matchesRoute("/api/query")).toBe(true);
    });
  });

  describe("public routes", () => {
    it.each(["/login", "/signup"])(
      "passes %s through when signed out",
      async (path) => {
        const res = await proxy(makeRequest(path));
        expect(res.status).toBe(200);
      },
    );

    it.each([
      "/api/auth/session",
      "/api/auth/bootstrap-status",
      "/api/docs",
      "/api/openapi",
      "/api/openapi.json",
      "/api/health",
    ])("passes %s through without authentication", async (path) => {
      const res = await proxy(makeRequest(path));
      expect(res.status).toBe(200);
    });

    it("passes through /api/metrics, whose route checks its own token", async () => {
      expect((await proxy(makeRequest("/api/metrics"))).status).toBe(200);
    });

    it.each(["/api/metrics/x", "/api/metrics-other", "/api/query"])(
      "does not make %s public",
      async (path) => {
        expect((await proxy(makeRequest(path))).status).toBe(401);
      },
    );

    it("does not treat /api/health sub-paths as public", async () => {
      const res = await proxy(makeRequest("/api/health/internal"));
      expect(res.status).toBe(401);
    });
  });

  describe("root-level public files", () => {
    it.each(["/og-image.svg", "/logo.svg", "/site.webmanifest"])(
      "lets a signed-out GET of %s through with a request id",
      async (path) => {
        const res = await proxy(makeRequest(path));
        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.get("x-request-id")).toBeTruthy();
      },
    );

    it("still redirects a public file to HTTPS in production", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "");
      const res = await proxy({
        nextUrl: new URL("http://example.com/logo.svg"),
        method: "GET",
        headers: new Headers({ "x-forwarded-proto": "http" }),
      } as unknown as NextRequest);
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe("https://example.com/logo.svg");
    });

    it.each(["/api/x.txt", "/api/dashboards/abc.svg", "/dashboards/svg"])(
      "keeps %s behind auth",
      async (path) => {
        const res = await proxy(makeRequest(path));
        expect(res.status).not.toBe(200);
      },
    );
  });

  describe("unauthenticated requests", () => {
    it("redirects page requests to /login", async () => {
      const res = await proxy(makeRequest("/connections"));
      expect(res.status).toBe(307);
      const location = res.headers.get("location") ?? "";
      expect(location).toContain("/login");
      expect(location).toContain("callbackUrl=%2Fconnections");
    });

    it("returns 401 JSON for API requests", async () => {
      const res = await proxy(makeRequest("/api/dashboards"));
      expect(res.status).toBe(401);
      expect(res.headers.get("content-type")).toContain("application/json");
    });

    // #1982: in the envelope every handler answers in, not a bare `{ error }`.
    it("answers that 401 in the API's envelope", async () => {
      const res = await proxy(makeRequest("/api/dashboards"));
      expect(await res.json()).toEqual({
        data: null,
        error: { code: "UNAUTHORIZED", message: "Unauthorized" },
        meta: null,
      });
    });
  });

  describe("API key passthrough", () => {
    it("passes through nb_ Bearer tokens on API routes", async () => {
      const res = await proxy(
        makeRequest("/api/dashboards", {
          headers: { authorization: "Bearer nb_test_key_abc123" },
        }),
      );
      expect(res.status).toBe(200);
    });

    it("does not pass through non-nb_ tokens", async () => {
      const res = await proxy(
        makeRequest("/api/dashboards", {
          headers: { authorization: "Bearer some_other_token" },
        }),
      );
      expect(res.status).toBe(401);
    });

    it("does not pass through nb_ tokens on page routes", async () => {
      const res = await proxy(
        makeRequest("/connections", {
          headers: { authorization: "Bearer nb_test_key" },
        }),
      );
      expect(res.status).toBe(307);
    });
  });

  describe("authenticated requests", () => {
    it("passes through authenticated page requests", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-1" });
      const res = await proxy(makeRequest("/"));
      expect(res.status).toBe(200);
    });

    it("passes through authenticated API requests", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-1" });
      const res = await proxy(makeRequest("/api/dashboards"));
      expect(res.status).toBe(200);
    });

    it("redirects to /change-password when forcePasswordChange is true", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-1",
        forcePasswordChange: true,
      });
      const res = await proxy(makeRequest("/connections"));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/change-password");
    });

    it("does not redirect to /change-password for API routes", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-1",
        forcePasswordChange: true,
      });
      const res = await proxy(makeRequest("/api/dashboards"));
      expect(res.status).toBe(200);
    });

    it("does not redirect when already on /change-password", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-1",
        forcePasswordChange: true,
      });
      const res = await proxy(makeRequest("/change-password"));
      expect(res.status).toBe(200);
    });
  });

  describe("auth pages by session (#2339)", () => {
    const signedIn = { sub: "user-1" };
    const forced = { sub: "user-1", forcePasswordChange: true };
    const where = (res: Response) => {
      const loc = res.headers.get("location");
      return loc ? new URL(loc).pathname + new URL(loc).search : null;
    };

    it.each([
      ["/login", "/"],
      ["/signup", "/"],
      ["/login?callbackUrl=/dashboards/abc", "/dashboards/abc"],
      ["/login?callbackUrl=//evil.example", "/"],
      ["/login?callbackUrl=https://evil.example", "/"],
      ["/login?callbackUrl=/a/..//evil.example", "/"],
      ["/login?callbackUrl=/.//evil.example", "/"],
      ["/login?callbackUrl=/%252e%252e//evil.example", "/"],
      ["/login?callbackUrl=/dash/1%3Fx%3D1", "/dash/1?x=1"],
    ])("signed in, %s goes to %s", async (path, target) => {
      mockGetToken.mockResolvedValue(signedIn);
      const res = await proxy(makeRequest(path));
      expect(res.status).toBe(307);
      expect(where(res)).toBe(target);
    });

    it.each(["/login", "/signup"])(
      "forced change, %s goes to /change-password",
      async (path) => {
        mockGetToken.mockResolvedValue(forced);
        const res = await proxy(makeRequest(path));
        expect(where(res)).toBe("/change-password");
      },
    );

    it("signed out, /change-password goes to /login", async () => {
      const res = await proxy(makeRequest("/change-password"));
      expect(res.status).toBe(307);
      expect(where(res)).toBe("/login");
    });

    it("signed in and not forced, /change-password goes to /settings/profile", async () => {
      mockGetToken.mockResolvedValue(signedIn);
      const res = await proxy(makeRequest("/change-password"));
      expect(where(res)).toBe("/settings/profile");
    });

    it("keeps the request id on the redirect", async () => {
      mockGetToken.mockResolvedValue(signedIn);
      const res = await proxy(
        makeRequest("/login", { headers: { "x-request-id": "rid-1" } }),
      );
      expect(res.status).toBe(307);
      expect(where(res)).toBe("/");
      expect(res.headers.get("x-request-id")).toBe("rid-1");
    });
  });

  describe("forcePasswordChange API enforcement (#993)", () => {
    beforeEach(() => {
      mockGetToken.mockResolvedValue({
        sub: "user-1",
        forcePasswordChange: true,
      });
    });

    it("answers that 403 in the API's envelope (#1982)", async () => {
      const res = await proxy(
        makeRequest("/api/dashboards", { method: "POST" }),
      );
      expect(await res.json()).toEqual({
        data: null,
        error: {
          code: "FORBIDDEN",
          message: "Password change required before modifying data",
        },
        meta: null,
      });
    });

    it("blocks mutating API requests with 403 JSON", async () => {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const res = await proxy(makeRequest("/api/dashboards", { method }));
        expect(res.status, `${method} should be blocked`).toBe(403);
        expect(res.headers.get("content-type")).toContain("application/json");
      }
    });

    it("allows read-only API requests", async () => {
      const res = await proxy(
        makeRequest("/api/dashboards", { method: "GET" }),
      );
      expect(res.status).toBe(200);
    });

    it("allows the password-change endpoint itself", async () => {
      const res = await proxy(
        makeRequest("/api/users/me/password", { method: "PUT" }),
      );
      expect(res.status).toBe(200);
    });

    it("does not affect API-key (nb_) requests", async () => {
      // API keys are machine credentials, not the compromised human session.
      const res = await proxy(
        makeRequest("/api/dashboards", {
          method: "POST",
          headers: { authorization: "Bearer nb_test_key_abc123" },
        }),
      );
      expect(res.status).toBe(200);
    });

    it("does not block mutating API for normal sessions", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-1",
        forcePasswordChange: false,
      });
      const res = await proxy(
        makeRequest("/api/dashboards", { method: "POST" }),
      );
      expect(res.status).toBe(200);
    });
  });

  describe("HTTPS redirect", () => {
    function makeFullRequest(
      url: string,
      headers?: Record<string, string>,
    ): NextRequest {
      const parsed = new URL(url);
      return {
        nextUrl: parsed,
        headers: new Headers(headers ?? {}),
      } as unknown as NextRequest;
    }

    it("redirects HTTP to HTTPS in production", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "");
      const res = await proxy(
        makeFullRequest("http://example.com/dashboard", {
          "x-forwarded-proto": "http",
        }),
      );
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe("https://example.com/dashboard");
    });

    it("does NOT redirect when already HTTPS", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "");
      mockGetToken.mockResolvedValue(null);
      const res = await proxy(
        makeFullRequest("https://example.com/dashboard", {
          "x-forwarded-proto": "https",
        }),
      );
      expect(res.status).not.toBe(301);
    });

    it("does NOT redirect in development", async () => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("FORCE_HTTPS", "");
      mockGetToken.mockResolvedValue(null);
      const res = await proxy(
        makeFullRequest("http://example.com/dashboard", {
          "x-forwarded-proto": "http",
        }),
      );
      expect(res.status).not.toBe(301);
    });

    it("does NOT redirect when FORCE_HTTPS=false", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "false");
      mockGetToken.mockResolvedValue(null);
      const res = await proxy(
        makeFullRequest("http://example.com/dashboard", {
          "x-forwarded-proto": "http",
        }),
      );
      expect(res.status).not.toBe(301);
    });

    it("does NOT redirect when FORCE_HTTPS=FALSE (case-insensitive)", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "FALSE");
      mockGetToken.mockResolvedValue(null);
      const res = await proxy(
        makeFullRequest("http://example.com/dashboard", {
          "x-forwarded-proto": "http",
        }),
      );
      expect(res.status).not.toBe(301);
    });

    it("does NOT redirect for localhost", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "");
      mockGetToken.mockResolvedValue(null);
      const res = await proxy(
        makeFullRequest("http://localhost:3000/dashboard", {
          "x-forwarded-proto": "http",
        }),
      );
      expect(res.status).not.toBe(301);
    });

    it("does NOT redirect for 127.0.0.1", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "");
      mockGetToken.mockResolvedValue(null);
      const res = await proxy(
        makeFullRequest("http://127.0.0.1:3000/dashboard", {
          "x-forwarded-proto": "http",
        }),
      );
      expect(res.status).not.toBe(301);
    });

    it("preserves path and query string in redirect", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "");
      const res = await proxy(
        makeFullRequest("http://example.com/dashboard?tab=overview&id=42", {
          "x-forwarded-proto": "http",
        }),
      );
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(
        "https://example.com/dashboard?tab=overview&id=42",
      );
    });
    // #2400: Next reports the bound host (0.0.0.0) in nextUrl, not the Host header.
    it.each([
      ["app.example.com", 301],
      ["localhost:3000", 200],
      ["192.168.1.5:3000", 200],
      ["[::1]:3000", 200],
      ["", 200],
      ["app.example.com:8080", 301],
      // Unparseable Host: falls back to the bound 0.0.0.0, which is local.
      ["a b", 200],
      ["[::1", 200],
    ])("uses the Host header: %s -> %i", async (host, status) => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("FORCE_HTTPS", "");
      mockGetToken.mockResolvedValue(null);
      const res = await proxy(
        makeFullRequest("http://0.0.0.0:3000/login", {
          host,
          "x-forwarded-proto": "http",
        }),
      );
      expect(res.status).toBe(status);
      expect(res.headers.get("location")).toBe(
        status === 301 ? "https://app.example.com/login" : null,
      );
    });
    it.each(["https", "HTTPS", "https, http"])(
      "does not redirect when x-forwarded-proto is %s",
      async (proto) => {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("FORCE_HTTPS", "");
        mockGetToken.mockResolvedValue(null);
        const res = await proxy(
          makeFullRequest("http://0.0.0.0:3000/login", {
            host: "app.example.com",
            "x-forwarded-proto": proto,
          }),
        );
        expect(res.status).toBe(200);
      },
    );
  });
});

// #2691 — Next hands the proxy the path without the prefix; what the proxy
// builds itself has to put it back.
describe("proxy under a sub-path (#2691)", () => {
  const under = (path: string, headers?: Record<string, string>) =>
    new NextRequest(`http://localhost:3000/reports${path}`, {
      nextConfig: { basePath: "/reports" },
      headers,
    });
  const location = async (req: NextRequest) =>
    (await proxy(req)).headers.get("location");

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/reports");
    mockGetToken.mockResolvedValue(null);
  });

  it.each([
    [
      "signed out",
      "/connections",
      null,
      "/reports/login?callbackUrl=%2Fconnections",
    ],
    ["signed out", "/change-password", null, "/reports/login"],
    [
      "signed out",
      "/abc/edit",
      null,
      "/reports/login?callbackUrl=%2Fabc%2Fedit",
    ],
    ["signed in", "/login?callbackUrl=%2Fabc%2Fedit", {}, "/reports/abc/edit"],
    ["signed in", "/login", {}, "/reports"],
    ["signed in", "/login?callbackUrl=%2Fusers", {}, "/reports/users"],
    [
      "must change",
      "/users",
      { forcePasswordChange: true },
      "/reports/change-password",
    ],
    [
      "must change",
      "/login",
      { forcePasswordChange: true },
      "/reports/change-password",
    ],
  ])("%s, %s goes to %s", async (_who, path, token, expected) => {
    mockGetToken.mockResolvedValue(token);
    expect(await location(under(path))).toBe(
      `http://localhost:3000${expected}`,
    );
  });

  it("keeps the prefix on the HTTPS redirect", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(
      await location(under("/users", { host: "neoboard.example.com" })),
    ).toBe("https://neoboard.example.com/reports/users");
  });

  // The app's own address is the one path the first matcher cannot reach.
  it.each(["/reports", "/reports/users", "/reports/api/query"])(
    "runs for %s",
    (url) => {
      expect(
        unstable_doesMiddlewareMatch({
          config,
          nextConfig: { basePath: "/reports" },
          url,
        }),
      ).toBe(true);
    },
  );
});
