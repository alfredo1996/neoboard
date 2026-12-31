import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { connections } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth/session";
import { applyConnectionMapping } from "@/lib/dashboard/dashboard-import";
import {
  readImportFile,
  insertImportedDashboard,
} from "@/lib/dashboard/import-core";
import type { DashboardLayoutV2 } from "@/lib/db/schema";
import {
  forbidden,
  badRequest,
  handleRouteError,
  readJsonBody,
} from "@/lib/api/api-utils";
import { apiSuccess } from "@/lib/api/api-response";
import { formatImportError } from "@/lib/dashboard/format-import-error";
import { auditRequest } from "@/lib/audit/audit";
import { isContentOnlyChartType } from "@/lib/widget/content-only-chart";
import { pluralWidgets } from "@/lib/widget/plural-widgets";
import {
  layoutConnectionIds,
  unusableConnectionIds,
  usableConnection,
} from "@/lib/db/connection-access";

const importRequestSchema = z.object({
  payload: z.unknown(),
  connectionMapping: z.record(z.string(), z.string()).default({}),
  // Connection keys the user explicitly chose to skip. Widgets referencing
  // a skipped key will have connectionId="" and a note is added so the user
  // knows what they need to fix manually.
  skippedConnections: z.array(z.string()).default([]),
});

// Synthesized placeholder used for NeoDash imports. NeoDash dashboards always
// pointed at one global graph database; we surface that as a single required
// mapping.
const NEODASH_PLACEHOLDER_KEY = "neodash-default";

export async function POST(request: Request) {
  try {
    const { userId, tenantId, role, canWrite } = await requireSession();

    if (!canWrite) {
      return forbidden();
    }

    const parsedBody = importRequestSchema.safeParse(
      await readJsonBody(request),
    );
    if (!parsedBody.success) {
      return badRequest(
        parsedBody.error.issues[0]?.message ?? "Invalid request body",
      );
    }
    const { payload, connectionMapping, skippedConnections } = parsedBody.data;

    const importNotes: string[] = [];
    const skipSet = new Set(skippedConnections);

    // Detect format + convert to NeoBoard envelope
    const neoDashTarget = skipSet.has(NEODASH_PLACEHOLDER_KEY)
      ? ""
      : (connectionMapping[NEODASH_PLACEHOLDER_KEY] ?? "");
    const read = readImportFile(payload, neoDashTarget);
    if (!read.ok) {
      // Name the offending field instead of a bare "Required" (#1048).
      return badRequest(formatImportError(read.error));
    }
    const { isNeoDash, file: exportData } = read;
    importNotes.push(...read.notes);
    if (isNeoDash) {
      if (skipSet.has(NEODASH_PLACEHOLDER_KEY)) {
        importNotes.push(
          "Connection was skipped — all widgets imported without a connection. " +
            "Assign one in the widget editor before they will load data.",
        );
      }
    } else {
      // `connections` indexes the file's source keys: a mapping or a skip
      // naming any other key would otherwise be dropped silently (#1999).
      const unknownKey = [
        ...Object.keys(connectionMapping),
        ...skippedConnections,
      ].find((key) => !Object.hasOwn(exportData.connections, key));
      if (unknownKey !== undefined) {
        return badRequest(
          `Connection "${unknownKey}" is not in the file's connections`,
        );
      }
    }

    // Validate mapping targets: in the caller's tenant and usable by the
    // caller (own, shared, or any for an admin), as /api/query judges (#2327).
    // Skipped-key mappings are ignored.
    const mappedIds = [
      ...new Set(
        Object.entries(connectionMapping)
          .filter(([key, value]) => !!value && !skipSet.has(key))
          .map(([, value]) => value),
      ),
    ];
    if (mappedIds.length > 0) {
      const allowed = await db
        .select({ id: connections.id, type: connections.type })
        .from(connections)
        .where(
          and(
            inArray(connections.id, mappedIds),
            usableConnection(userId, role),
            eq(connections.tenantId, tenantId),
          ),
        );
      if (allowed.length !== mappedIds.length) {
        return badRequest("Invalid connection mapping");
      }
      // A target of another connector type imports fine and fails every
      // widget on its key when it runs (#1999). A NeoDash file lists no types.
      if (!isNeoDash) {
        const typeOf = new Map(allowed.map((row) => [row.id, row.type]));
        const mismatched = Object.entries(connectionMapping).find(
          ([key, target]) =>
            !!target &&
            !skipSet.has(key) &&
            typeOf.get(target) !== exportData.connections[key]?.type,
        );
        if (mismatched) {
          return badRequest(
            `Connection "${mismatched[0]}" is mapped to a connection of another type`,
          );
        }
      }
    }

    // Apply mapping. For NeoDash, widgets already carry the resolved
    // connectionId from the converter (via defaultConnectionId). For NeoBoard,
    // the mapping rewrites widget connectionId from source-key → target id;
    // skipped keys result in connectionId="".
    const effectiveMapping: Record<string, string> = {};
    for (const [key, target] of Object.entries(connectionMapping)) {
      if (skipSet.has(key)) {
        effectiveMapping[key] = "";
      } else if (target) {
        effectiveMapping[key] = target;
      }
    }
    for (const key of skipSet) {
      if (!(key in effectiveMapping)) {
        effectiveMapping[key] = "";
      }
    }

    const mappedLayout = isNeoDash
      ? (exportData.layout as DashboardLayoutV2)
      : applyConnectionMapping(
          exportData.layout as DashboardLayoutV2,
          effectiveMapping,
        );

    // The imported dashboard is the caller's own, and an owner may run any
    // read query on the connections a dashboard names (#972). A widget id the
    // mapping did not rewrite arrives as sent, so the finished layout is
    // checked like a save (#1816).
    const unusable = await unusableConnectionIds(
      layoutConnectionIds(mappedLayout),
      { userId, tenantId, role },
    );
    if (unusable.length > 0) {
      return forbidden(
        "The dashboard uses a connection you don't have access to",
      );
    }

    // Count widgets that need a connection and don't have one.
    //
    // Content-only widgets (markdown, iframe) are excluded: dashboard-export.ts
    // writes them with connectionId:"" because they never had a connection, so
    // counting them reported work that did not exist — importing a correctly
    // mapped dashboard containing 3 text widgets claimed "3 widgets imported
    // without a connection" (#1377).
    const unassignedWidgetCount = mappedLayout.pages.reduce(
      (sum, page) =>
        sum +
        page.widgets.filter(
          (w) => !w.connectionId && !isContentOnlyChartType(w.chartType),
        ).length,
      0,
    );
    if (!isNeoDash && unassignedWidgetCount > 0) {
      importNotes.push(
        pluralWidgets(unassignedWidgetCount) +
          " imported without a connection — assign one in the widget editor before they will load data.",
      );
    }

    const { created, name } = await insertImportedDashboard(db, {
      file: exportData,
      layout: mappedLayout,
      userId,
      tenantId,
      isPublic: false,
    });

    auditRequest(request, {
      tenantId,
      userId,
      action: "dashboard.import",
      resourceType: "dashboard",
      resourceId: created.id,
      details: {
        name,
        widgetCount: mappedLayout.pages.reduce(
          (sum, page) => sum + page.widgets.length,
          0,
        ),
        source: isNeoDash ? "neodash" : "neoboard",
      },
    });

    // unassignedWidgetCount is returned, not merely described in a note, so the
    // bulk-fix offer in the UI and the count the user reads are the same number
    // by construction (#1377).
    return apiSuccess(
      { ...created, notes: importNotes, unassignedWidgetCount },
      201,
    );
  } catch (e) {
    return handleRouteError(e);
  }
}
