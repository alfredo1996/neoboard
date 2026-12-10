import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { mcpTools } from "@/lib/db/schema";
import { requireToolManager } from "@/lib/auth/tool-manager";
import { requireSession } from "@/lib/auth/session";
import { auditRequest } from "@/lib/audit/audit";
import { apiSuccess } from "@/lib/api/api-response";
import {
  forbidden,
  handleRouteError,
  notFound,
  readJsonBody,
  validateBody,
} from "@/lib/api/api-utils";
import {
  FieldError,
  fieldErrorResponse,
  findToolConnection,
  findToolTemplate,
  pruneParams,
  toolDescriptionSchema,
  toolParamsSchema,
} from "@/lib/mcp/tool-admin";
import { TOOL_PREFIX } from "@/lib/mcp/tool-params";

/** The tool's name is not here: renaming would break the agents calling it. */
const updateToolSchema = z.object({
  description: toolDescriptionSchema.optional(),
  connectionId: z.string().min(1).optional(),
  database: z.string().trim().max(255).nullish(),
  params: toolParamsSchema.optional(),
  enabled: z.boolean().optional(),
});

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ctx = { params: Promise<{ id: string }> };

/**
 * The tool, if it is this tenant's and its connection is one this person can
 * use: a tool manager works on tools of connections they can use (#2419).
 */
async function findManagedTool(
  session: Awaited<ReturnType<typeof requireSession>>,
  id: string,
  /** In a transaction, the row is read under the update lock. */
  tx?: Tx,
) {
  const query = (tx ?? db)
    .select()
    .from(mcpTools)
    .where(and(eq(mcpTools.id, id), eq(mcpTools.tenantId, session.tenantId)))
    .limit(1);
  const [tool] = await (tx ? query.for("update") : query);
  if (!tool) return null;
  try {
    await findToolConnection(session, tool.connectionId, null, tx);
  } catch (error) {
    if (error instanceof FieldError) return "forbidden" as const;
    throw error;
  }
  return tool;
}

type ManagedTool = typeof mcpTools.$inferSelect;
type Session = Awaited<ReturnType<typeof requireSession>>;
type UpdateInput = z.infer<typeof updateToolSchema>;

/** What the audit row calls each stored field that can change. */
const CHANGE_LABELS = {
  description: "description",
  enabled: "enabled",
  database: "database",
  connectionId: "connection",
  params: "params",
} as const;

/**
 * The row to write and the fields that really change. The template is read
 * (under a share lock) only when what a tool runs could change: a new
 * connection or database, new parameters, or a switch back on.
 */
async function planUpdate(
  tx: Tx,
  session: Session,
  tool: ManagedTool,
  input: UpdateInput,
) {
  const next = {
    description: input.description ?? tool.description,
    enabled: input.enabled ?? tool.enabled,
    database:
      input.database === undefined ? tool.database : input.database || null,
    connectionId: input.connectionId ?? tool.connectionId,
    params: input.params ?? tool.params,
  };
  const moves =
    next.connectionId !== tool.connectionId || next.database !== tool.database;
  if (moves || input.params !== undefined || (next.enabled && !tool.enabled)) {
    const template = await findToolTemplate(
      session.tenantId,
      tool.templateId,
      tx,
      true,
    );
    if (moves) {
      await findToolConnection(
        session,
        next.connectionId,
        template.connectorType,
        tx,
        next.database,
      );
    }
    next.params = pruneParams(template.query, next.params);
  }
  const keys = (
    Object.keys(CHANGE_LABELS) as (keyof typeof CHANGE_LABELS)[]
  ).filter((k) => !isDeepStrictEqual(next[k], tool[k]));
  return {
    set: Object.fromEntries(keys.map((k) => [k, next[k]])),
    changed: keys.map((k) => CHANGE_LABELS[k]),
  };
}

export async function PATCH(request: Request, { params }: Ctx) {
  try {
    await requireToolManager();
    const session = await requireSession();
    const { id } = await params;
    const parsed = validateBody(updateToolSchema, await readJsonBody(request));
    if (!parsed.success) return parsed.response;

    // Read under the lock: a concurrent change cannot slip between the row
    // this plan diffs against and the write.
    const result = await db.transaction(async (tx) => {
      const tool = await findManagedTool(session, id, tx);
      if (!tool || tool === "forbidden") return tool;
      const { set, changed } = await planUpdate(tx, session, tool, parsed.data);
      const [updated] = await tx
        .update(mcpTools)
        .set({ ...set, updatedAt: new Date() })
        .where(
          and(eq(mcpTools.id, id), eq(mcpTools.tenantId, session.tenantId)),
        )
        .returning();
      return { tool, updated, changed };
    });
    if (result === "forbidden") return forbidden();
    if (!result?.updated) return notFound("Tool not found");
    const { tool, updated, changed } = result;

    auditRequest(request, {
      tenantId: session.tenantId,
      userId: session.userId,
      action: "tool.update",
      resourceType: "tool",
      resourceId: id,
      details: { ...auditDetails(tool), changed },
    });
    return apiSuccess(updated);
  } catch (error) {
    if (error instanceof FieldError) return fieldErrorResponse(error);
    return handleRouteError(error);
  }
}

/** Who, which tool, which template, which connection: never query text or values. */
function auditDetails(tool: ManagedTool) {
  return {
    tool: `${TOOL_PREFIX}${tool.slug}`,
    templateId: tool.templateId,
    connectionId: tool.connectionId,
  };
}

export async function DELETE(request: Request, { params }: Ctx) {
  try {
    await requireToolManager();
    const session = await requireSession();
    const { id } = await params;
    const tool = await findManagedTool(session, id);
    if (!tool) return notFound("Tool not found");
    if (tool === "forbidden") return forbidden();

    await db
      .delete(mcpTools)
      .where(and(eq(mcpTools.id, id), eq(mcpTools.tenantId, session.tenantId)));

    auditRequest(request, {
      tenantId: session.tenantId,
      userId: session.userId,
      action: "tool.delete",
      resourceType: "tool",
      resourceId: id,
      details: auditDetails(tool),
    });
    return apiSuccess({ deleted: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
