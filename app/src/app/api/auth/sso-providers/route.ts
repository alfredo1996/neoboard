import { apiSuccess } from "@/lib/api/api-response";
import { handleRouteError } from "@/lib/api/api-utils";
import { withPublicAuthRateLimit } from "@/lib/api/with-rate-limit";
import { getSsoLoginOptions } from "@/lib/auth/sso/policy";
import { resolveTenantId } from "@/lib/auth/tenant-id";

/**
 * Public endpoint — the enabled SSO providers' `signIn()` ids and names, env
 * provider first, and whether SSO is enforced; the login page reads the same
 * function. Empty in the community edition. No auth required (falls under the
 * /api/auth/ public prefix).
 */
// Rate-limited per IP (#819) — public, DB-hitting, unauthenticated.
export const GET = withPublicAuthRateLimit(async () => {
  try {
    const { providers, enforceSso } =
      await getSsoLoginOptions(resolveTenantId());
    return apiSuccess(providers, 200, { enforceSso });
  } catch (e) {
    return handleRouteError(e);
  }
});
