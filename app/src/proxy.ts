import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { apiError } from "@/lib/api/api-response";
import { safeCallbackPath } from "@/lib/auth/callback-path";
import { withBase } from "@/lib/base-path";

/** Paths that use prefix matching (sub-routes allowed) */
const publicPrefixes = ["/api/auth/", "/api/openapi"];

/** Paths that require exact match */
const publicExact = new Set([
  "/api/docs",
  // Liveness/readiness probe — consumed by Docker healthchecks and the CLI
  // readiness poll before any session exists. Anonymous callers get
  // status and DB status only; config detail is admin-only (#2332).
  "/api/health",
  // Prometheus scrape (#2440): has no session. The route is off without
  // METRICS_TOKEN and checks the bearer token itself.
  "/api/metrics",
]);

/**
 * Root-level files in app/public/ (OG image, logo, manifest) are fetched by
 * signed-out clients: link unfurlers, the manifest fetch, the login page (#2401).
 * They stay matched so the HTTPS redirect and request id apply; only the auth
 * gate is skipped. Root-level only, so /api/ paths never qualify.
 */
const publicFile = /^\/[^/]+\.(?:svg|webmanifest)$/;

/**
 * Ensure every request carries an `x-request-id` header so downstream
 * code (audit logs, route handlers) can correlate log entries back to
 * a single request. If the caller already supplied one we trust it —
 * upstream proxies or load balancers typically set this.
 */
function ensureRequestId(req: NextRequest): string {
  const existing = req.headers.get("x-request-id");
  if (existing && existing.length > 0) return existing;
  return crypto.randomUUID();
}

function withRequestId<T extends NextResponse>(res: T, requestId: string): T {
  res.headers.set("x-request-id", requestId);
  return res;
}

/**
 * Whether Auth.js stored the session under `__Secure-authjs.session-token`
 * rather than `authjs.session-token` (#1792). getToken defaults to the plain
 * name, so without this every HTTPS session looks signed out.
 *
 * Mirrors Auth.js: it picks the secure name when the URL it sees is https
 * (@auth/core lib/init.js). That URL takes its origin from AUTH_URL /
 * NEXTAUTH_URL when set (next-auth reqWithEnvURL, core createActionURL),
 * otherwise from the request, which Next.js marks https when the socket is
 * TLS or X-Forwarded-Proto includes "https".
 */
function usesSecureSessionCookie(req: NextRequest): boolean {
  const envUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL;
  if (envUrl) return new URL(envUrl).protocol === "https:";
  return (
    req.nextUrl.protocol === "https:" ||
    (req.headers.get("x-forwarded-proto")?.includes("https") ?? false)
  );
}

/** HTTPS redirect (production only); null when the request needs none. */
function httpsRedirect(req: NextRequest): NextResponse | null {
  if (
    process.env.NODE_ENV !== "production" ||
    process.env.FORCE_HTTPS?.toLowerCase() === "false"
  ) {
    return null;
  }
  // The host the client asked for. nextUrl carries the server's bound host
  // (0.0.0.0 in the image), which made every request look local (#2400).
  // `||`: an empty Host header falls back too.
  const requestHost = req.headers.get("host") || req.nextUrl.host;
  // URL.hostname keeps the brackets of an IPv6 literal. The Host header is
  // client-controlled: an unparseable one falls back to the bound host.
  let hostname = req.nextUrl.hostname;
  try {
    hostname = new URL(`http://${requestHost}`).hostname;
  } catch {
    // keep the fallback
  }
  const host = hostname.replace(/^\[|\]$/g, "");
  const isLocal =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.startsWith("192.168.") ||
    host.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  // Same test as usesSecureSessionCookie and Next: a proxy chain may send a list.
  const proto = req.headers.get("x-forwarded-proto")?.toLowerCase();
  if (isLocal || proto?.includes("https")) return null;
  const httpsUrl = new URL(req.nextUrl.toString());
  httpsUrl.protocol = "https:";
  httpsUrl.port = ""; // neither the bound nor the client's http port is the https one
  httpsUrl.hostname = hostname;
  return NextResponse.redirect(httpsUrl, 301);
}

/** Pages that depend on the session, so they read the token (#2339). */
const authPages = new Set(["/login", "/signup", "/change-password"]);

/**
 * Where a session-dependent auth page sends this visitor; null renders it.
 * Cookie only: a disabled user's unexpired cookie is sent on, then the app's
 * session check clears it and returns them to /login (a flash, not a loop).
 */
function authPageTarget(
  req: NextRequest,
  token: { forcePasswordChange?: unknown } | null,
): string | null {
  const { pathname, searchParams } = req.nextUrl;
  if (pathname === "/change-password") {
    if (!token) return "/login";
    return token.forcePasswordChange ? null : "/settings/profile";
  }
  if (!token) return null;
  if (token.forcePasswordChange) return "/change-password";
  return safeCallbackPath(searchParams.get("callbackUrl") ?? undefined);
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const requestId = ensureRequestId(req);
  // Propagate the request id downstream by mutating the forwarded
  // headers — route handlers read it via `headers().get("x-request-id")`.
  req.headers.set("x-request-id", requestId);

  const redirect = httpsRedirect(req);
  if (redirect) return redirect;

  if (authPages.has(pathname)) {
    const token = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
      secureCookie: usesSecureSessionCookie(req),
    });
    const target = authPageTarget(req, token);
    return withRequestId(
      target
        ? NextResponse.redirect(new URL(withBase(target), req.nextUrl.origin))
        : NextResponse.next({ request: { headers: req.headers } }),
      requestId,
    );
  }

  const isPublic =
    publicExact.has(pathname) ||
    publicFile.test(pathname) ||
    publicPrefixes.some((p) => pathname.startsWith(p));
  if (isPublic) {
    return withRequestId(
      NextResponse.next({ request: { headers: req.headers } }),
      requestId,
    );
  }

  // Allow API key authenticated requests through for API routes only.
  // The nb_ prefix check is lightweight — actual validation (hash lookup, expiry)
  // happens in route handlers via requireSession() → resolveApiKeyAuth().
  // Edge Middleware cannot use Node.js crypto/DB drivers, so we keep this minimal.
  // Scoped to /api/ routes to prevent bypassing proxy auth checks for page routes.
  const authHeader = req.headers.get("authorization");
  if (pathname.startsWith("/api/") && authHeader?.startsWith("Bearer nb_")) {
    return withRequestId(
      NextResponse.next({ request: { headers: req.headers } }),
      requestId,
    );
  }

  const token = await getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET,
    secureCookie: usesSecureSessionCookie(req),
  });

  if (!token) {
    // For API routes, return 401 JSON instead of redirect
    if (pathname.startsWith("/api/")) {
      // The envelope every handler answers in, not a bare `{ error }` (#1982).
      return withRequestId(apiError("UNAUTHORIZED", "Unauthorized"), requestId);
    }
    const loginUrl = new URL(withBase("/login"), req.nextUrl.origin);
    loginUrl.searchParams.set("callbackUrl", pathname);
    return withRequestId(NextResponse.redirect(loginUrl), requestId);
  }

  // Redirect users who must change their password before accessing anything else.
  if (
    token.forcePasswordChange &&
    pathname !== "/change-password" &&
    !pathname.startsWith("/api/")
  ) {
    return withRequestId(
      NextResponse.redirect(
        new URL(withBase("/change-password"), req.nextUrl.origin),
      ),
      requestId,
    );
  }

  // A forced-password-change session is a possibly-compromised credential —
  // block mutating API calls too, not just pages (#993). Reads stay allowed
  // (the change-password page itself needs session reads), the password
  // endpoint must work, and nb_* API keys never reach this branch (they
  // pass through above as machine credentials).
  if (
    token.forcePasswordChange &&
    pathname.startsWith("/api/") &&
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    pathname !== "/api/users/me/password"
  ) {
    return withRequestId(
      apiError("FORBIDDEN", "Password change required before modifying data"),
      requestId,
    );
  }

  return withRequestId(
    NextResponse.next({ request: { headers: req.headers } }),
    requestId,
  );
}

export const config = {
  // Under a sub-path the first pattern needs something after it, so the app's
  // own address (`/reports`) is named too (#2691).
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)", "/"],
};
