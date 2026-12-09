import { db } from "@/lib/db";
import { connections } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth/session";
import { assertCanManageConnections } from "@/lib/auth/permissions";
import { encryptJson } from "@/lib/crypto/crypto";
import { prefetchSchema } from "@/lib/connector/schema-prefetch";
import {
  addressFor,
  validateConnectionConfig,
} from "@/lib/connector/connection-config";
import { createConnectionSchema } from "@/lib/shared/schemas";
import {
  validateBody,
  handleRouteError,
  readJsonBody,
} from "@/lib/api/api-utils";
import { apiSuccess, apiList, parsePagination } from "@/lib/api/api-response";
import { auditRequest } from "@/lib/audit/audit";
import { listVisibleConnections } from "@/lib/connector/visible-connections";

export async function GET(request: Request) {
  try {
    const session = await requireSession();
    const { limit, offset } = parsePagination(request);
    const { rows, total } = await listVisibleConnections(session, {
      limit,
      offset,
    });
    return apiList(rows, { total, limit, offset });
  } catch (error) {
    return handleRouteError(error, "Failed to fetch connections");
  }
}

export async function POST(request: Request) {
  try {
    const { userId, tenantId, role } = await requireSession();
    assertCanManageConnections(role);
    const body = await readJsonBody(request);
    const result = validateBody(createConnectionSchema, body);
    if (!result.success) return result.response;

    const { name, type } = result.data;
    // The connector's descriptor decides what a valid config is, and only
    // what it declares is stored (#1901).
    const checked = validateConnectionConfig(type, result.data.config);
    if (!checked.success) return checked.response;
    const configEncrypted = encryptJson(checked.config);

    const [connection] = await db
      .insert(connections)
      .values({
        userId,
        tenantId,
        name,
        type,
        configEncrypted,
        displayAddress: addressFor(type, checked.config),
      })
      .returning({
        id: connections.id,
        name: connections.name,
        type: connections.type,
        allowPerCardDb: connections.allowPerCardDb,
        createdAt: connections.createdAt,
        updatedAt: connections.updatedAt,
      });

    // Fire-and-forget: pre-warm the schema cache for the new connection
    prefetchSchema(type, checked.config, {
      tenantId,
      connectionId: connection.id,
      configEncrypted,
    });

    auditRequest(request, {
      tenantId,
      userId,
      action: "connection.create",
      resourceType: "connection",
      resourceId: connection.id,
      // Never the config — it holds credentials.
      details: { name, connectorType: type },
    });

    return apiSuccess(connection, 201);
  } catch (error) {
    return handleRouteError(error, "Failed to create connection");
  }
}
