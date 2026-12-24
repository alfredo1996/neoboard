import { z } from "zod";
import { and, eq, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  connections,
  dashboards,
  dashboardShares,
  users,
} from "@/lib/db/schema";
import { requireSession } from "@/lib/auth/session";
import { WIDGET_NOT_FOUND_MESSAGE } from "@/lib/api/widget-not-found";
import { runReadQuery } from "@/lib/query/run-read-query";
import { computeResultId } from "@/lib/query/query-hash";
import {
  validateBody,
  forbidden,
  notFound,
  handleRouteError,
  readJsonBody,
} from "@/lib/api/api-utils";
import { apiSuccess } from "@/lib/api/api-response";
import { layoutsAllowQuery } from "@/lib/query/dashboard-query-binding";
import { usableConnection } from "@/lib/db/connection-access";
import { recordCancellation } from "@/lib/metrics";
import {
  savedQueryRefSchema,
  savedQueryText,
  findSavedWidget,
  type SavedQueryRef,
} from "@/lib/query/saved-query-ref";
import type { UserRole } from "@/lib/db/schema";
import { resolveDashboardAccess } from "@/lib/dashboard/access";
import { logRoute } from "@/lib/api/log-route";
import type { QueryPriority } from "@/lib/query/scheduler";

/**
 * Parse the `x-query-priority` header into a valid priority tier.
 * Invalid or missing values default to P2 (load) so the request
 * behaves like a dashboard page load under the scheduler.
 */
function readPriorityHeader(raw: string | null): QueryPriority {
  if (raw === "1" || raw === "2" || raw === "3") {
    return Number.parseInt(raw, 10) as QueryPriority;
  }
  return 2;
}

const querySchema = z
  .object({
    connectionId: z.string().min(1),
    /** The query text, or `ref` for a saved widget's query, never both (#2477). */
    query: z.string().min(1).optional(),
    ref: savedQueryRefSchema.optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    /** Optional defense-in-depth field: when provided, must match the session tenant. */
    tenantId: z.string().optional(),
    /** Per-card database override — used when the connection allows per-card DB selection. */
    database: z.string().optional(),
    /**
     * Fewer rows than the connection allows, for this run only (#1896; the
     * editor preview asks for 25). `executeQuery` clamps it to the connection's
     * `maxRows`, so it can lower the cap and never raise it.
     */
    rowLimit: z.number().int().positive().optional(),
  })
  .refine((b) => (b.query === undefined) !== (b.ref === undefined), {
    message: "Send either query or ref",
  });

export async function POST(request: Request) {
  return logRoute(request, "query", () => handleReadQuery(request));
}

async function handleReadQuery(request: Request): Promise<Response> {
  let connectorType: string | undefined;
  try {
    const {
      userId,
      tenantId: sessionTenantId,
      role,
      canWrite,
    } = await requireSession();
    const requestId = request.headers.get("x-request-id") ?? undefined;
    const priority = readPriorityHeader(
      request.headers.get("x-query-priority"),
    );
    const body = await readJsonBody(request, { gzip: true });
    const validation = validateBody(querySchema, body);
    if (!validation.success) return validation.response;

    const {
      connectionId,
      params,
      tenantId: bodyTenantId,
      rowLimit: requestedRowLimit,
      ref,
    } = validation.data;
    let query = validation.data.query ?? "";
    let databaseOverride = validation.data.database;

    // Defense-in-depth: if the caller explicitly passes a tenantId,
    // assert it matches the session to catch misconfigured clients early.
    if (bodyTenantId && bodyTenantId !== sessionTenantId) {
      return forbidden("Tenant mismatch");
    }

    // A reader runs saved queries only: they name a widget, and send no text,
    // not even one that matches a saved query (#1794).
    if (role === "reader" && !ref) {
      return forbidden(
        "Readers can only run the queries saved on dashboards they can open.",
      );
    }

    // A saved widget's query by reference (#2477): the server loads the text
    // from the saved dashboard, which the caller must be able to open, on the
    // widget's saved connection and database. That is what the view-level
    // binding below grants for the same text; the request chooses neither.
    if (ref) {
      const saved = await resolveSavedQuery(ref, connectionId, {
        userId,
        tenantId: sessionTenantId,
        role,
      });
      if (!saved) return notFound(WIDGET_NOT_FOUND_MESSAGE);
      query = saved.query;
      databaseOverride = saved.database;
    }

    // 1. Direct access: the caller owns the connection, it is shared with the
    //    tenant (#901, the 'admin provisions, all use' model), or the caller
    //    is an admin. The rule every dashboard write checks (#1816).
    let [connection] = await db
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.id, connectionId),
          eq(connections.tenantId, sessionTenantId),
          ref ? undefined : usableConnection(userId, role),
        ),
      )
      .limit(1);

    // 2. Dashboard-access fallback: user owns or has a share for a dashboard
    //    that references this connectionId in its layout. View-level access
    //    (public dashboards, viewer shares) is BOUND to the queries the
    //    dashboard actually contains (#972), each on its widget's connection
    //    and saved database (#1822) — otherwise sharing a dashboard would
    //    share arbitrary read access to its entire connection.
    //    Edit-level access (dashboard owner, editor share) is unbound:
    //    authoring widgets requires running novel queries. It holds only while
    //    the caller may write and the dashboard's owner can use the connection
    //    (#1816).
    if (!connection && !ref) {
      const access = await dashboardAccessToConnection(
        userId,
        connectionId,
        sessionTenantId,
        canWrite,
      );
      if (access.level !== "none") {
        if (
          access.level === "view" &&
          !layoutsAllowQuery(access.layouts, {
            connectionId,
            query,
            database: databaseOverride,
          })
        ) {
          return forbidden(
            "Query is not part of any dashboard shared with you",
          );
        }
        [connection] = await db
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.id, connectionId),
              eq(connections.tenantId, sessionTenantId),
            ),
          )
          .limit(1);
      }
    }

    if (!connection) {
      return notFound("Connection not found");
    }
    connectorType = connection.type;

    const result = await runReadQuery({
      connection,
      userId,
      tenantId: sessionTenantId,
      query,
      params,
      database: databaseOverride,
      rowLimit: requestedRowLimit,
      priority,
      requestId,
      signal: request.signal,
    });
    const { serverDurationMs, schedulerWaitMs } = result;

    // Truncation is enforced at the driver level (see
    // lib/query/query-executor.ts — it spreads `rowLimit` onto the connector
    // config and each connector slices at that value before calling
    // onSuccess). The executor captures the `COMPLETE_TRUNCATED` signal via
    // its setStatus handler and returns { truncated, rowLimit } alongside
    // the data, so the route just forwards those fields to the client for
    // the widget banner.
    const { data, truncated, rowLimit, database } = result;

    // Deterministic query hash: same connection + database + trimmed query
    // + params + effective row limit → same resultId. Clients use it to keep
    // state (e.g. graph exploration) across re-runs of the same query; it is
    // not a cache key (see computeResultId). The row limit is in it because the
    // editor preview runs the card's exact query text at 25 rows (#1896), the
    // database because a card can switch databases on one connection (#1964).
    const resultId = computeResultId(
      connectionId,
      query,
      params,
      rowLimit,
      typeof database === "string" ? database : undefined,
    );

    return apiSuccess({ data }, 200, {
      resultId,
      // Which connector ran it, so the graph chart can ask that connector how
      // to expand a node, on a connection the caller may not list (#2061).
      connectorType: connection.type,
      serverDurationMs,
      schedulerWaitMs,
      rowLimit,
      ...(truncated ? { truncated: true } : {}),
    });
  } catch (error) {
    // Nobody is listening: the cancel's own failure is not a server error (#2444).
    if (request.signal?.aborted) {
      if (connectorType) recordCancellation(connectorType);
      return new Response(null, { status: 499 });
    }
    return handleRouteError(error, "Query execution failed", {
      callerStatement: true,
    });
  }
}

/**
 * Check if the user owns or has been shared a dashboard whose layout
 * references the given connectionId. This grants query-execution access
 * only — no credential exposure or connection editing.
 */
type DashboardConnectionAccess =
  { level: "none" } | { level: "edit" } | { level: "view"; layouts: unknown[] };

/**
 * What claim does this user have on the connection via dashboards that
 * reference it? "edit" grants unbound query access; "view" grants access bound
 * to the referencing dashboards' own queries (#972). Admins never reach this
 * fallback — they match the tenant-wide path above.
 *
 * "edit" comes from a dashboard the caller owns or holds an editor share on,
 * and only while the caller may write and the dashboard's owner can use the
 * connection directly today: owns it, or is an admin (a shared connection took
 * the fast path above). Anything else is "view". So a connection made private
 * again, an owner who lost the admin role, or an admin's write onto someone
 * else's dashboard grants no new queries (#1816). The save route keeps a bound
 * writer from adding queries to such a layout, since the binding reads it.
 */
async function dashboardAccessToConnection(
  userId: string,
  connectionId: string,
  tenantId: string,
  canWrite: boolean,
): Promise<DashboardConnectionAccess> {
  const rows = await db
    .select({
      layoutJson: dashboards.layoutJson,
      ownerId: dashboards.userId,
      shareRole: dashboardShares.role,
      connectionOwnerId: connections.userId,
      ownerRole: users.role,
    })
    .from(dashboards)
    .leftJoin(
      dashboardShares,
      and(
        eq(dashboardShares.dashboardId, dashboards.id),
        eq(dashboardShares.userId, userId),
        eq(dashboardShares.tenantId, tenantId),
      ),
    )
    .leftJoin(
      connections,
      and(eq(connections.id, connectionId), eq(connections.tenantId, tenantId)),
    )
    .leftJoin(
      users,
      and(eq(users.id, dashboards.userId), eq(users.tenantId, tenantId)),
    )
    .where(
      and(
        eq(dashboards.tenantId, tenantId),
        or(
          eq(dashboards.userId, userId),
          sql`${dashboardShares.id} IS NOT NULL`,
          eq(dashboards.isPublic, true),
        ),
        sql`EXISTS (
          SELECT 1 FROM jsonb_array_elements(${dashboards.layoutJson}->'pages') AS page,
          jsonb_array_elements(page->'widgets') AS widget
          WHERE widget->>'connectionId' = ${connectionId}
        )`,
      ),
    );
  if (rows.length === 0) return { level: "none" };
  const authors = rows.some(
    (r) =>
      (r.ownerId === userId || r.shareRole === "editor") &&
      (r.connectionOwnerId === r.ownerId || r.ownerRole === "admin"),
  );
  if (canWrite && authors) return { level: "edit" };
  return { level: "view", layouts: rows.map((r) => r.layoutJson) };
}

/** The saved query a reference names, or undefined for every refusal (#2477). */
async function resolveSavedQuery(
  ref: SavedQueryRef,
  connectionId: string,
  caller: { userId: string; tenantId: string; role: UserRole },
): Promise<{ query: string; database?: string } | undefined> {
  const access = await resolveDashboardAccess({
    dashboardId: ref.dashboardId,
    userId: caller.userId,
    tenantId: caller.tenantId,
    userRole: caller.role,
    required: "viewer",
  });
  const widget =
    access &&
    findSavedWidget(access.dashboard.layoutJson, ref.widgetId, connectionId);
  const query = widget && savedQueryText(widget, ref.seed);
  if (!widget || !query) return undefined;
  return { query, database: widget.database || undefined };
}
