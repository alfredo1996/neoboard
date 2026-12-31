import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { getConnector } from "@neoboard/connection";
import { db } from "@/lib/db";
import { connections } from "@/lib/db/schema";
import type { UserRole } from "@/lib/db/schema";
import { usableConnection } from "@/lib/db/connection-access";
import { auditRequest } from "@/lib/audit/audit";
import { sanitizeErrorMessage } from "@/lib/api/api-utils";
import { apiLogger } from "@/lib/logger";
import { isFailedStatement } from "@/lib/log-redact";
import { classificationOf } from "@/lib/connector/connection-error-classifier";
import { listDashboards } from "@/lib/dashboard/list-dashboards";
import { listVisibleConnections } from "@/lib/connector/visible-connections";
import {
  getGroundingModel,
  GroundingStructureUnavailableError,
} from "@/lib/ontology/grounding";
import { runReadQuery } from "@/lib/query/run-read-query";
import { isQueueRejected, isQueueTimeout } from "@/lib/query/scheduler";
import pkg from "../../../package.json";

/** What the key resolved to: the only source of tenant and user (#1694). */
export interface McpSession {
  userId: string;
  tenantId: string;
  role: UserRole;
  canWrite: boolean;
}

/** Rows `run_query` returns when the agent names no `limit`. */
const DEFAULT_ROW_LIMIT = 100;
/** `list_connections` is one page: a tenant rarely has more (same cap as REST). */
const CONNECTION_PAGE = 1000;
const NOT_FOUND = "Connection not found";
/** Connection ids are UUIDs; the bound keeps agent-chosen text out of the audit row. */
const connectionIdSchema = z.string().min(1).max(64);

/** An error whose message is meant for the agent as it stands. */
class ToolError extends Error {}

export interface Outcome {
  value: unknown;
  rowCount?: number;
}

/** What the agent is told to retry or fix: not the server's to log as a fault. */
function isExpected(error: unknown): boolean {
  if (
    error instanceof ToolError ||
    isQueueRejected(error) ||
    isQueueTimeout(error) ||
    error instanceof GroundingStructureUnavailableError
  ) {
    return true;
  }
  // The caller's own statement at fault (a typo, a refused write): the
  // query's `query_failed` record already carries it.
  const c = classificationOf(error);
  return c?.statementFault === true || c?.blockedWrite === true;
}

function messageOf(error: unknown, connectionId?: string): string {
  if (error instanceof ToolError) return error.message;
  if (isQueueRejected(error) || isQueueTimeout(error)) {
    return "The server is busy, try again";
  }
  if (error instanceof GroundingStructureUnavailableError) {
    return `The structure of connection ${connectionId} cannot be read`;
  }
  // The app's own database: its message holds the parameters (#2862).
  if (isFailedStatement(error)) return "Tool call failed";
  const raw = error instanceof Error ? error.message : "Query failed";
  return sanitizeErrorMessage(raw, "Tool call failed");
}

/**
 * Run one tool call and write its audit row: tool, connection id, row count,
 * outcome. Never the query text or its parameters (owner, 2026-12-09).
 */
export async function audited(
  request: Request,
  session: McpSession,
  tool: string,
  connectionId: string | undefined,
  fn: () => Promise<Outcome>,
): Promise<CallToolResult> {
  const entry = {
    tenantId: session.tenantId,
    userId: session.userId,
    action: "mcp.tool.call" as const,
    ...(connectionId
      ? { resourceType: "connection", resourceId: connectionId }
      : {}),
  };
  try {
    const { value, rowCount } = await fn();
    auditRequest(request, {
      ...entry,
      details: {
        tool,
        ...(rowCount === undefined ? {} : { rowCount }),
        outcome: "ok",
      },
    });
    return { content: [{ type: "text", text: JSON.stringify(value) }] };
  } catch (error) {
    auditRequest(request, { ...entry, details: { tool, outcome: "error" } });
    if (!isExpected(error)) {
      // Like the REST routes' `api_error`: the error and the request, never the
      // arguments (the query text, its parameters) or the key.
      apiLogger.error(
        {
          event: "mcp_tool_error",
          tool,
          requestId: request.headers.get("x-request-id") ?? undefined,
          err: error instanceof Error ? error : String(error),
        },
        "mcp_tool_error",
      );
    }
    return {
      isError: true,
      content: [{ type: "text", text: messageOf(error, connectionId) }],
    };
  }
}

/**
 * What a read tool answers: the rows, their count and whether the cap cut
 * them. Shared by `run_query` and the saved tools (#2419), so their answers
 * have one shape. A connector may answer with something that is not a list; it
 * goes back as it came, and only a list has a row count.
 */
export function rowsOutcome(result: {
  data: unknown;
  truncated?: boolean;
}): Outcome {
  const { data } = result;
  const rowCount = Array.isArray(data) ? data.length : undefined;
  return {
    value: {
      rows: data,
      ...(rowCount === undefined ? {} : { rowCount }),
      truncated: result.truncated === true,
    },
    rowCount,
  };
}

/** The direct rule of `POST /api/query`: same tenant, and usable by the caller. */
async function findUsableConnection(session: McpSession, id: string) {
  const [connection] = await db
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.id, id),
        eq(connections.tenantId, session.tenantId),
        usableConnection(session.userId, session.role),
      ),
    )
    .limit(1);
  if (!connection) throw new ToolError(NOT_FOUND);
  return connection;
}

/**
 * The five read-only tools, bound to the caller the key resolved to. There is
 * no write tool: a key carries its user's full role (#909 adds scopes). A
 * reader gets no `run_query`: unregistered, so a call by name answers "not
 * found" (#1794).
 */
export function createMcpServer(
  session: McpSession,
  request: Request,
): McpServer {
  const server = new McpServer({ name: "neoboard", version: pkg.version });
  const readOnly = { readOnlyHint: true };
  const runsText = session.role !== "reader";

  server.registerTool(
    "ping",
    {
      description: "Check the key works; returns the app version.",
      annotations: readOnly,
    },
    () =>
      audited(request, session, "ping", undefined, async () => ({
        value: { ok: true, version: pkg.version },
      })),
  );

  server.registerTool(
    "list_dashboards",
    {
      description: "List the dashboards you can open, newest first.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).default(50),
        page: z.number().int().min(1).default(1),
      },
      annotations: readOnly,
    },
    ({ limit, page }) =>
      audited(request, session, "list_dashboards", undefined, async () => {
        const { rows, total } = await listDashboards(session, {
          limit,
          offset: (page - 1) * limit,
        });
        return {
          value: {
            dashboards: rows.map((d) => ({
              id: d.id,
              name: d.name,
              description: d.description,
              tags: d.tags,
              updatedAt: d.updatedAt,
              pageCount: d.pageCount,
              widgetCount: d.widgetCount,
            })),
            total,
            page,
            limit,
          },
        };
      }),
  );

  server.registerTool(
    "list_connections",
    {
      description:
        "List the connections you can query: id, name, type and query language.",
      annotations: readOnly,
    },
    () =>
      audited(request, session, "list_connections", undefined, async () => {
        const { rows, total } = await listVisibleConnections(session, {
          limit: CONNECTION_PAGE,
          offset: 0,
        });
        return {
          value: {
            connections: rows.map((c) => ({
              id: c.id,
              name: c.name,
              type: c.type,
              queryLanguage: getConnector(c.type)?.queryLanguage ?? "",
            })),
            total,
          },
        };
      }),
  );

  server.registerTool(
    "get_schema",
    {
      description:
        "A connection's model: its entities, properties, joins and the concepts that span connections. It describes the connection's default database" +
        (runsText
          ? "; run_query's `database` may name another, whose names it does not list."
          : "."),
      inputSchema: { connectionId: connectionIdSchema },
      annotations: readOnly,
    },
    ({ connectionId }) =>
      audited(request, session, "get_schema", connectionId, async () => {
        const model = await getGroundingModel(session, connectionId);
        if (!model) throw new ToolError(NOT_FOUND);
        // #2686: say which database the names belong to.
        return {
          value: { ...model, scope: "default database" },
        };
      }),
  );

  if (runsText) {
    server.registerTool(
      "run_query",
      {
        description:
          "Run a read-only query on a connection, in the connection's own query language. Writes are refused by the database.",
        inputSchema: {
          connectionId: connectionIdSchema,
          query: z.string().min(1),
          params: z.record(z.string(), z.unknown()).optional(),
          database: z.string().optional(),
          limit: z.number().int().positive().default(DEFAULT_ROW_LIMIT),
        },
        annotations: readOnly,
      },
      ({ connectionId, query, params, database, limit }) =>
        audited(request, session, "run_query", connectionId, async () => {
          const connection = await findUsableConnection(session, connectionId);
          const result = await runReadQuery({
            connection,
            userId: session.userId,
            tenantId: session.tenantId,
            query,
            params,
            database,
            rowLimit: limit,
            // Interactive tiers are for people at a screen; an agent loads.
            priority: 2,
            requestId: request.headers.get("x-request-id") ?? undefined,
            signal: request.signal,
          });
          return rowsOutcome(result);
        }),
    );
  }

  return server;
}
