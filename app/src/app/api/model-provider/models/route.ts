import { requireAdmin } from "@/lib/auth/session";
import { apiSuccess, apiError } from "@/lib/api/api-response";
import { handleRouteError } from "@/lib/api/api-utils";
import { listModelsWith, MAX_LISTED } from "@/lib/ai/provider";
import {
  decryptKey,
  getProviderRow,
  TEST_TIMEOUT_MS,
  toConfig,
} from "@/lib/ai/store";

/**
 * GET /api/model-provider/models (#2854): what the saved provider's endpoint
 * lists, for the admin to tick. Admin only. An endpoint that cannot list (no
 * such path, an error, no answer in time) is an empty list: the typed model is
 * used. Nothing of the failure is shown or logged, its text could carry the key.
 */
export async function GET(request: Request) {
  try {
    const { tenantId } = await requireAdmin();
    const row = await getProviderRow(tenantId);
    if (!row) return apiError("BAD_REQUEST", "No AI provider is saved.");
    try {
      const config = await toConfig({
        kind: row.kind,
        baseUrl: row.baseUrl,
        apiKey: decryptKey(row.credentialsEncrypted),
        model: row.model,
      });
      const models = await listModelsWith(
        config,
        AbortSignal.any([request.signal, AbortSignal.timeout(TEST_TIMEOUT_MS)]),
      );
      return apiSuccess({
        models: models.slice(0, MAX_LISTED),
        cut: models.length > MAX_LISTED,
      });
    } catch {
      return apiSuccess({ models: [], cut: false });
    }
  } catch (e) {
    return handleRouteError(e);
  }
}
