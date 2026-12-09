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
import { auditTools, templateTools } from "@/lib/mcp/template-lock";
import { connectorMismatch, toolTemplateProblem } from "@/lib/mcp/tool-admin";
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

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Inside the caller's transaction: lock the template's row, then decide. The
 * lock is what keeps a tool from being attached between the check and the
 * write (a tool insert takes a share lock on this row), so the two cannot
 * interleave (#2419).
 */
async function lockOwnedTemplate(
  tx: Tx,
  session: Awaited<ReturnType<typeof requireSession>>,
  id: string,
) {
  const [existing] = await tx
    .select()
    .from(widgetTemplates)
    .where(
      and(
        eq(widgetTemplates.id, id),
        eq(widgetTemplates.tenantId, session.tenantId),
      ),
    )
    .limit(1)
    .for("update");

  if (!existing) {
    return { error: notFound() } as const;
  }

  // A template a tool uses is a tool manager's, whoever made it: its query is
  // what an assistant runs (#2419). Any other template keeps the owner rule.
  const locked = await templateTools(tx, session, existing.id);
  if (locked.tools.length > 0) {
    if (!locked.mayChange) return { error: forbidden() } as const;
  } else if (
    existing.createdBy !== session.userId &&
    session.role !== "admin"
  ) {
    return { error: forbidden() } as const;
  }

  return { template: existing, session, ...locked } as const;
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
    const session = await requireSession();
    if (!session.canWrite) return forbidden();

    const parsed = updateTemplateSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return badRequest(parsed.error.issues[0].message);
    }
    const data = parsed.data;
    const settings = data.settings
      ? { ...data.settings, connectionId: undefined }
      : data.settings;

    return await db.transaction(async (tx) => {
      const result = await lockOwnedTemplate(tx, session, id);
      if ("error" in result) return result.error;

      // A template a tool uses stays something a tool can run.
      const problem = result.tools.length > 0 && editProblem(result, data);
      if (problem) return badRequest(problem);

      const [updated] = await tx
        .update(widgetTemplates)
        .set({ ...data, settings, updatedAt: new Date() })
        .where(
          and(
            eq(widgetTemplates.id, id),
            eq(widgetTemplates.tenantId, session.tenantId),
          ),
        )
        .returning();

      // Deleted since the lock was taken (#2012).
      if (!updated) return notFound();

      if (data.query !== undefined && data.query !== result.template.query) {
        auditTools(request, session, result.tools, "tool.update", {
          changed: ["query"],
        });
      }
      return apiSuccess(updated);
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

/** Why the edited template could no longer back its tools, or null. */
function editProblem(
  result: {
    template: {
      chartType: string;
      query: string;
      connectorType: string | null;
    };
    connectionTypes: string[];
  },
  data: { chartType?: string; query?: string; connectorType?: string },
): string | null {
  const next = {
    chartType: data.chartType ?? result.template.chartType,
    query: data.query ?? result.template.query,
  };
  const connectorType = data.connectorType ?? result.template.connectorType;
  return (
    toolTemplateProblem(next) ??
    (result.connectionTypes.some((t) => connectorMismatch(connectorType, t))
      ? "A tool runs this query on another kind of connection."
      : null)
  );
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await requireSession();
    if (!session.canWrite) return forbidden();

    return await db.transaction(async (tx) => {
      const result = await lockOwnedTemplate(tx, session, id);
      if ("error" in result) return result.error;

      await tx
        .delete(widgetTemplates)
        .where(
          and(
            eq(widgetTemplates.id, id),
            eq(widgetTemplates.tenantId, session.tenantId),
          ),
        );

      // The tools it backed went with it (the foreign key cascades).
      auditTools(request, session, result.tools, "tool.delete", {
        cause: "template deleted",
      });
      return apiSuccess({ deleted: true });
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
