import { areUsersEmpty } from "@/lib/auth/signup";
import { isRegistrationEnabled } from "@/lib/auth/registration";
import { isSsoEnforced } from "@/lib/auth/sso/policy";
import { resolveTenantId } from "@/lib/auth/tenant-id";
import { apiSuccess } from "@/lib/api/api-response";
import { withPublicAuthRateLimit } from "@/lib/api/with-rate-limit";

// Public route — no auth required. Returns only booleans, no user data.
// Rate-limited per IP (#819): it hits the DB on every signup-page render.
// Under Enforce SSO there is no sign-up of either kind (#2690).
export const GET = withPublicAuthRateLimit(async () => {
  const enforced = await isSsoEnforced(resolveTenantId());
  return apiSuccess({
    bootstrapRequired: !enforced && (await areUsersEmpty()),
    registrationEnabled: !enforced && isRegistrationEnabled(),
  });
});
