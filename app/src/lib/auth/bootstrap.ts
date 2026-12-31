import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { authLogger } from "@/lib/logger";
import { randomId } from "@/lib/random-id";
import { resolveTenantId } from "@/lib/auth/tenant-id";
import { normalizeEmail } from "@/lib/auth/email-schema";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What else the first start writes, in the admin's transaction (#2692). */
export type AdminStep = (
  tx: Tx,
  owner: { userId: string; tenantId: string },
) => Promise<void>;

/**
 * Creates the first admin user if the users table is empty.
 * Runs inside a serializable transaction to prevent TOCTOU races on
 * concurrent replicas.
 *
 * Safe to call on every startup — once any user exists it is a no-op.
 *
 * `prepare` runs only on an empty database, before anything is written; the
 * step it returns runs in the same transaction, so the admin and what it
 * creates exist together or not at all.
 */
export async function bootstrapAdmin(
  { email, password }: { email: string; password: string },
  prepare?: () => Promise<AdminStep | undefined>,
) {
  if (
    password.length < 8 ||
    !/[a-zA-Z]/.test(password) ||
    !/[0-9]/.test(password)
  ) {
    throw new Error(
      "BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters with at least one letter and one number",
    );
  }

  let created = false;
  await db.transaction(
    async (tx) => {
      const existing = await tx.select({ id: users.id }).from(users).limit(1);

      if (existing.length > 0) {
        // Already bootstrapped — nothing to do
        return;
      }

      const step = await prepare?.();
      const passwordHash = await bcrypt.hash(password, 12);

      const tenantId = resolveTenantId();
      // Set here, not read back: the step needs the id.
      const userId = randomId();
      await tx.insert(users).values({
        id: userId,
        name: "Admin",
        // Stored normalized like every other write path (#2001).
        email: normalizeEmail(email),
        passwordHash,
        role: "admin",
        tenantId,
      });

      await step?.(tx, { userId, tenantId });
      created = true;
    },
    { isolationLevel: "serializable" },
  );

  // After the commit, so a rolled-back first start never logs a success.
  if (created) {
    authLogger.info(
      { event: "admin_bootstrap_succeeded" },
      "admin_bootstrap_succeeded",
    );
  }
}
