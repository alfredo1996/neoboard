import { isRegistrationEnabled } from "@/lib/auth/registration";
import { safeCallbackPath } from "@/lib/auth/callback-path";
import { getSsoLoginOptions } from "@/lib/auth/sso/policy";
import { resolveTenantId } from "@/lib/auth/tenant-id";
import { LoginForm } from "./login-form";

type SearchParams = Record<string, string | string[] | undefined>;

/** The first value, as URLSearchParams.get() returned it before #2169. */
const first = (value: string | string[] | undefined) => [value].flat()[0];

/** Auth.js's `?error=` codes. The query string itself is never shown. */
const SSO_ERRORS = new Map([
  [
    "AccessDenied",
    "Your account is not allowed to sign in. Contact your administrator.",
  ],
  [
    "OAuthAccountNotLinked",
    "An account with this email already exists and is not linked to this sign-in.",
  ],
  [
    "OAuthCallbackError",
    "The identity provider reported an error. Please try again.",
  ],
]);

const ssoErrorText = (code: string | undefined) =>
  code &&
  (SSO_ERRORS.get(code) ??
    // Not every other code is SSO's: CredentialsSignin lands here too.
    "Sign-in failed. Please try again or contact your administrator.");

// A server component, so the first paint is the final layout (#2169).
export default async function LoginPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParams> }>) {
  const params = await searchParams;
  const { providers, enforceSso } = await getSsoLoginOptions(resolveTenantId());
  return (
    <LoginForm
      callbackUrl={safeCallbackPath(first(params.callbackUrl))}
      passwordChanged={first(params.passwordChanged) === "1"}
      registrationEnabled={!enforceSso && isRegistrationEnabled()}
      ssoProviders={providers}
      enforceSso={enforceSso}
      // Without a provider there is no single sign-on to have failed.
      ssoError={
        providers.length > 0 ? ssoErrorText(first(params.error)) : undefined
      }
    />
  );
}
