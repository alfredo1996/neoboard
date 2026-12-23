import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { apiKeys } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth/session";
import { generateApiKey } from "@/lib/auth/api-key";
import {
  validateBody,
  forbidden,
  handleRouteError,
  readJsonBody,
} from "@/lib/api/api-utils";
import { apiSuccess } from "@/lib/api/api-response";
import { auditRequest } from "@/lib/audit/audit";

// How far back an expiry may lie: the clock that picked it may differ from
// ours. Sign-in refuses the key from its expiry on, whatever this allows.
const CLOCK_SKEW_MS = 60_000;

const createKeySchema = z.object({
  name: z.string().min(1, "Name is required"),
  expiresAt: z
    .string()
    .datetime()
    .refine(
      (at) => Date.parse(at) > Date.now() - CLOCK_SKEW_MS,
      "Expiry date must be in the future",
    )
    .optional(),
});

export async function GET() {
  try {
    const { userId, tenantId } = await requireSession();

    const rows = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, userId), eq(apiKeys.tenantId, tenantId)));

    return apiSuccess(rows);
  } catch (e) {
    return handleRouteError(e, "Failed to list API keys");
  }
}

export async function POST(request: Request) {
  try {
    const { userId, tenantId, canWrite, role } = await requireSession();
    if (!canWrite) {
      return forbidden();
    }

    const body = await readJsonBody(request);
    const validation = validateBody(createKeySchema, body);
    if (!validation.success) return validation.response;

    const { name, expiresAt } = validation.data;

    let plaintext: string;
    let hash: string;
    let prefix: string;
    try {
      ({ plaintext, hash, prefix } = generateApiKey());
    } catch {
      // generateApiKey throws when API_KEY_HMAC_SECRET is missing
      const msg =
        role === "admin"
          ? "API_KEY_HMAC_SECRET is not configured. Set it in your environment variables."
          : "API key service is not available. Contact your administrator.";
      return Response.json(
        {
          data: null,
          error: { code: "SERVICE_UNAVAILABLE", message: msg },
          meta: null,
        },
        { status: 503 },
      );
    }

    const [inserted] = await db
      .insert(apiKeys)
      .values({
        userId,
        tenantId,
        keyHash: hash,
        keyPrefix: prefix,
        name,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        expiresAt: apiKeys.expiresAt,
        createdAt: apiKeys.createdAt,
      });

    auditRequest(request, {
      tenantId,
      userId,
      action: "key.create",
      resourceType: "api_key",
      resourceId: inserted.id,
      // keyPrefix only — never the plaintext key or its hash.
      details: { name: inserted.name, keyPrefix: inserted.keyPrefix },
    });

    return apiSuccess({ ...inserted, key: plaintext }, 201);
  } catch (e) {
    return handleRouteError(e, "Failed to create API key");
  }
}
