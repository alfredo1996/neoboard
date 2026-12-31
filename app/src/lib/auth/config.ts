import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import type { JWT } from "next-auth/jwt";
import type { NextRequest } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { and, eq, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { revokedSessions, users } from "@/lib/db/schema";
import { loginRateLimiter } from "@/lib/crypto/rate-limiter";
import { getCachedSsoProviders } from "@/lib/auth/sso/provider-cache";
import { resolveRoleFromClaims } from "@/lib/auth/sso/claim-mapping";
import { isBreakGlassEmail, isSsoEnforced } from "@/lib/auth/sso/policy";
import type { LoadedSsoProvider } from "@/lib/auth/sso/provider-loader";
import { authLogger, LOG_ANONYMIZE, logger } from "@/lib/logger";
import { redactString, scrubQuotedValues } from "@/lib/log-redact";
import { isTenantIdSet, resolveTenantId } from "@/lib/auth/tenant-id";
import { emailSchema, normalizeEmail } from "@/lib/auth/email-schema";
import { tenantScopedAdapter } from "@/lib/auth/tenant-adapter";
import { randomId } from "@/lib/random-id";
import { readSessionMaxAge } from "@/lib/auth/session-max-age";
import { basePath, withBase } from "@/lib/base-path";
import {
  sessionCookieName,
  usesSecureSessionCookie,
} from "@/lib/auth/session-cookie";
import { safeCallbackPath } from "@/lib/auth/callback-path";
import { headers } from "next/headers";

/** Reasons an authorize() call can fail. */
type SignInFailureReason =
  | "invalid_input"
  | "rate_limited"
  | "user_not_found"
  | "user_disabled"
  | "bad_password"
  | "sso_enforced";

/**
 * Log a failed sign-in attempt. Never includes the password. Email is
 * included so operators can correlate multiple failures against the
 * same account; with LOG_ANONYMIZE=true it is logged as a keyed hash
 * instead (`log-anonymizer.ts`), which still correlates them.
 */
function logSignInFailed(
  email: string | undefined,
  reason: SignInFailureReason,
  requestId?: string,
): void {
  authLogger.warn(
    { event: "sign_in_failed", email, reason, requestId },
    "sign_in_failed",
  );
}

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(6),
});

// Module scope, not the per-flow factory below: TENANT_ID cannot change while
// the process runs, so warn once at load instead of on every login (#1338).
const tenantId = resolveTenantId();
if (!isTenantIdSet()) {
  logger.warn(
    "TENANT_ID not set (or blank) — defaulting to 'default'. Set TENANT_ID explicitly for multi-tenant deployments.",
  );
}

const { seconds: sessionMaxAge } = readSessionMaxAge();

/**
 * Ends one session for good (#2138): every session read re-sets the cookie,
 * so a read in flight at sign-out puts the token back, and the jwt callback
 * refuses it by this row. Every token carrying the sid was issued by now and
 * lives at most sessionMaxAge, read with 15 s of clock tolerance; the row
 * outlives them by a minute.
 */
async function revokeSession(token: JWT | null | undefined): Promise<void> {
  if (!token?.sid || !token.tenantId) return; // issued before #2138
  await db
    .insert(revokedSessions)
    .values({
      tenantId: token.tenantId,
      sid: token.sid,
      expiresAt: new Date(Date.now() + (sessionMaxAge + 60) * 1000),
    })
    .onConflictDoNothing();
  // An expired row refuses nothing: the tokens it names have expired too.
  await db
    .delete(revokedSessions)
    .where(
      and(
        eq(revokedSessions.tenantId, token.tenantId),
        lt(revokedSessions.expiresAt, new Date()),
      ),
    );
}

/**
 * What Auth.js needs under a sub-path (#2691), and nothing at the root.
 * NEXTAUTH_URL stays the plain public address: a path there would be read as
 * Auth.js's own. The session cookie has a name of its own and is scoped to the
 * prefix, so other tools on the host never receive it. `request` is absent in
 * `auth()` and `unstable_update()`, which run inside a request all the same.
 */
async function subPathOptions(request: NextRequest | undefined) {
  if (!basePath()) return null;
  const secure = usesSecureSessionCookie(
    request?.headers ?? (await headers()),
    request?.nextUrl.protocol,
  );
  return {
    basePath: withBase("/api/auth"),
    cookies: {
      sessionToken: {
        name: sessionCookieName(secure),
        options: { path: basePath() },
      },
    },
  };
}

/**
 * Auth.js's own rule (this origin only), with the sub-path as the fallback in
 * place of the host's root.
 */
function subPathRedirect({ url, baseUrl }: { url: string; baseUrl: string }) {
  const path = safeCallbackPath(
    url.startsWith(`${baseUrl}/`) ? url.slice(baseUrl.length) : url,
  );
  return baseUrl + (path === "/" ? basePath() : path);
}

/**
 * Auth.js config uses lazy initialization so SSO providers can be loaded
 * dynamically from the database on each auth flow. The Credentials provider
 * is always present; OIDC providers are appended from the DB with a 60s cache.
 */
export const { handlers, auth, signIn, signOut, unstable_update } = NextAuth(
  async (request) => {
    const ssoProviders = await getCachedSsoProviders(tenantId);

    const adapter = tenantScopedAdapter(tenantId);

    return {
      trustHost: true,
      ...(await subPathOptions(request)),
      adapter,
      session: {
        strategy: "jwt",
        maxAge: sessionMaxAge,
      },
      pages: {
        signIn: withBase("/login"),
        // A refused or failed SSO sign-in lands on /login with its reason.
        error: withBase("/login"),
      },
      providers: [
        Credentials({
          name: "Email & Password",
          credentials: {
            email: { label: "Email", type: "email" },
            password: { label: "Password", type: "password" },
          },
          async authorize(credentials, request) {
            const requestId =
              request?.headers?.get?.("x-request-id") ?? undefined;
            const rawEmail =
              typeof credentials?.email === "string"
                ? credentials.email
                : undefined;

            const parsed = loginSchema.safeParse(credentials);
            if (!parsed.success) {
              logSignInFailed(rawEmail, "invalid_input", requestId);
              return null;
            }

            // Rate limit by IP — 20 attempts per minute.
            // In deployments behind a reverse proxy (Vercel, nginx), the first
            // x-forwarded-for value is the client IP set by the trusted proxy.
            const forwarded = request?.headers?.get?.("x-forwarded-for");
            const ip = forwarded?.split(",")[0]?.trim() ?? "unknown";
            const rateResult = loginRateLimiter.check(ip);
            if (!rateResult.allowed) {
              logSignInFailed(parsed.data.email, "rate_limited", requestId);
              return null;
            }

            if (
              !isBreakGlassEmail(parsed.data.email) &&
              (await isSsoEnforced(tenantId))
            ) {
              logSignInFailed(parsed.data.email, "sso_enforced", requestId);
              return null;
            }

            const user = await db
              .select()
              .from(users)
              .where(
                and(
                  eq(users.email, parsed.data.email),
                  eq(users.tenantId, tenantId),
                ),
              )
              .limit(1)
              .then((rows) => rows[0]);

            if (!user?.passwordHash) {
              logSignInFailed(parsed.data.email, "user_not_found", requestId);
              return null;
            }
            if (user.disabledAt) {
              logSignInFailed(parsed.data.email, "user_disabled", requestId);
              return null;
            }

            const isValid = await bcrypt.compare(
              parsed.data.password,
              user.passwordHash,
            );
            if (!isValid) {
              logSignInFailed(parsed.data.email, "bad_password", requestId);
              return null;
            }

            // Update lastLoginAt (fire-and-forget — don't block login on this)
            db.update(users)
              .set({ lastLoginAt: new Date() })
              .where(eq(users.id, user.id))
              .then(
                () => {},
                (err) =>
                  authLogger.warn(
                    { event: "last_login_update_failed", userId: user.id, err },
                    "last_login_update_failed",
                  ),
              );

            authLogger.info(
              {
                event: "sign_in",
                userId: user.id,
                tenantId: user.tenantId,
                requestId,
              },
              "sign_in",
            );

            return {
              id: user.id,
              name: user.name,
              email: user.email,
              image: user.image,
              role: user.role,
              canWrite: user.canWrite,
              forcePasswordChange: user.forcePasswordChange,
              tenantId: user.tenantId,
            };
          },
        }),
        // Dynamic OIDC providers loaded from sso_providers table
        ...ssoProviders,
      ],
      callbacks: {
        ...(basePath() && { redirect: subPathRedirect }),
        async signIn({ user, account, profile }) {
          // Only intercept SSO logins (provider id starts with "sso-")
          if (!account?.provider.startsWith("sso-")) {
            return true;
          }

          // Find the matching SSO provider metadata from cache
          const providerConfig = ssoProviders.find(
            (p: LoadedSsoProvider) => p.id === account.provider,
          );
          if (!providerConfig) return false;

          const { claimMappings, autoProvision, defaultRole } =
            providerConfig.metadata;

          // Emails are stored lowercased and trimmed (#2001). On a first
          // sign-in with this provider, @auth/core passes this same `user`
          // object on to the adapter's getUserByEmail (linking) and
          // createUser (provisioning), so normalizing it in place keeps both
          // on the stored form. That object identity is @auth/core's
          // behaviour (lib/actions/callback/index.js), checked against the
          // installed version; config.test.ts "the SSO signIn callback looks
          // up and hands on the IdP email lowercased" pins only the mutation.
          // The jwt and session callbacks read the user from the database
          // row, not from this object.
          const email = normalizeEmail(user.email ?? "");
          if (user.email) user.email = email;

          // A user already linked to this account first, as @auth/core finds
          // them: the IdP email may have changed since (#2690).
          const linked = await adapter.getUserByAccount!({
            provider: account.provider,
            providerAccountId: account.providerAccountId,
          });
          const existing =
            (linked as { id: string; disabledAt: Date | null } | null) ??
            (
              await db
                .select({ id: users.id, disabledAt: users.disabledAt })
                .from(users)
                .where(
                  and(eq(users.email, email), eq(users.tenantId, tenantId)),
                )
                .limit(1)
            )[0];

          // Refused before the role sync below writes anything, as
          // authorize() refuses one; the jwt callback's refusal comes after
          // the write is committed (#2005).
          if (existing?.disabledAt) return false;

          // Auto-provision is off and user doesn't exist — reject login
          if (!existing && !autoProvision) return false;

          const role = resolveRoleFromClaims(
            (profile ?? {}) as Record<string, unknown>,
            claimMappings,
            defaultRole,
          );
          const access = { role, canWrite: role !== "reader" };

          if (!existing) {
            // The adapter's createUser receives this object, so a new user has
            // the mapped role from the first sign-in (#2690).
            Object.assign(user, access);
            return true;
          }

          // With a claim mapping the identity provider sets the role on every
          // sign-in. Without one it was set once, and Users manages it.
          await db
            .update(users)
            .set({
              ...(claimMappings?.claimKey ? access : {}),
              lastLoginAt: new Date(),
            })
            .where(
              and(eq(users.id, existing.id), eq(users.tenantId, tenantId)),
            );

          return true;
        },

        async jwt({ token, user, account }) {
          if (user) {
            token.id = user.id;
            token.role = user.role;
            token.sso = account?.provider.startsWith("sso-") ?? false;
            token.canWrite = (user as { canWrite?: boolean }).canWrite ?? true;
            token.forcePasswordChange =
              !token.sso &&
              ((user as { forcePasswordChange?: boolean })
                .forcePasswordChange ??
                false);
            token.tenantId =
              (user as { tenantId?: string }).tenantId ?? resolveTenantId();
          }
          // The session's own id, which sign-out revokes (#2138).
          token.sid ??= randomId();
          // Its sign-in time, kept through every re-sign, which re-stamps iat
          // (#2160). A token from before #2160 is dated once by its iat.
          token.authTime ??= token.iat ? token.iat * 1000 : Date.now();
          // Re-fetch role and canWrite on every token refresh so DB changes propagate to active sessions.
          if (token.id) {
            try {
              const [dbUser] = await db
                .select({
                  role: users.role,
                  canWrite: users.canWrite,
                  disabledAt: users.disabledAt,
                  forcePasswordChange: users.forcePasswordChange,
                  name: users.name,
                  tenantId: users.tenantId,
                  passwordChangedAt: users.passwordChangedAt,
                  revokedSid: revokedSessions.sid,
                })
                .from(users)
                .leftJoin(
                  revokedSessions,
                  and(
                    eq(revokedSessions.tenantId, token.tenantId as string),
                    eq(revokedSessions.sid, token.sid),
                  ),
                )
                .where(
                  and(
                    eq(users.id, token.id as string),
                    eq(users.tenantId, token.tenantId as string),
                  ),
                )
                .limit(1);
              // User deleted, disabled or signed out — invalidate token.
              if (!dbUser || dbUser.disabledAt || dbUser.revokedSid) {
                return null;
              }
              // A password change ends every session signed in before it; the
              // 30 s grace keeps the one that made the change (#2160).
              if (
                (dbUser.passwordChangedAt?.getTime() ?? 0) >
                token.authTime + 30_000
              ) {
                return null;
              }
              token.role = dbUser.role;
              token.canWrite = dbUser.canWrite;
              // An SSO user may have no password to change (#2690).
              token.forcePasswordChange =
                !token.sso && dbUser.forcePasswordChange;
              token.name = dbUser.name;
              token.tenantId = dbUser.tenantId;
            } catch {
              // The lookup is the revocation check, so a sign-in it could not
              // check is refused (#2004). An existing session keeps its token:
              // every data route fails while the database does, and the next
              // call re-checks once it is back, so a blip on the session poll
              // does not sign anyone out mid-edit.
              if (user) return null;
            }
          }
          return token;
        },

        session({ session, token }) {
          if (session.user && token.id) {
            session.user.id = token.id as string;
            session.user.name = token.name as string;
            session.user.role = token.role;
            session.user.canWrite = (token.canWrite as boolean) ?? true;
            session.user.forcePasswordChange =
              (token.forcePasswordChange as boolean) ?? false;
            session.user.tenantId = token.tenantId ?? resolveTenantId();
          }
          return session;
        },
      },
      logger: {
        // Auth.js's own logger prints the cause's stack to the console, past
        // the redactor: a failed lookup at sign-in showed its e-mail (#2862).
        error(error) {
          const cause = error.cause as Record<string, unknown> | undefined;
          // The identity provider's reason, by name: the rest of the cause can
          // hold token claims or the driver's `detail`. Scrubbed as
          // `err.message` is, then capped, so a cut cannot unmask a password.
          // A secret a provider writes into its own prose is not recognisable.
          const text = (v: unknown) => {
            if (typeof v !== "string") return undefined;
            const safe = redactString(v);
            return (LOG_ANONYMIZE ? scrubQuotedValues(safe) : safe).slice(
              0,
              500,
            );
          };
          const authError = (error as { type?: string }).type ?? error.name;
          // A wrong password or a stale cookie is not a server error.
          const level = ["CredentialsSignin", "JWTSessionError"].includes(
            authError,
          )
            ? "warn"
            : "error";
          authLogger[level](
            {
              event: "auth_error",
              authError,
              provider: cause?.provider,
              providerError: text(cause?.error),
              providerErrorDescription: text(cause?.error_description),
              err: cause?.err ?? error,
            },
            "auth_error",
          );
        },
      },
      events: {
        async signOut(message) {
          // NextAuth v5 signOut payload carries the token or session depending
          // on the strategy. JWT strategy (what we use) includes a `token` key.
          const token =
            message && "token" in message ? message.token : undefined;
          const userId =
            token && typeof token.id === "string" ? token.id : undefined;
          authLogger.info({ event: "sign_out", userId }, "sign_out");
          await revokeSession(token);
        },
      },
    };
  },
);

export const { GET, POST } = handlers;
