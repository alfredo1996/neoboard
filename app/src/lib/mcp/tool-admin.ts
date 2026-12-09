import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { connections, widgetTemplates, type UserRole } from "@/lib/db/schema";
import { usableConnection } from "@/lib/db/connection-access";
import { apiError } from "@/lib/api/api-response";
import {
  RESERVED_PARAM,
  TOOL_PREFIX,
  isValidSlug,
  queryParamNames,
} from "./tool-params";

/** A refusal that belongs beside one field of the dialog (AC4). */
export class FieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

export function fieldErrorResponse(error: FieldError) {
  return apiError("VALIDATION_ERROR", error.message, { field: error.field });
}

export const toolParamsSchema = z.record(
  z.string().regex(/^\w+$/),
  z.object({
    type: z.enum(["text", "number", "boolean"]),
    description: z.string().max(200).optional(),
  }),
);

export const toolDescriptionSchema = z.string().trim().min(1).max(300);

export function assertSlug(slug: string) {
  if (!isValidSlug(slug)) {
    throw new FieldError(
      "slug",
      "Use lower-case letters, digits and underscores, starting with a letter, up to 48 characters.",
    );
  }
}

export function takenMessage(slug: string) {
  return `A tool named ${TOOL_PREFIX}${slug} already exists.`;
}

/** A library template a tool can be made from: it has a query and is not a form. */
export async function findToolTemplate(tenantId: string, templateId: string) {
  const [template] = await db
    .select()
    .from(widgetTemplates)
    .where(
      and(
        eq(widgetTemplates.id, templateId),
        eq(widgetTemplates.tenantId, tenantId),
      ),
    )
    .limit(1);
  if (!template) throw new FieldError("templateId", "Saved query not found");
  if (template.chartType === "form" || template.query.trim() === "") {
    throw new FieldError(
      "templateId",
      "Only a saved query that reads can be a tool.",
    );
  }
  if (queryParamNames(template.query).includes(RESERVED_PARAM)) {
    throw new FieldError(
      "templateId",
      `The query uses $param_${RESERVED_PARAM}, which is the tool's own row-limit argument. Rename it in the library.`,
    );
  }
  return template;
}

/**
 * A connection this person can use, of the kind the query is written for: the
 * template's connector type read against the connection's, as data.
 */
export async function findToolConnection(
  session: { userId: string; tenantId: string; role: UserRole },
  connectionId: string,
  connectorType: string | null,
) {
  const [connection] = await db
    .select({
      id: connections.id,
      type: connections.type,
      name: connections.name,
    })
    .from(connections)
    .where(
      and(
        eq(connections.id, connectionId),
        eq(connections.tenantId, session.tenantId),
        usableConnection(session.userId, session.role),
      ),
    )
    .limit(1);
  if (!connection) throw new FieldError("connectionId", "Connection not found");
  if (connectorType !== null && connectorType !== connection.type) {
    throw new FieldError(
      "connectionId",
      "This query is written for another kind of connection.",
    );
  }
  return connection;
}

/** The stored parameter specs, kept only for names the query still has. */
export function pruneParams(
  query: string,
  params: z.infer<typeof toolParamsSchema>,
) {
  const names = new Set(queryParamNames(query));
  return Object.fromEntries(
    Object.entries(params).filter(([n]) => names.has(n)),
  );
}

/** A unique-constraint violation, from the driver's error (SQLSTATE 23505). */
export function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}
