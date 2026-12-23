import { createHash } from "node:crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { connections } from "@/lib/db/schema";
import type { DashboardWidget } from "@/lib/db/schema";
import { findSavedWidget } from "@/lib/query/saved-query-ref";
import { requireSession } from "@/lib/auth/session";
import { WIDGET_NOT_FOUND_MESSAGE } from "@/lib/api/widget-not-found";
import { resolveDashboardAccess } from "@/lib/dashboard/access";
import { decryptJson } from "@/lib/crypto/crypto";
import {
  executeQuery,
  toConnectorAccessMode,
} from "@/lib/query/query-executor";
import type { ConnectionCredentials } from "@/lib/query/query-executor";
import { runPipeline } from "@/lib/query/pipeline";
import type { QueryContext } from "@/lib/query/pipeline-types";
import { formParamNames, type FormFieldDef } from "@/lib/widget/form-field-def";
import {
  validateBody,
  forbidden,
  notFound,
  handleRouteError,
  readJsonBody,
  RequestBodyError,
} from "@/lib/api/api-utils";
import { apiError, apiSuccess } from "@/lib/api/api-response";
import { getConnector } from "@neoboard/connection";
import { describeWriteError } from "@/lib/api/db-error-message";
import { classificationOf } from "@/lib/connector/connection-error-classifier";
import { logRoute } from "@/lib/api/log-route";
import { apiLogger } from "@/lib/logger";

const writeQuerySchema = z.object({
  connectionId: z.string().min(1),
  /** Required for a write that is not a saved form's: a form runs its saved
   *  text, so its submit sends none (#2486). */
  query: z.string().min(1).optional(),
  /** SHA-256 hex of the query text the page shows. A form submit sends this
   *  instead of the text, so a long query stays under a proxy's body cap
   *  (#2486). */
  queryHash: z.string().min(1).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  /** Widget ID — the stored widget is checked, and its saved database used. */
  widgetId: z.string().min(1).optional(),
  /** Dashboard ID — required alongside widgetId for lookup. */
  dashboardId: z.string().min(1).optional(),
});

export async function POST(request: Request) {
  return logRoute(request, "query-write", () => handleWriteQuery(request));
}

/** The submitted values of a saved form's own fields; any other is dropped. */
function formParams(
  form: DashboardWidget,
  params: Record<string, unknown> = {},
): Record<string, unknown> {
  const fields = form.settings?.formFields;
  const names = formParamNames(
    Array.isArray(fields) ? (fields as FormFieldDef[]) : [],
  );
  return Object.fromEntries(
    Object.entries(params).filter(([name]) => names.has(name)),
  );
}

/**
 * The route's own record of a failed write, at the level of its response
 * (#2053). A 4xx is the caller's to fix — a statement fault, a constraint
 * (#1409) — so it is a warn with the classification alone: no stack, and no
 * message, which would echo the submitted values. The query's own
 * `query_failed` record, under the same requestId, carries the driver's error.
 * A 5xx keeps the Error itself, so the logger's error policy — the fields it
 * keeps (#1934), the values LOG_ANONYMIZE scrubs (#1949) — applies.
 */
function logWriteFailure(
  error: unknown,
  status: number,
  requestId: string | undefined,
): void {
  if (status >= 500) {
    apiLogger.error(
      {
        event: "write_query_failed",
        requestId,
        err: error instanceof Error ? error : String(error),
      },
      "write_query_failed",
    );
    return;
  }
  apiLogger.warn(
    {
      event: "write_query_failed",
      requestId,
      status,
      classification: classificationOf(error),
    },
    "write_query_failed",
  );
}

const MAY_HAVE_BEEN_SAVED_MESSAGE =
  "The write did not complete, and it may or may not have been saved. Check the data before submitting it again.";

/**
 * A connection can drop, or time run out, after the database applied a write
 * (#2803). So every connector failure may have been saved, except one whose
 * classification says nothing ran: a rejected statement, credentials, a URI,
 * or a host that cannot be reached.
 */
function mayHaveBeenSaved(error: unknown): boolean {
  const c = classificationOf(error);
  if (!c || c.statementFault || c.blockedWrite) return false;
  const type = `${c.type}`;
  if (type === "AUTHENTICATION" || type === "BAD_URI") return false;
  return type !== "NETWORK" || c.transient;
}

function formMatchesPage(
  saved: string,
  query: string | undefined,
  queryHash: string | undefined,
): boolean {
  if (!saved || (query === undefined && queryHash === undefined)) return false;
  if (query !== undefined && saved !== query) return false;
  return (
    queryHash === undefined ||
    createHash("sha256").update(saved).digest("hex") === queryHash
  );
}

async function handleWriteQuery(request: Request): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? undefined;
  try {
    const { userId, canWrite, tenantId, role } = await requireSession();

    const body = await readJsonBody(request);
    const validation = validateBody(writeQuerySchema, body);
    if (!validation.success) return validation.response;

    const { connectionId, query, queryHash, params, widgetId, dashboardId } =
      validation.data;

    // A write that names a widget must name one on a dashboard the caller can
    // open, on this connection (#1832). Viewer level, public dashboards
    // included: a form is submitted from the dashboard as it is shown, which
    // GET /api/dashboards/[id] allows. The widget's database comes from the
    // stored layout, never from the request (#1824).
    let widget: DashboardWidget | undefined;
    if (widgetId && dashboardId) {
      const access = await resolveDashboardAccess({
        dashboardId,
        userId,
        tenantId,
        userRole: role,
        required: "viewer",
      });
      widget = access
        ? findSavedWidget(access.dashboard.layoutJson, widgetId, connectionId)
        : undefined;

      // One refusal for a missing or unopenable dashboard, a missing widget or
      // one on another connection, a form with no saved query, and a form
      // whose saved text is not the text the page shows: an unsaved form, a
      // stale page, or tampering. A form submit names the text it saw, by its
      // hash or in full; one that names neither is refused (#2486).
      if (
        !widget ||
        (widget.chartType === "form" &&
          !formMatchesPage(widget.query, query, queryHash))
      ) {
        return notFound(WIDGET_NOT_FOUND_MESSAGE);
      }
    }

    // A saved form runs for everyone who can open its dashboard, whatever their
    // write permission, and runs only what it saves (#1831). Any other write
    // needs write permission and the caller's own connection.
    const form = widget?.chartType === "form" ? widget : undefined;
    if (!form && !canWrite) {
      return forbidden("Write permission required");
    }
    if (!form && query === undefined) {
      return apiError("VALIDATION_ERROR", "query is required");
    }

    // Tenant-scoped. A form's connection is the one it is saved on (matched
    // above), whoever owns it; any other write runs only on the caller's own.
    const [connection] = await db
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.id, connectionId),
          eq(connections.tenantId, tenantId),
          form ? undefined : eq(connections.userId, userId),
        ),
      )
      .limit(1);

    if (!connection) {
      return notFound("Connection not found");
    }

    // The editor offers write mode on charts only, so a saved form never
    // carries allowWrites (#1824); any other stored widget needs it.
    if (widget && !form && !widget.allowWrites) {
      return forbidden("Write mode is not enabled for this widget");
    }

    // What the CONNECTOR can do, which is a different question from what the
    // user may do (#1902). Checked for a form submit too: that path is
    // deliberately not gated by `can_write` (#1831), so a check that rode
    // along with the permission gate would let it through. Before the query
    // runs, and before the credentials are decrypted.
    // Fails CLOSED: a connector that has not declared it can write does not
    // get to, and neither does a stored connection whose connector is no
    // longer installed. Both built-ins declare `supportsWrite: true`.
    if (getConnector(connection.type)?.supportsWrite !== true) {
      return apiError(
        "VALIDATION_ERROR",
        "This connection's type does not support write queries",
      );
    }

    const credentials = decryptJson<ConnectionCredentials>(
      connection.configEncrypted,
    );

    // The widget's saved database, when its connection allows a per-card one.
    const effectiveCredentials =
      widget?.database && connection.allowPerCardDb
        ? { ...credentials, database: widget.database }
        : credentials;

    // Write queries always run at P1 — they represent explicit user
    // intent (form submit, manual write) and must not be shed under
    // load like auto-refresh reads can be.
    const metadata: Record<string, unknown> = { priority: 1 };
    if (requestId) metadata.requestId = requestId;

    const ctx: QueryContext = {
      // A form runs its saved query, binding only its own fields' values.
      query: form ? form.query : (query as string),
      params: form ? formParams(form, params) : (params ?? {}),
      connectionId,
      connectionType: connection.type,
      userId,
      tenantId,
      accessMode: "write",
      metadata,
    };

    const queryStart = performance.now();
    const result = await runPipeline(ctx, async (pipelineCtx) =>
      executeQuery(
        pipelineCtx.connectionType,
        effectiveCredentials,
        { query: pipelineCtx.query, params: pipelineCtx.params },
        // Derive from the context (this route is write) so the access mode has
        // a single source of truth rather than a hardcoded duplicate (#1044).
        { accessMode: toConnectorAccessMode(pipelineCtx.accessMode) },
      ),
    );
    const serverDurationMs = Math.round(performance.now() - queryStart);

    // The executor caps a write's returned rows like a read's, so forward its
    // signal the way POST /api/query does: rowLimit always, truncated only
    // when true (#1965).
    return apiSuccess(result.data, 200, {
      serverDurationMs,
      schedulerWaitMs: ctx.metadata.schedulerWaitMs,
      rowLimit: result.rowLimit,
      ...(result.truncated ? { truncated: true } : {}),
    });
  } catch (error) {
    // A body the route could not use is the caller's mistake, not a failed
    // write: answer it without an error-level log (#1963).
    if (error instanceof RequestBodyError) return handleRouteError(error);
    // safeMessage: write queries echo user SQL in driver errors — never leak.
    // But surface a specific, sanitized reason (constraint/column) when we can
    // recognise the driver error, so form users see "The field X is required"
    // instead of a bare "execution failed" (#1162).
    // Recognised errors are the user's to fix, so they answer 4xx, with the
    // blank column attached for the form to put on its field (#1409).
    const described = describeWriteError(error);
    let response: ReturnType<typeof apiError>;
    if (described) {
      const details = described.column
        ? { column: described.column }
        : undefined;
      response = apiError(described.code, described.message, details);
    } else {
      response = await handleRouteError(
        error,
        mayHaveBeenSaved(error)
          ? MAY_HAVE_BEEN_SAVED_MESSAGE
          : "Write query execution failed",
        { safeMessage: true, callerStatement: true },
      );
    }
    logWriteFailure(error, response.status, requestId);
    return response;
  }
}
