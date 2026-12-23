import { z } from "zod";
import { requireSession } from "@/lib/auth/session";
import { apiError, apiSuccess } from "@/lib/api/api-response";
import {
  handleRouteError,
  notFound,
  forbidden,
  readJsonBody,
  validateBody,
} from "@/lib/api/api-utils";
import { auditRequest } from "@/lib/audit/audit";
import { RateLimiter } from "@/lib/crypto/rate-limiter";
import { ProviderError } from "@/lib/ai/provider";
import {
  complete,
  getProviderRow,
  ModelProviderNotConfiguredError,
} from "@/lib/ai/store";
import {
  buildPrompt,
  GENERATE_TIMEOUT_MS,
  MAX_SENTENCE,
  modelTooLarge,
  parseAnswer,
  termsFound,
} from "@/lib/ai/generate-query";
import {
  getGroundingModel,
  GroundingStructureUnavailableError,
} from "@/lib/ontology/grounding";
import { CHART_TYPES } from "@/plugins/chart-types";

/** 10 descriptions per user per minute (#2418). Per instance, like the auth limiters. */
const limiter = new RateLimiter({ maxAttempts: 10, windowMs: 60_000 });

const bodySchema = z.object({
  connectionId: z.string().min(1),
  // The widget's own database. The Model is the connection's default
  // database's, so a named one is refused (#2665).
  database: z.string().optional(),
  // Read queries only: a form writes, so it has no Describe.
  chartType: z
    .enum(CHART_TYPES)
    .refine((t) => t !== "form", "Describe writes read queries, not forms."),
  sentence: z
    .string()
    .trim()
    .min(1, "Describe what you want to see.")
    .max(MAX_SENTENCE, `Use at most ${MAX_SENTENCE} characters.`),
});

/** The reason is what the editor words; no provider text ever travels. */
const refuse = (
  code: Parameters<typeof apiError>[0],
  message: string,
  details: Record<string, unknown>,
  headers?: Record<string, string>,
) => apiError(code, message, details, headers);

/** GET: is a provider saved? Yes or no, for any signed-in user. */
export async function GET() {
  try {
    const { tenantId } = await requireSession();
    return apiSuccess({ available: !!(await getProviderRow(tenantId)) });
  } catch (e) {
    return handleRouteError(e);
  }
}

function providerFailure(e: ProviderError) {
  if (e.code === "timeout") {
    return refuse(
      "PROVIDER_TIMEOUT",
      "The model provider did not answer in time.",
      { reason: "timeout" },
    );
  }
  return refuse("CONNECTOR_UNAVAILABLE", "The model provider failed.", {
    reason: "provider",
    code: e.code,
  });
}

function failure(e: unknown) {
  if (e instanceof ModelProviderNotConfiguredError) {
    return refuse("BAD_REQUEST", "No model provider is saved.", {
      reason: "not_configured",
    });
  }
  if (e instanceof ProviderError) return providerFailure(e);
  if (e instanceof GroundingStructureUnavailableError) {
    return refuse(
      "CONNECTOR_UNAVAILABLE",
      "The connection's structure cannot be read.",
      { reason: "structure" },
    );
  }
  return handleRouteError(e);
}

/** POST: one sentence in, one query out. Runs no user query and reads no rows. */
export async function POST(request: Request) {
  try {
    const session = await requireSession();
    if (session.role === "reader") return forbidden();
    const parsed = validateBody(bodySchema, await readJsonBody(request));
    if (!parsed.success) return parsed.response;
    const { connectionId, chartType, sentence, database } = parsed.data;
    if (database) {
      return refuse(
        "BAD_REQUEST",
        "The model describes the connection's default database.",
        { reason: "database_override" },
      );
    }

    const limit = limiter.check(session.userId);
    if (!limit.allowed) {
      return refuse(
        "SERVICE_UNAVAILABLE",
        "Too many descriptions. Try again in a minute.",
        { reason: "rate_limited" },
        { "Retry-After": String(Math.ceil((limit.retryAfterMs ?? 0) / 1000)) },
      );
    }
    if (!(await getProviderRow(session.tenantId))) {
      return refuse("BAD_REQUEST", "No model provider is saved.", {
        reason: "not_configured",
      });
    }

    const model = await getGroundingModel(session, connectionId);
    if (!model) return notFound("Connection not found");
    if (modelTooLarge(model)) {
      return refuse("PAYLOAD_TOO_LARGE", "The model is too large to send.", {
        reason: "model_too_large",
        terms: model.terms.length,
      });
    }

    const { system, prompt } = buildPrompt(model, chartType, sentence);
    const timeout = AbortSignal.timeout(GENERATE_TIMEOUT_MS);
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeout])
      : timeout;
    const answer = await complete(system, prompt, signal);

    // One row per generation, never the sentence, the prompt or the query.
    auditRequest(request, {
      tenantId: session.tenantId,
      userId: session.userId,
      action: "query.generate",
      resourceType: "connection",
      resourceId: connectionId,
      details: { connectionId, chartType },
    });

    const query = parseAnswer(answer);
    if (!query) {
      return refuse("QUERY_ERROR", "The answer was not a query.", {
        reason: "not_a_query",
      });
    }
    return apiSuccess({ query, terms: termsFound(query, model.terms) });
  } catch (e) {
    // Nobody is listening: the cancel is not a server error (#2444).
    if (request.signal?.aborted) return new Response(null, { status: 499 });
    return failure(e);
  }
}
