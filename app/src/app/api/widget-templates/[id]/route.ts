import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { widgetTemplates } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth/session";
import { apiSuccess } from "@/lib/api/api-response";
import {
  forbidden,
  notFound,
  badRequest,
  handleRouteError,
  readJsonBody,
} from "@/lib/api/api-utils";
import { auditRequest } from "@/lib/audit/audit";
import { templateTools } from "@/lib/mcp/template-lock";
import { TOOL_PREFIX } from "@/lib/mcp/tool-params";
import { previewImageUrlSchema } from "../shared";
import { connectorTypeSchema } from "@/lib/shared/schemas";

const updateTemplateSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(1000).optional(),
  tags: z.array(z.string().max(100)).max(20).optional(),
  chartType: z.string().min(1).optional(),
  connectorType: connectorTypeSchema.optional(),
  connectionId: z.string().nullable().optional(),
  query: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  previewImageUrl: previewImageUrlSchema,
});

/** Require a writable session and verify the caller owns the template (or is admin). */
async function requireOwnedTemplate(id: string) {
  const session = await requireSession();
  const { userId, role, canWrite, tenantId } = session;

  if (!canWrite) {
    return { error: forbidden() } as const;
  }

  const [existing] = await db
    .select()
    .from(widgetTemplates)
    .where(
      and(eq(widgetTemplates.id, id), eq(widgetTemplates.tenantId, tenantId)),
    )
    .limit(1);

  if (!existing) {
    return { error: notFound() } as const;
  }

  // A template a tool uses is a tool manager's, whoever made it: its query is
  // what an assistant runs (#2419). Any other template keeps the owner rule.
  const { tools, manager } = await templateTools(session, existing.id);
  if (tools.length > 0) {
    if (!manager) return { error: forbidden() } as const;
  } else if (existing.createdBy !== userId && role !== "admin") {
    return { error: forbidden() } as const;
  }

  return { template: existing, session, tools } as const;
}

/** One audit row per tool a change reaches: the name, never the query text. */
function auditTools(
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

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { tenantId } = await requireSession();
    const { id } = await params;

    const [template] = await db
      .select()
      .from(widgetTemplates)
      .where(
        and(eq(widgetTemplates.id, id), eq(widgetTemplates.tenantId, tenantId)),
      )
      .limit(1);

    if (!template) {
      return notFound();
    }

    return apiSuccess(template);
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const result = await requireOwnedTemplate(id);
    if ("error" in result) return result.error;
    const { tenantId } = result.session;

    const body = await readJsonBody(request);
    const parsed = updateTemplateSchema.safeParse(body);

    if (!parsed.success) {
      return badRequest(parsed.error.issues[0].message);
    }

    const data = parsed.data;
    const settings = data.settings
      ? { ...data.settings, connectionId: undefined }
      : data.settings;

    const [updated] = await db
      .update(widgetTemplates)
      .set({ ...data, settings, updatedAt: new Date() })
      .where(
        and(eq(widgetTemplates.id, id), eq(widgetTemplates.tenantId, tenantId)),
      )
      .returning();

    // Deleted since requireOwnedTemplate read it (#2012).
    if (!updated) return notFound();

    if (data.query !== undefined && data.query !== result.template.query) {
      auditTools(request, result.session, result.tools, "tool.update", {
        changed: ["query"],
      });
    }
    return apiSuccess(updated);
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const result = await requireOwnedTemplate(id);
    if ("error" in result) return result.error;
    const { tenantId } = result.session;

    await db
      .delete(widgetTemplates)
      .where(
        and(eq(widgetTemplates.id, id), eq(widgetTemplates.tenantId, tenantId)),
      );

    // The tools it backed went with it (the foreign key cascades).
    auditTools(request, result.session, result.tools, "tool.delete", {
      cause: "template deleted",
    });
    return apiSuccess({ deleted: true });
  } catch (err) {
    return handleRouteError(err);
  }
}
