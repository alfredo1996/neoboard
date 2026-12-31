import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { modelProviders } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth/session";
import { encrypt } from "@/lib/crypto/crypto";
import { apiSuccess, apiError } from "@/lib/api/api-response";
import {
  handleRouteError,
  readJsonBody,
  validateBody,
} from "@/lib/api/api-utils";
import { auditRequest } from "@/lib/audit/audit";
import { endpointFields, keptKey, savedDetails } from "@/lib/ai/provider-save";
import {
  decryptKey,
  getProviderRow,
  providerBodySchema,
  type ProviderBody,
} from "@/lib/ai/store";

/**
 * The tenant's one model provider (#2417). Admin only on every method; the
 * tenant comes from the session. The key is write-only: GET says whether one
 * is saved and whether it can still be read, never the key or its ciphertext.
 */

/** GET /api/model-provider */
export async function GET() {
  try {
    const { tenantId } = await requireAdmin();
    const row = await getProviderRow(tenantId);
    if (!row) return apiSuccess({ configured: false });
    let keyReadable = true;
    try {
      decryptKey(row.credentialsEncrypted);
    } catch {
      keyReadable = false;
    }
    return apiSuccess({
      configured: true,
      kind: row.kind,
      baseUrl: row.baseUrl,
      model: row.model,
      models: row.models,
      allowSummaries: row.allowSummaries,
      hasKey: row.credentialsEncrypted !== null,
      keyReadable,
      updatedByName: row.updatedByName,
      updatedAt: row.updatedAt,
    });
  } catch (e) {
    return handleRouteError(e);
  }
}

/**
 * The save itself: one transaction over the locked row, so what it keeps or
 * clears is decided on the row it writes over, not on an earlier read (#2854).
 * Returns what the audit says of it, or null: a key is needed and none is there.
 */
function saveProvider(tenantId: string, userId: string, body: ProviderBody) {
  return db.transaction(async (tx) => {
    const [stored] = await tx
      .select({
        kind: modelProviders.kind,
        baseUrl: modelProviders.baseUrl,
        credentialsEncrypted: modelProviders.credentialsEncrypted,
        allowSummaries: modelProviders.allowSummaries,
      })
      .from(modelProviders)
      .where(eq(modelProviders.tenantId, tenantId))
      .for("update");
    const kept = keptKey(stored, body);
    const credentialsEncrypted = body.apiKey ? encrypt(body.apiKey) : kept;
    if (body.kind === "anthropic" && !credentialsEncrypted) return null;

    const values = {
      tenantId,
      kind: body.kind,
      credentialsEncrypted,
      model: body.model,
      ...endpointFields(stored, body),
      updatedBy: userId,
    };
    // A kept key stays in SQL: the update does not write the ciphertext read
    // above back, so a key rotation that lands in between is not undone.
    const { credentialsEncrypted: _written, ...rest } = values;
    await tx
      .insert(modelProviders)
      .values(values)
      .onConflictDoUpdate({
        target: modelProviders.tenantId,
        set: { ...(kept ? rest : values), updatedAt: new Date() },
      });
    return savedDetails(stored, values);
  });
}

/**
 * PUT /api/model-provider  { kind, baseUrl?, apiKey?, model, models?, allowSummaries? }
 * A blank key keeps the stored one, but only for the same kind and address origin: a saved key never
 * goes to a host the admin just typed in. Save does not wait on a passing Test.
 */
export async function PUT(request: Request) {
  try {
    const { userId, tenantId } = await requireAdmin();
    const parsed = validateBody(
      providerBodySchema,
      await readJsonBody(request),
    );
    if (!parsed.success) return parsed.response;
    const body = parsed.data;

    const saved = await saveProvider(tenantId, userId, body);
    if (saved === null) {
      return apiError("VALIDATION_ERROR", "Enter the API key.");
    }

    auditRequest(request, {
      tenantId,
      userId,
      action: "model_provider.update",
      resourceType: "model_provider",
      // That the key changed, never the key.
      details: { kind: body.kind, model: body.model, ...saved },
    });
    return apiSuccess({ success: true });
  } catch (e) {
    return handleRouteError(e);
  }
}

/** DELETE /api/model-provider: AI features turn off for the whole tenant. */
export async function DELETE(request: Request) {
  try {
    const { userId, tenantId } = await requireAdmin();
    await db
      .delete(modelProviders)
      .where(eq(modelProviders.tenantId, tenantId));
    auditRequest(request, {
      tenantId,
      userId,
      action: "model_provider.delete",
      resourceType: "model_provider",
    });
    return apiSuccess({ deleted: true });
  } catch (e) {
    return handleRouteError(e);
  }
}
