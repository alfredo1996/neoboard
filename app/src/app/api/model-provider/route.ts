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
import {
  KIND_USES_ADDRESS,
  sameEndpoint,
  sameTarget,
} from "@/lib/ai/same-target";
import { decryptKey, getProviderRow, providerBodySchema } from "@/lib/ai/store";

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

    // One transaction over the locked row: what this save keeps or clears is
    // decided on the row it writes over, not on an earlier read (#2854).
    const saved = await db.transaction(async (tx) => {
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
      const kept =
        !body.apiKey && stored && sameTarget(stored, body)
          ? stored.credentialsEncrypted
          : null;
      const credentialsEncrypted = body.apiKey ? encrypt(body.apiKey) : kept;
      if (body.kind === "anthropic" && !credentialsEncrypted) {
        return null;
      }
      const baseUrl = KIND_USES_ADDRESS[body.kind] ? body.baseUrl! : null;
      const moved = !!stored && !sameEndpoint(stored, body);

      // Ticks belong to an endpoint: a changed one clears them, whatever is
      // sent. None sent for the same one: the saved ones stay (undefined is
      // left out of the write).
      let models = moved ? [] : body.models;
      if (!stored) models ??= [];

      // No switch sent: a saved row keeps its own, a new one starts with it off.
      const unsentSwitch = stored ? undefined : false;

      const values = {
        tenantId,
        kind: body.kind,
        baseUrl,
        credentialsEncrypted,
        model: body.model,
        models,
        // Rows go to an endpoint too: a changed one turns summaries off, whatever
        // is sent (#2852).
        allowSummaries: moved ? false : (body.allowSummaries ?? unsentSwitch),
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
          set: {
            ...(kept && !body.apiKey ? rest : values),
            updatedAt: new Date(),
          },
        });
      return {
        keyChanged:
          credentialsEncrypted !== (stored?.credentialsEncrypted ?? null),
        allowSummaries:
          values.allowSummaries ?? stored?.allowSummaries ?? false,
      };
    });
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
