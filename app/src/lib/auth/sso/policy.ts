import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { ssoProviders } from "@/lib/db/schema";
import { normalizeEmail } from "@/lib/auth/email-schema";
import { hasFeature } from "@/lib/features/registry";
import { authLogger } from "@/lib/logger";
import { getCachedSsoProviders } from "./provider-cache";

/**
 * Enforce SSO (#2690): `OIDC_ENFORCE_SSO` or any enabled provider's Settings
 * switch. Read from the database on each call, never from the provider cache,
 * which falls back to env-only when its query fails. A failed read here
 * counts as enforced, so an outage cannot open password sign-in.
 */
export async function isSsoEnforced(tenantId: string): Promise<boolean> {
  if (!hasFeature("sso")) return false;
  if (process.env.OIDC_ENFORCE_SSO === "true") return true;
  try {
    const rows = await db
      .select({ id: ssoProviders.id })
      .from(ssoProviders)
      .where(
        and(
          eq(ssoProviders.tenantId, tenantId),
          eq(ssoProviders.enabled, true),
          eq(ssoProviders.enforceSso, true),
        ),
      )
      .limit(1);
    return rows.length > 0;
  } catch (err) {
    authLogger.error(
      { event: "sso_enforce_check_failed", err },
      "sso_enforce_check_failed",
    );
    return true;
  }
}

/** The one account that keeps password sign-in under Enforce SSO (#2690). */
export function isBreakGlassEmail(email: string): boolean {
  const admin = normalizeEmail(process.env.BOOTSTRAP_ADMIN_EMAIL ?? "");
  return admin !== "" && normalizeEmail(email) === admin;
}

/**
 * What a signed-out visitor may know: each enabled provider's `signIn()` id
 * and name, env provider first, and whether SSO is enforced.
 */
export async function getSsoLoginOptions(tenantId: string) {
  const [loaded, enforceSso] = await Promise.all([
    getCachedSsoProviders(tenantId),
    isSsoEnforced(tenantId),
  ]);
  return {
    providers: loaded.map(({ id, name }) => ({ id, name })),
    enforceSso,
  };
}
