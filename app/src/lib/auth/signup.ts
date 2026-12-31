"use server";

import crypto from "crypto";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/lib/db";
import { authLogger } from "@/lib/logger";
import { users } from "@/lib/db/schema";
import { signupRateLimiter } from "@/lib/crypto/rate-limiter";
import { newPasswordSchema } from "@/lib/auth/password-schema";
import { emailSchema } from "@/lib/auth/email-schema";
import { resolveTenantId } from "@/lib/auth/tenant-id";
import { isRegistrationEnabled } from "@/lib/auth/registration";
import { isSsoEnforced } from "@/lib/auth/sso/policy";

const signupSchema = z.object({
  name: z.string().min(1, "Name is required"),
  email: emailSchema,
  password: newPasswordSchema,
});

export type SignupResult =
  { success: true } | { success: false; error: string };

export async function areUsersEmpty(): Promise<boolean> {
  const result = await db.select({ id: users.id }).from(users).limit(1);
  return result.length === 0;
}

export async function signup(formData: FormData): Promise<SignupResult> {
  // Everything is caught here: Next prints an error a server action throws,
  // with the values of the failed statement, e-mail and password hash
  // included (#2862).
  try {
    return await createAccount(formData);
  } catch (err) {
    authLogger.error({ event: "signup_failed", err }, "signup_failed");
    return { success: false, error: "Sign-up failed. Please try again." };
  }
}

async function createAccount(formData: FormData): Promise<SignupResult> {
  // Rate limit by IP — 10 attempts per minute
  const hdrs = await headers();
  const ip = hdrs.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const rateResult = signupRateLimiter.check(ip);
  if (!rateResult.allowed) {
    return {
      success: false,
      error: "Too many signup attempts. Please try again later.",
    };
  }

  const parsed = signupSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0].message };
  }

  const { name, email, password } = parsed.data;

  // Under Enforce SSO no password account is created, the first admin included:
  // BOOTSTRAP_ADMIN_EMAIL is the one that keeps a password (#2690).
  if (await isSsoEnforced(resolveTenantId())) {
    return {
      success: false,
      error: "Sign-up is off: this instance uses single sign-on.",
    };
  }

  // Allow bootstrap (first admin) even when registration is disabled.
  const isEmpty = await areUsersEmpty();
  if (!isEmpty && !isRegistrationEnabled()) {
    return { success: false, error: "Registration is currently disabled." };
  }
  let role: "admin" | "creator" = "creator";

  if (isEmpty) {
    const token = formData.get("bootstrapToken") as string | null;
    const expected = process.env.ADMIN_BOOTSTRAP_TOKEN;
    const tokenValid =
      token &&
      expected &&
      Buffer.byteLength(token, "utf8") ===
        Buffer.byteLength(expected, "utf8") &&
      crypto.timingSafeEqual(
        Buffer.from(token, "utf8"),
        Buffer.from(expected, "utf8"),
      );
    if (!tokenValid) {
      return {
        success: false,
        error: "Bootstrap token required to create the first admin account.",
      };
    }
    role = "admin";
  }

  const passwordHash = await bcrypt.hash(password, 12);

  return db.transaction(async (tx) => {
    const tenantId = resolveTenantId();
    const existing = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email), eq(users.tenantId, tenantId)))
      .limit(1);

    if (existing.length > 0) {
      return {
        success: false as const,
        error: "An account with this email already exists",
      };
    }

    // Re-check inside the transaction to close the TOCTOU window for admin bootstrap
    if (role === "admin") {
      const anyUser = await tx.select({ id: users.id }).from(users).limit(1);
      if (anyUser.length > 0) {
        return {
          success: false as const,
          error: "Admin already bootstrapped",
        };
      }
    }

    await tx
      .insert(users)
      .values({ name, email, passwordHash, role, tenantId });
    return { success: true as const };
  });
}
