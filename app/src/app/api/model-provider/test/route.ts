import { requireAdmin } from "@/lib/auth/session";
import { apiSuccess, apiError } from "@/lib/api/api-response";
import {
  handleRouteError,
  readJsonBody,
  validateBody,
} from "@/lib/api/api-utils";
import { completeWith, ProviderError } from "@/lib/ai/provider";
import { KIND_USES_ADDRESS } from "@/lib/ai/same-target";
import {
  effectiveKey,
  getProviderRow,
  providerBodySchema,
  TEST_TIMEOUT_MS,
  toConfig,
} from "@/lib/ai/store";

/** The answer in words, with the status code. Built here, so no provider text (which could echo a key) reaches the page. */
function failureMessage(e: ProviderError, model: string): string {
  const http = e.status ? ` (HTTP ${e.status})` : "";
  switch (e.code) {
    case "auth":
      return `The provider rejected the key${http}. Check the key, then test again.`;
    case "model":
      return `The provider doesn't know the model "${model}"${http}. Check the id against the provider's model list. A 404 also means the address may not be the API's: it should end in /v1.`;
    case "unreachable":
      return `Couldn't reach ${e.host || "the provider"}. Check the address and that the server is running.`;
    case "timeout":
      return `No answer in ${TEST_TIMEOUT_MS / 1000} s. A local server may still be loading the model; try again in a moment.`;
    case "key_unreadable":
      return "The saved key can't be read, the server's encryption key has changed. Enter the key again.";
    default:
      return `The provider answered with an error${http}.`;
  }
}

/**
 * POST /api/model-provider/test  (the Save body). Admin only. Sends one tiny
 * completion with the form's values, saved or not (like connections/test-inline).
 * Always answers 200 with `{ success, code, message }` once the body is valid.
 */
export async function POST(request: Request) {
  try {
    const { tenantId } = await requireAdmin();
    const parsed = validateBody(
      providerBodySchema,
      await readJsonBody(request),
    );
    if (!parsed.success) return parsed.response;
    const body = parsed.data;

    try {
      const stored = await getProviderRow(tenantId);
      const apiKey = effectiveKey(body, stored);
      if (body.kind === "anthropic" && !apiKey) {
        return apiError("VALIDATION_ERROR", "Enter the API key.");
      }
      const config = await toConfig({
        kind: body.kind,
        baseUrl: KIND_USES_ADDRESS[body.kind] ? body.baseUrl! : null,
        apiKey,
        model: body.model,
      });
      const started = Date.now();
      await completeWith(
        config,
        {
          system: "Reply with the single word ok.",
          prompt: "ok",
          maxTokens: 16,
        },
        AbortSignal.timeout(TEST_TIMEOUT_MS),
      );
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      return apiSuccess({
        success: true,
        code: "ok",
        message: `Works. ${body.model} answered in ${secs} s.`,
      });
    } catch (e) {
      if (e instanceof ProviderError) {
        return apiSuccess({
          success: false,
          code: e.code,
          status: e.status,
          message: failureMessage(e, body.model),
        });
      }
      // Anything else is not shown: its text could carry the key.
      return apiSuccess({
        success: false,
        code: "other",
        message: failureMessage(
          new ProviderError("other", "unexpected"),
          body.model,
        ),
      });
    }
  } catch (e) {
    return handleRouteError(e);
  }
}
