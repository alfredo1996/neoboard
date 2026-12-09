import { z } from "zod";
import { and, asc, count, desc, eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth/session";
import {
  validateBody,
  handleRouteError,
  readJsonBody,
} from "@/lib/api/api-utils";
import {
  apiSuccess,
  apiList,
  apiError,
  parsePagination,
} from "@/lib/api/api-response";
import { newPasswordSchema } from "@/lib/auth/password-schema";
import { emailSchema } from "@/lib/auth/email-schema";
import { auditRequest } from "@/lib/audit/audit";

const createUserSchema = z.object({
  name: z.string().min(1),
  email: emailSchema,
  password: newPasswordSchema,
  role: z.enum(["admin", "creator", "reader"]).optional().default("creator"),
  canWrite: z.boolean().optional().default(true),
  forcePasswordChange: z.boolean().optional().default(false),
});

export async function GET(request: Request) {
  try {
    const { tenantId } = await requireAdmin();
    const { limit, offset } = parsePagination(request);

    const [{ count: total }] = await db
      .select({ count: count() })
      .from(users)
      .where(eq(users.tenantId, tenantId));

    const rows = await db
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
      .where(eq(users.tenantId, tenantId))
      .limit(limit)
      // Newest first — a just-created user must be visible on the first
      // page (the admin's create→verify workflow, and E2E, depend on it).
      // The id tiebreaker makes pagination deterministic: seeded users share
      // a createdAt, and without it rows at a page boundary shuffle between
      // requests — rows can appear on no page or two pages (#1004).
      .orderBy(desc(users.createdAt), asc(users.id))
      .offset(offset);

    return apiList(rows, { total: Number(total), limit, offset });
  } catch (e) {
    return handleRouteError(e);
  }
}

export async function POST(request: Request) {
  try {
    const { userId: actorId, tenantId } = await requireAdmin();

    const body = await readJsonBody(request);
    const result = validateBody(createUserSchema, body);
    if (!result.success) return result.response;

    const { name, email, password, role, canWrite, forcePasswordChange } =
      result.data;

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email), eq(users.tenantId, tenantId)))
      .limit(1);

    if (existing.length > 0) {
      return apiError("CONFLICT", "A user with this email already exists");
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const [user] = await db
      .insert(users)
      .values({
        name,
        email,
        passwordHash,
        role,
        canWrite,
        forcePasswordChange,
        tenantId,
      })
      .returning({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        canWrite: users.canWrite,
        createdAt: users.createdAt,
      });

    auditRequest(request, {
      tenantId,
      userId: actorId,
      action: "user.create",
      resourceType: "user",
      resourceId: user.id,
      details: { role: user.role, canWrite: user.canWrite },
    });

    return apiSuccess(user, 201);
  } catch (e) {
    return handleRouteError(e);
  }
}
