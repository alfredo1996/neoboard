import { z } from "zod";
import { asc, eq, and, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { connections, mcpTools, users, widgetTemplates } from "@/lib/db/schema";
import { requireToolManager } from "@/lib/auth/tool-manager";
import { usableConnection } from "@/lib/db/connection-access";
import { requireSession } from "@/lib/auth/session";
import { auditRequest } from "@/lib/audit/audit";
import { apiSuccess } from "@/lib/api/api-response";
import {
  handleRouteError,
  readJsonBody,
  validateBody,
} from "@/lib/api/api-utils";
import {
  FieldError,
  assertSlug,
  fieldErrorResponse,
  findToolConnection,
  findToolTemplate,
  pruneParams,
  takenMessage,
  toolDescriptionSchema,
  toolParamsSchema,
} from "@/lib/mcp/tool-admin";
import { isUniqueViolation } from "@/lib/db/unique-violation";
import { TOOL_PREFIX, queryParamNames } from "@/lib/mcp/tool-params";

const createToolSchema = z.object({
  templateId: z.string().min(1),
  connectionId: z.string().min(1),
  database: z.string().trim().max(255).nullish(),
  slug: z.string(),
  description: toolDescriptionSchema,
  params: toolParamsSchema.default({}),
});

/** Every tool of the tenant, for the Tools tab. Never the query text. */
export async function GET() {
  try {
    await requireToolManager();
    // The tenant is read from the session itself, the source the tenant-scope
    // ratchet credits (#1226).
    const { tenantId, userId, role } = await requireSession();
    const rows = await db
      .select({
        id: mcpTools.id,
        slug: mcpTools.slug,
        description: mcpTools.description,
        enabled: mcpTools.enabled,
        templateId: mcpTools.templateId,
        templateName: widgetTemplates.name,
        templateQuery: widgetTemplates.query,
        connectionId: mcpTools.connectionId,
        connectionName: connections.name,
        connectionType: connections.type,
        database: mcpTools.database,
        params: mcpTools.params,
        createdByName: users.name,
        createdAt: mcpTools.createdAt,
      })
      .from(mcpTools)
      .innerJoin(widgetTemplates, eq(widgetTemplates.id, mcpTools.templateId))
      .innerJoin(
        connections,
        and(
          eq(connections.id, mcpTools.connectionId),
          eq(connections.tenantId, tenantId),
        ),
      )
      .leftJoin(
        users,
        and(eq(users.id, mcpTools.createdBy), eq(users.tenantId, tenantId)),
      )
      .where(
        and(
          eq(mcpTools.tenantId, tenantId),
          eq(widgetTemplates.tenantId, tenantId),
        ),
      )
      .orderBy(asc(mcpTools.slug));

    // Every tool is listed, but only those on a connection this person can
    // use are theirs to change: the routes refuse the rest, so the page
    // says so beside the tool instead of failing silently (F3).
    const usable = new Set(
      (
        await db
          .select({ id: connections.id })
          .from(connections)
          .where(
            and(
              eq(connections.tenantId, tenantId),
              inArray(connections.id, [
                ...new Set(rows.map((r) => r.connectionId)),
              ]),
              usableConnection(userId, role),
            ),
          )
      ).map((c) => c.id),
    );

    return apiSuccess(
      rows.map(({ templateQuery, ...tool }) => ({
        ...tool,
        canChange: usable.has(tool.connectionId),
        name: `${TOOL_PREFIX}${tool.slug}`,
        paramNames: queryParamNames(templateQuery),
      })),
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requireToolManager();
    const session = await requireSession();
    const parsed = validateBody(createToolSchema, await readJsonBody(request));
    if (!parsed.success) return parsed.response;
    const input = parsed.data;

    assertSlug(input.slug);
    // The template is read under a share lock and the tool inserted in the
    // same transaction: a template edit (an update lock) cannot slip between.
    const { template, created } = await db.transaction(async (tx) => {
      const template = await findToolTemplate(
        session.tenantId,
        input.templateId,
        tx,
        true,
      );
      await findToolConnection(
        session,
        input.connectionId,
        template.connectorType,
        tx,
        input.database,
      );
      try {
        const [created] = await tx
          .insert(mcpTools)
          .values({
            tenantId: session.tenantId,
            slug: input.slug,
            description: input.description,
            templateId: template.id,
            connectionId: input.connectionId,
            database: input.database || null,
            params: pruneParams(template.query, input.params),
            createdBy: session.userId,
          })
          .returning();
        return { template, created };
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new FieldError("slug", takenMessage(input.slug));
        }
        throw error;
      }
    });

    auditRequest(request, {
      tenantId: session.tenantId,
      userId: session.userId,
      action: "tool.create",
      resourceType: "tool",
      resourceId: created.id,
      details: {
        tool: `${TOOL_PREFIX}${input.slug}`,
        templateId: template.id,
        connectionId: input.connectionId,
      },
    });
    return apiSuccess(created, 201);
  } catch (error) {
    if (error instanceof FieldError) return fieldErrorResponse(error);
    return handleRouteError(error);
  }
}
