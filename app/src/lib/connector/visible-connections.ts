import { and, count, eq, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { connections } from "@/lib/db/schema";
import type { UserRole } from "@/lib/db/schema";
import { getConnectionWidgetCounts } from "@/lib/db/connection-usage";

/**
 * The connections a user may see, one page, as `GET /api/connections` lists
 * them and the MCP `list_connections` tool reuses them (#1694).
 */
export async function listVisibleConnections(
  session: { userId: string; tenantId: string; role: UserRole },
  { limit, offset }: { limit: number; offset: number },
) {
  const { userId, tenantId, role } = session;
  const isAdmin = role === "admin";

  // Admin sees all connections in the tenant; non-admin sees own plus
  // tenant-wide shared ones (#901).
  const whereClause = isAdmin
    ? eq(connections.tenantId, tenantId)
    : and(
        eq(connections.tenantId, tenantId),
        or(
          eq(connections.userId, userId),
          eq(connections.visibility, "shared"),
        ),
      );

  const [{ count: total }] = await db
    .select({ count: count() })
    .from(connections)
    .where(whereClause);

  const rows = await db
    .select({
      id: connections.id,
      name: connections.name,
      type: connections.type,
      displayAddress: connections.displayAddress,
      allowPerCardDb: connections.allowPerCardDb,
      createdAt: connections.createdAt,
      updatedAt: connections.updatedAt,
      visibility: connections.visibility,
      ownerId: connections.userId,
    })
    .from(connections)
    .where(whereClause)
    .limit(limit)
    .orderBy(connections.createdAt)
    .offset(offset);

  // Expose ownership as a boolean — the UI gates edit/delete on it (#901).
  // Never leak the raw owner id to non-admins.
  // The widgets using each one (#2254): one pass for the whole page.
  const widgetCounts = await getConnectionWidgetCounts(
    rows.map((r) => r.id),
    userId,
    isAdmin,
    tenantId,
  );
  const shaped = rows.map(({ ownerId, ...rest }) => ({
    ...rest,
    isOwner: ownerId === userId,
    widgetCount: widgetCounts[rest.id] ?? 0,
  }));

  return { rows: shaped, total: Number(total) };
}
