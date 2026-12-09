import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "@/lib/db";
import { connections, mcpTools, widgetTemplates } from "@/lib/db/schema";
import { usableConnection } from "@/lib/db/connection-access";
import { runReadQuery } from "@/lib/query/run-read-query";
import { audited, rowsOutcome, type McpSession } from "./tools";
import {
  TOOL_PREFIX,
  bindArguments,
  queryParamNames,
  toolInputShape,
} from "./tool-params";

/**
 * Most saved tools one agent is offered. An agent picks a tool by name from
 * the whole list, so a long one costs every call; past this the tenant's
 * tools sort by name and the rest are not offered. Upgrade: a search tool.
 */
const MAX_SAVED_TOOLS = 200;

/**
 * The tenant's tools that are on and whose connection this key's user can use
 * (the rule of `run_query`). A tool the user cannot use is not here, so it is
 * unlisted and a call by name answers "unknown tool". Tenant and user come
 * from the key's session only.
 */
async function loadSavedTools(session: McpSession) {
  return db
    .select({
      slug: mcpTools.slug,
      description: mcpTools.description,
      database: mcpTools.database,
      params: mcpTools.params,
      templateName: widgetTemplates.name,
      query: widgetTemplates.query,
      connection: connections,
    })
    .from(mcpTools)
    .innerJoin(widgetTemplates, eq(widgetTemplates.id, mcpTools.templateId))
    .innerJoin(
      connections,
      and(
        eq(connections.id, mcpTools.connectionId),
        eq(connections.tenantId, mcpTools.tenantId),
      ),
    )
    .where(
      and(
        eq(mcpTools.tenantId, session.tenantId),
        eq(mcpTools.enabled, true),
        eq(widgetTemplates.tenantId, session.tenantId),
        eq(connections.tenantId, session.tenantId),
        usableConnection(session.userId, session.role),
      ),
    )
    .orderBy(asc(mcpTools.slug))
    .limit(MAX_SAVED_TOOLS);
}

/**
 * Register the tenant's saved tools beside the built-in five (#2419). A call
 * takes the path of `run_query` with one difference: the query text is the
 * template's, never the agent's. The arguments are bound by name, beside the
 * text; nothing here can make a tool write, because the read pipeline runs
 * every call with read access.
 */
export async function registerSavedTools(
  server: McpServer,
  session: McpSession,
  request: Request,
): Promise<void> {
  for (const tool of await loadSavedTools(session)) {
    const name = `${TOOL_PREFIX}${tool.slug}`;
    const shape = toolInputShape(queryParamNames(tool.query), tool.params);
    server.registerTool(
      name,
      {
        title: tool.templateName,
        description: tool.description,
        inputSchema: z.strictObject(shape),
        annotations: { readOnlyHint: true },
      },
      (args: Record<string, unknown>) =>
        audited(request, session, name, tool.connection.id, async () =>
          rowsOutcome(
            await runReadQuery({
              connection: tool.connection,
              userId: session.userId,
              tenantId: session.tenantId,
              query: tool.query,
              params: bindArguments(args),
              database: tool.database ?? undefined,
              rowLimit: args.limit as number,
              priority: 2,
              requestId: request.headers.get("x-request-id") ?? undefined,
              signal: request.signal,
            }),
          ),
        ),
    );
  }
}
