import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth/session";
import {
  validateBody,
  badRequest,
  notFound,
  handleRouteError,
  readJsonBody,
} from "@/lib/api/api-utils";
import { apiSuccess } from "@/lib/api/api-response";
import { auditRequest } from "@/lib/audit/audit";
import { auditTools, toolsOfCreator } from "@/lib/mcp/template-lock";

const updateUserSchema = z
  .object({
    role: z.enum(["admin", "creator", "reader"]).optional(),
    canWrite: z.boolean().optional(),
    canManageTools: z.boolean().optional(),
    disabled: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.role !== undefined ||
      d.canWrite !== undefined ||
      d.canManageTools !== undefined ||
      d.disabled !== undefined,
    {
      message: "At least one field must be provided",
    },
  );

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { tenantId } = await requireAdmin();
    const { id } = await params;

    const [user] = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        canWrite: users.canWrite,
        canManageTools: users.canManageTools,
        disabledAt: users.disabledAt,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
      .limit(1);

    if (!user) {
      return notFound("User not found");
    }

    return apiSuccess(user);
  } catch (e) {
    return handleRouteError(e);
  }
}

/** The audit entries one PATCH writes: a user.update, and more below. */
function auditUserPatch(
  request: Request,
  { tenantId, userId, id }: { tenantId: string; userId: string; id: string },
  data: {
    role?: string;
    canWrite?: boolean;
    canManageTools?: boolean;
    disabled?: boolean;
  },
  updated: { role: string; canWrite: boolean; canManageTools: boolean },
) {
  const entry = {
    tenantId,
    userId,
    resourceType: "user" as const,
    resourceId: id,
  };
  // The option's change is named, never implied by the bare action (#2419):
  // as asked, or as a reader demotion took it away.
  const optionChanged =
    data.canManageTools !== undefined || data.role === "reader";
  auditRequest(request, {
    ...entry,
    action: "user.update",
    ...(optionChanged
      ? { details: { canManageTools: updated.canManageTools } }
      : {}),
  });

  // A privilege change is the most audit-relevant event in the product —
  // emit it as its own action so it stays greppable instead of being buried
  // inside a generic user.update.
  if (data.role !== undefined || data.canWrite !== undefined) {
    auditRequest(request, {
      ...entry,
      action: "user.role.change",
      details: { role: updated.role, canWrite: updated.canWrite },
    });
  }

  // Disabling also cuts off every API key the user holds (#2003), so it gets
  // its own action too — the row's timestamp says when (#2006).
  if (data.disabled !== undefined) {
    auditRequest(request, {
      ...entry,
      action: data.disabled ? "user.disable" : "user.enable",
      details: { disabled: data.disabled },
    });
  }
}

const ROLE_RANK: Record<string, number> = { admin: 3, creator: 2, reader: 1 };

/** The request's fields, as columns; a reader loses the tool option (#2419). */
function userUpdateFields(data: z.infer<typeof updateUserSchema>) {
  const fields: {
    role?: "admin" | "creator" | "reader";
    canWrite?: boolean;
    canManageTools?: boolean;
    disabledAt?: Date | null;
    passwordChangedAt?: Date;
  } = {};
  if (data.role !== undefined) fields.role = data.role;
  if (data.canWrite !== undefined) fields.canWrite = data.canWrite;
  if (data.canManageTools !== undefined)
    fields.canManageTools = data.canManageTools;
  if (data.disabled !== undefined)
    fields.disabledAt = data.disabled ? new Date() : null;
  if (data.role === "reader") fields.canManageTools = false;
  return fields;
}

function isDemotion(current: string | undefined, next: string | undefined) {
  return (
    current !== undefined &&
    next !== undefined &&
    ROLE_RANK[next] < ROLE_RANK[current]
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { userId, tenantId } = await requireAdmin();
    const { id } = await params;

    if (id === userId) {
      return badRequest("You cannot change your own role");
    }

    const body = await readJsonBody(request);
    const result = validateBody(updateUserSchema, body);
    if (!result.success) return result.response;

    const updateFields = userUpdateFields(result.data);

    // Invalidate sessions on privilege reduction (demotion)
    if (result.data.role !== undefined || result.data.canManageTools) {
      const [currentUser] = await db
        .select({ role: users.role })
        .from(users)
        .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
        .limit(1);
      if (
        result.data.canManageTools &&
        (result.data.role ?? currentUser?.role) === "reader"
      ) {
        return badRequest("A reader cannot manage tools");
      }
      if (isDemotion(currentUser?.role, result.data.role)) {
        updateFields.passwordChangedAt = new Date();
      }
    }

    const [updated] = await db
      .update(users)
      .set(updateFields)
      .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
      .returning({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        canWrite: users.canWrite,
        canManageTools: users.canManageTools,
        disabledAt: users.disabledAt,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      });

    if (!updated) {
      return notFound("User not found");
    }

    auditUserPatch(request, { tenantId, userId, id }, result.data, updated);

    return apiSuccess(updated);
  } catch (e) {
    return handleRouteError(e);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { userId, tenantId } = await requireAdmin();
    const { id } = await params;

    if (id === userId) {
      return badRequest("You cannot delete your own account");
    }

    // Their templates go with them, and the tools on those (the foreign keys
    // cascade): read first, for one audit row each (#2419).
    const tools = await toolsOfCreator(tenantId, id);
    const deleted = await db
      .delete(users)
      .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
      .returning({ id: users.id });

    if (!deleted.length) {
      return notFound("User not found");
    }

    auditTools(request, { userId, tenantId }, tools, "tool.delete", {
      cause: "user deleted",
      userId: id,
    });

    auditRequest(request, {
      tenantId,
      userId,
      action: "user.delete",
      resourceType: "user",
      resourceId: id,
    });

    return apiSuccess({ deleted: true });
  } catch (e) {
    return handleRouteError(e);
  }
}
