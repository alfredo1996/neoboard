import { and, eq, inArray } from "drizzle-orm";
import { TOOL_PREFIX } from "./tool-params";
import { db } from "@/lib/db";
import {
  connections,
  mcpTools,
  widgetTemplates,
  type UserRole,
} from "@/lib/db/schema";
import { usableConnection } from "@/lib/db/connection-access";
import { auditRequest } from "@/lib/audit/audit";
import { isToolManager } from "@/lib/auth/tool-manager";
import { resolveApiKeyAuth } from "@/lib/auth/api-key";

/** `saved_<slug>` names by template id, for the library's badge. */
export async function toolNamesByTemplate(
  tenantId: string,
  templateIds: string[],
): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>();
  if (templateIds.length === 0) return names;
  const rows = await db
    .select({ templateId: mcpTools.templateId, slug: mcpTools.slug })
    .from(mcpTools)
    .where(
      and(
        eq(mcpTools.tenantId, tenantId),
        inArray(mcpTools.templateId, templateIds),
      ),
    );
  for (const { templateId, slug } of rows) {
    names.set(templateId, [
      ...(names.get(templateId) ?? []),
      `${TOOL_PREFIX}${slug}`,
    ]);
  }
  return names;
}

type Tx = Pick<typeof db, "select">;

/**
 * The tools a library template backs, and whether this person may change them
 * (#2419). A template a tool uses is changed or deleted only by a tool manager
 * who can use the connection of every tool on it, in a browser: its query is
 * what an assistant runs, and `/api/tools/[id]` holds the same line. An API
 * key never passes, a manager's included. Run it in the transaction that holds
 * the template's row lock, so no tool can be attached between this read and
 * the write. Tenant from the session.
 */
export async function templateTools(
  tx: Tx,
  session: { userId: string; tenantId: string; role: UserRole },
  templateId: string,
) {
  const tools = await tx
    .select({
      id: mcpTools.id,
      slug: mcpTools.slug,
      connectionId: mcpTools.connectionId,
    })
    .from(mcpTools)
    .where(
      and(
        eq(mcpTools.tenantId, session.tenantId),
        eq(mcpTools.templateId, templateId),
      ),
    );
  if (tools.length === 0) {
    return { tools, mayChange: false, connectionTypes: [] as string[] };
  }
  const ids = [...new Set(tools.map((t) => t.connectionId))];
  const usable = (await isToolManager(session))
    ? await tx
        .select({ id: connections.id, type: connections.type })
        .from(connections)
        .where(
          and(
            eq(connections.tenantId, session.tenantId),
            inArray(connections.id, ids),
            usableConnection(session.userId, session.role),
          ),
        )
    : [];
  const mayChange =
    usable.length === ids.length && !(await resolveApiKeyAuth());
  return { tools, mayChange, connectionTypes: usable.map((c) => c.type) };
}

/** The tools on one connection, for the usage answer and the cascade audit. */
export async function toolsOfConnection(
  tenantId: string,
  connectionId: string,
) {
  return db
    .select({ id: mcpTools.id, slug: mcpTools.slug })
    .from(mcpTools)
    .where(
      and(
        eq(mcpTools.tenantId, tenantId),
        eq(mcpTools.connectionId, connectionId),
      ),
    );
}

/** One audit row per tool a change reaches: the name, never the query text. */
export function auditTools(
  request: Request,
  session: { userId: string; tenantId: string },
  tools: { id: string; slug: string }[],
  action: "tool.update" | "tool.delete",
  details: Record<string, unknown>,
) {
  for (const tool of tools) {
    auditRequest(request, {
      tenantId: session.tenantId,
      userId: session.userId,
      action,
      resourceType: "tool",
      resourceId: tool.id,
      details: { tool: `${TOOL_PREFIX}${tool.slug}`, ...details },
    });
  }
}

/**
 * The tools that go when a user does: their templates' tools, by the foreign
 * key cascade. Read before the delete, for one audit row each.
 */
export async function toolsOfCreator(tenantId: string, userId: string) {
  return db
    .select({ id: mcpTools.id, slug: mcpTools.slug })
    .from(mcpTools)
    .innerJoin(widgetTemplates, eq(widgetTemplates.id, mcpTools.templateId))
    .where(
      and(
        eq(mcpTools.tenantId, tenantId),
        eq(widgetTemplates.tenantId, tenantId),
        eq(widgetTemplates.createdBy, userId),
      ),
    );
}
