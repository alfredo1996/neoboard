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

/** Why a template cannot back a tool, or null: shared by the tool routes and the template edit. */
export function toolTemplateProblem(template: {
  chartType: string;
  query: string;
}): string | null {
  if (template.chartType === "form" || template.query.trim() === "") {
    return "Only a saved query that reads can be a tool.";
  }
  if (queryParamNames(template.query).includes(RESERVED_PARAM)) {
    return `The query uses $param_${RESERVED_PARAM}, which is the tool's own row-limit argument. Rename it in the library.`;
  }
  return null;
}

/** The template's connector type read against a connection's, as data. */
export function connectorMismatch(
  connectorType: string | null,
  connectionType: string,
) {
  return connectorType !== null && connectorType !== connectionType;
}

type Executor = Pick<typeof db, "select">;

/**
 * A library template a tool can be made from: it has a query and is not a
 * form. `lock` takes a share lock on its row, so a template edit (which locks
 * the row for update) cannot interleave with the tool being made; use it
 * inside a transaction.
 */
export async function findToolTemplate(
  tenantId: string,
  templateId: string,
  executor: Executor = db,
  lock = false,
) {
  const query = executor
    .select()
    .from(widgetTemplates)
    .where(
      and(
        eq(widgetTemplates.id, templateId),
        eq(widgetTemplates.tenantId, tenantId),
      ),
    )
    .limit(1);
  const [template] = await (lock ? query.for("share") : query);
  if (!template) throw new FieldError("templateId", "Saved query not found");
  const problem = toolTemplateProblem(template);
  if (problem) throw new FieldError("templateId", problem);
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
  executor: Executor = db,
  /** The database the tool would name; refused where the connection allows none per query. */
  database?: string | null,
) {
  const [connection] = await executor
    .select({
      id: connections.id,
      type: connections.type,
      name: connections.name,
      allowPerCardDb: connections.allowPerCardDb,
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
  if (connectorMismatch(connectorType, connection.type)) {
    throw new FieldError(
      "connectionId",
      "This query is written for another kind of connection.",
    );
  }
  if (database && !connection.allowPerCardDb) {
    throw new FieldError(
      "database",
      "This connection does not allow a database per query.",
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

/**
 * A unique-constraint violation (SQLSTATE 23505), of `constraint` if one is
 * named. Read from the driver's error, which drizzle wraps as `cause`: its own
 * message holds only the query.
 */
export function isUniqueViolation(
  error: unknown,
  constraint?: string,
): boolean {
  type DriverError = { code?: string; constraint_name?: string };
  const e = error as (DriverError & { cause?: DriverError }) | undefined;
  const driver = e?.code === "23505" ? e : e?.cause;
  return (
    driver?.code === "23505" &&
    (!constraint || driver.constraint_name === constraint)
  );
}
