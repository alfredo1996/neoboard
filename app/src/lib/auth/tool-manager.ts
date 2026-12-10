import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { effectiveCanManageTools } from "./can-write";
import { ForbiddenError } from "./errors";
import { requireSession } from "./session";
import { resolveApiKeyAuth } from "./api-key";

/**
 * Who may manage MCP tools (#2419): admins, and users an admin allowed with
 * "Can manage tools" who can also write. Read from the user's row on every
 * call, never from the JWT or the key's session, so removing the option takes
 * effect at once.
 */
export async function isToolManager(session: {
  userId: string;
  tenantId: string;
  role: string;
}): Promise<boolean> {
  if (session.role === "admin") return true;
  if (session.role === "reader") return false;
  const [row] = await db
    .select({ canManageTools: users.canManageTools, canWrite: users.canWrite })
    .from(users)
    .where(
      and(eq(users.id, session.userId), eq(users.tenantId, session.tenantId)),
    )
    .limit(1);
  return effectiveCanManageTools(
    session.role,
    row?.canManageTools,
    row?.canWrite,
  );
}

/**
 * The gate of every tool-management route: a signed-in browser (an API key is
 * refused, even a tool manager's) who is a tool manager.
 */
export async function requireToolManager() {
  if (await resolveApiKeyAuth()) throw new ForbiddenError();
  const session = await requireSession();
  if (!(await isToolManager(session))) throw new ForbiddenError();
  return session;
}
