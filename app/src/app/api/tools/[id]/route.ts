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

type Ctx = { params: Promise<{ id: string }> };

/**
 * The tool, if it is this tenant's and its connection is one this person can
 * use: a tool manager works on tools of connections they can use (#2419).
 */
async function findManagedTool(
  session: Awaited<ReturnType<typeof requireSession>>,
  id: string,
) {
  const [tool] = await db
    .select()
    .from(mcpTools)
    .where(and(eq(mcpTools.id, id), eq(mcpTools.tenantId, session.tenantId)))
    .limit(1);
  if (!tool) return null;
  try {
    await findToolConnection(session, tool.connectionId, null);
  } catch (error) {
    if (error instanceof FieldError) return "forbidden" as const;
    throw error;
  }
  return tool;
}

export async function PATCH(request: Request, { params }: Ctx) {
  try {
    await requireToolManager();
    const session = await requireSession();
    const { id } = await params;
    const parsed = validateBody(updateToolSchema, await readJsonBody(request));
    if (!parsed.success) return parsed.response;
    const input = parsed.data;

    const tool = await findManagedTool(session, id);
    if (!tool) return notFound("Tool not found");
    if (tool === "forbidden") return forbidden();

    const set: Partial<typeof mcpTools.$inferInsert> = {
      updatedAt: new Date(),
    };
    const changed: string[] = [];
    if (input.description !== undefined) {
      set.description = input.description;
      changed.push("description");
    }
    if (input.enabled !== undefined) {
      set.enabled = input.enabled;
      changed.push("enabled");
    }
    if (input.database !== undefined) {
      set.database = input.database || null;
      changed.push("database");
    }
    if (input.connectionId !== undefined || input.params !== undefined) {
      const template = await findToolTemplate(
        session.tenantId,
        tool.templateId,
      );
      if (input.connectionId !== undefined) {
        await findToolConnection(
          session,
          input.connectionId,
          template.connectorType,
        );
        set.connectionId = input.connectionId;
        changed.push("connection");
      }
      if (input.params !== undefined) {
        set.params = pruneParams(template.query, input.params);
        changed.push("params");
      }
    }

    const [updated] = await db
      .update(mcpTools)
      .set(set)
      .where(and(eq(mcpTools.id, id), eq(mcpTools.tenantId, session.tenantId)))
      .returning();
    if (!updated) return notFound("Tool not found");

    auditRequest(request, {
      tenantId: session.tenantId,
      userId: session.userId,
      action: "tool.update",
      resourceType: "tool",
      resourceId: id,
      details: { tool: `${TOOL_PREFIX}${tool.slug}`, changed },
    });
    return apiSuccess(updated);
  } catch (error) {
    if (error instanceof FieldError) return fieldErrorResponse(error);
    return handleRouteError(error);
  }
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
      details: { tool: `${TOOL_PREFIX}${tool.slug}` },
    });
    return apiSuccess({ deleted: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
