"use client";

import { useState, useSyncExternalStore } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Input,
  Alert,
  AlertDescription,
  Button,
  LoadingButton,
  PasswordInput,
  Field,
} from "@neoboard/components";
import { PRODUCT_PITCH } from "@/lib/branding";
import { AuthCard } from "../auth-card";
import { withBase } from "@/lib/base-path";

/** Hydration probe helpers — module scope so the refs stay stable (#1272). */
const subscribeNoop = () => () => {};
const getHydratedSnapshot = () => true;
const getServerSnapshot = () => false;

interface LoginFormProps {
  readonly callbackUrl: string;
  /** Shown after a voluntary password change redirects here (#1035). */
  readonly passwordChanged: boolean;
  readonly registrationEnabled: boolean;
  /** `signIn()` ids, in button order; none in the community edition (#2690). */
  readonly ssoProviders: readonly { id: string; name: string }[];
  /** Hides the password form behind a link for the break-glass admin. */
  readonly enforceSso: boolean;
  /** Why a single sign-on was refused; fixed text from the page. */
  readonly ssoError?: string;
}

/**
 * Everything arrives as props from the server page, so the server HTML is
 * the final layout: no useSearchParams bailout, no client fetch (#2169).
 */
export function LoginForm({
  callbackUrl,
  passwordChanged,
  registrationEnabled,
  ssoProviders,
  enforceSso,
  ssoError,
}: LoginFormProps) {
  const router = useRouter();
  // Seeded with the SSO refusal, so the next attempt clears it.
  const [error, setError] = useState(ssoError ?? "");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(!enforceSso);
  // Until React attaches onSubmit, a click runs the browser's NATIVE form
  // submit — a GET that puts email and password in the URL, and therefore in
  // history and access logs. Gate the button on hydration so that is
  // unreachable, and expose the state so callers can wait for interactivity
  // instead of clicking blind and retrying (#1272).
  // useSyncExternalStore is the idiomatic hydration probe: the server
  // snapshot is false, the client snapshot is true, and React swaps them
  // when hydration completes. No setState-in-effect, no cascading render.
  const hydrated = useSyncExternalStore(
    subscribeNoop,
    getHydratedSnapshot,
    getServerSnapshot,
  );

  async function handleSso(providerId: string) {
    setError("");
    try {
      await signIn(providerId, { redirectTo: withBase(callbackUrl) });
    } catch {
      setError("Unable to reach server. Please check your connection.");
    }
  }

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError("");

    const formData = new FormData(e.currentTarget);
    try {
      const result = await signIn("credentials", {
        email: formData.get("email"),
        password: formData.get("password"),
        redirect: false,
      });

      if (result?.error) {
        setError("Invalid email or password");
        setLoading(false);
      } else if (result) {
        router.push(callbackUrl);
      } else {
        // Nothing returned → server unreachable
        setError("Unable to sign in. Please try again.");
        setLoading(false);
      }
    } catch {
      // Network error or server unreachable
      setError("Unable to reach server. Please check your connection.");
      setLoading(false);
    }
  }

  return (
    <AuthCard
      title="Sign in to your account"
      lead={PRODUCT_PITCH}
      footer={
        registrationEnabled && (
          <>
            No account yet?{" "}
            <Link href="/signup" className="text-foreground underline">
              Sign up
            </Link>
          </>
        )
      }
    >
      {passwordChanged && !error && (
        <Alert>
          <AlertDescription>
            Password changed. Please sign in with your new password.
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {ssoProviders.length > 0 && (
        <div className="space-y-2">
          {ssoProviders.map((provider) => (
            <Button
              key={provider.id}
              type="button"
              variant="secondary"
              className="w-full"
              disabled={!hydrated}
              onClick={() => void handleSso(provider.id)}
            >
              Sign in with {provider.name}
            </Button>
          ))}
        </div>
      )}
      {ssoProviders.length > 0 && showPassword && (
        <div className="flex items-center gap-3 text-[13px] text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          <span>or with email</span>
          <span className="h-px flex-1 bg-border" />
        </div>
      )}

      {showPassword ? (
        <form
          onSubmit={handleSubmit}
          className="space-y-4"
          data-hydrated={hydrated ? "true" : "false"}
        >
          <Field label="Email" id="email">
            <Input
              name="email"
              type="email"
              autoComplete="email"
              // Mounted by the "with a password" link, which then vanishes.
              autoFocus={enforceSso}
              required
              placeholder="you@example.com"
            />
          </Field>

          <Field label="Password" id="password">
            <PasswordInput
              name="password"
              autoComplete="current-password"
              required
              minLength={6}
            />
          </Field>

          <LoadingButton
            type="submit"
            loading={loading}
            loadingText="Signing in..."
            className="w-full"
            disabled={!hydrated}
          >
            Sign in
          </LoadingButton>
        </form>
      ) : (
        <Button
          type="button"
          variant="link"
          className="w-full"
          disabled={!hydrated}
          onClick={() => setShowPassword(true)}
        >
          Sign in with a password
        </Button>
      )}
    </AuthCard>
  );
}
