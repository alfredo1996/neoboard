import { basePath } from "@/lib/base-path";

/**
 * Whether Auth.js stores the session under the `__Secure-` name (#1792).
 *
 * Mirrors Auth.js: it picks the secure name when the URL it sees is https
 * (@auth/core lib/init.js). That URL takes its origin from AUTH_URL /
 * NEXTAUTH_URL when set (next-auth reqWithEnvURL, core createActionURL),
 * otherwise from the request, which Next.js marks https when the socket is
 * TLS or X-Forwarded-Proto includes "https".
 */
export function usesSecureSessionCookie(
  headers: Headers,
  protocol?: string,
): boolean {
  const envUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL;
  if (envUrl) return new URL(envUrl).protocol === "https:";
  return (
    protocol === "https:" ||
    (headers.get("x-forwarded-proto")?.includes("https") ?? false)
  );
}

/**
 * The session cookie's name. At the root it is Auth.js's own. Under a sub-path
 * it carries the path (#2691): a cookie on `Path=/` under the same name, from
 * the install this one replaced or a neighbour on the host, would be read here
 * and could never be cleared from here. The path sits before "session-token"
 * because Auth.js reads every cookie whose name merely starts with its own.
 */
export function sessionCookieName(secure: boolean): string {
  const own = basePath() && `.${encodeURIComponent(basePath().slice(1))}`;
  return `${secure ? "__Secure-" : ""}authjs${own}.session-token`;
}
