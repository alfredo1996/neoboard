/**
 * What the routes that send a sentence to the model provider share: Describe
 * (#2418), the Build window's picks (#2663), the editor chat (#2845) and its
 * summaries (#2852).
 * Server only.
 */
import { z } from "zod";
import { requireSession } from "@/lib/auth/session";
import { apiError } from "@/lib/api/api-response";
import {
  forbidden,
  handleRouteError,
  notFound,
  readJsonBody,
  validateBody,
} from "@/lib/api/api-utils";
import { auditRequest } from "@/lib/audit/audit";
import { RateLimiter } from "@/lib/crypto/rate-limiter";
import { ProviderError, type ModelChoice } from "@/lib/ai/provider";
import {
  complete,
  getProviderRow,
  ModelNotOfferedError,
  ModelProviderNotConfiguredError,
} from "@/lib/ai/store";
import {
  GENERATE_TIMEOUT_MS,
  MAX_SENTENCE,
  modelTooLarge,
} from "@/lib/ai/generate-query";
import {
  getGroundingModel,
  GroundingStructureUnavailableError,
} from "@/lib/ontology/grounding";
import { CHART_TYPES } from "@/plugins/chart-types";

/**
 * 10 sentences per user per minute, across these routes. On globalThis: a
 * production build gives each route its own copy of this module (#1888). Per
 * instance, like the auth limiters.
 */
const shared = globalThis as typeof globalThis & {
  __neoboardSentenceLimiter?: RateLimiter;
};
const limiter = (shared.__neoboardSentenceLimiter ??= new RateLimiter({
  maxAttempts: 10,
  windowMs: 60_000,
}));

export const bodySchema = z.object({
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

export type Session = Awaited<ReturnType<typeof requireSession>>;
export type SentenceBody = z.infer<typeof bodySchema>;

/** ponytail: ceiling on the query the chat takes; the Model already takes 36k. */
export const MAX_QUERY = 8_000;

/** The reason is what the editor words; no provider text ever travels. */
export const refuse = (
  code: Parameters<typeof apiError>[0],
  message: string,
  details: Record<string, unknown>,
  headers?: Record<string, string>,
) => apiError(code, message, details, headers);

/** The answer to a model that is not a tick of the saved provider (#2854). */
export const modelNotOffered = () =>
  refuse("BAD_REQUEST", "That model is not offered.", {
    reason: "model_not_offered",
  });

/** Who asks what, or why not: session, role, body and database. */
export async function readSentence<
  T extends { database?: string } = SentenceBody,
>(
  request: Request,
  schema: z.ZodType<T> = bodySchema as z.ZodType<unknown> as z.ZodType<T>,
) {
  const session = await requireSession();
  if (session.role === "reader") return { refused: forbidden() };
  const parsed = validateBody(schema, await readJsonBody(request));
  if (!parsed.success) return { refused: parsed.response };
  if (parsed.data.database) {
    return {
      refused: refuse(
        "BAD_REQUEST",
        "The model describes the connection's default database.",
        { reason: "database_override" },
      ),
    };
  }
  return { session, body: parsed.data };
}

/** The limit, then a saved provider: what stands between a sentence and it. */
export async function refusedCall({ userId, tenantId }: Session) {
  const limit = limiter.check(userId);
  if (!limit.allowed) {
    return refuse(
      "SERVICE_UNAVAILABLE",
      "Too many descriptions. Try again in a minute.",
      { reason: "rate_limited" },
      { "Retry-After": String(Math.ceil((limit.retryAfterMs ?? 0) / 1000)) },
    );
  }
  if (!(await getProviderRow(tenantId))) {
    return refuse("BAD_REQUEST", "No AI provider is saved.", {
      reason: "not_configured",
    });
  }
  return undefined;
}

/**
 * The model that answers (#2854): the one asked for only if the tenant's admin
 * ticked it, else the first ticked. None ticked: the typed one (undefined).
 */
export function chosenModel(
  ticked: readonly ModelChoice[],
  asked: string | undefined,
) {
  if (asked && !ticked.some((m) => m.id === asked)) {
    return { refused: modelNotOffered() };
  }
  return { model: asked ?? ticked[0]?.id };
}

/** The connection's Model as it is sent, or why it is not. */
export async function sendableModel(session: Session, connectionId: string) {
  const model = await getGroundingModel(session, connectionId);
  if (!model) return { refused: notFound("Connection not found") };
  if (modelTooLarge(model)) {
    return {
      refused: refuse("PAYLOAD_TOO_LARGE", "The model is too large to send.", {
        reason: "model_too_large",
        terms: model.terms.length,
      }),
    };
  }
  return { model };
}

/**
 * One completion and its audit row: who and on what, never the sentence, the
 * prompt or the answer. A summary carries rows (#2852), so its row is written
 * before they leave: a provider that fails has still been sent them. `complete`
 * calls for it only once the switch has let them go.
 */
export async function askProvider(
  request: Request,
  { tenantId, userId }: Session,
  { system, prompt, model }: { system: string; prompt: string; model?: string },
  details: {
    connectionId: string;
    chartType: string;
    as?: "picks" | "summary";
  },
): Promise<string> {
  const timeout = AbortSignal.timeout(GENERATE_TIMEOUT_MS);
  const signal = request.signal
    ? AbortSignal.any([request.signal, timeout])
    : timeout;
  const audit = () =>
    auditRequest(request, {
      tenantId,
      userId,
      action: "query.generate",
      resourceType: "connection",
      resourceId: details.connectionId,
      details,
    });
  const carriesRows = details.as === "summary";
  const answer = await complete(
    system,
    prompt,
    signal,
    model,
    carriesRows ? audit : undefined,
  );
  if (!carriesRows) audit();
  return answer;
}

function providerFailure(e: ProviderError) {
  if (e.code === "timeout") {
    return refuse(
      "PROVIDER_TIMEOUT",
      "The AI provider did not answer in time.",
      { reason: "timeout" },
    );
  }
  return refuse("CONNECTOR_UNAVAILABLE", "The AI provider failed.", {
    reason: "provider",
    code: e.code,
  });
}

/** A thrown error as the answer. `safeMessage`: never echo the error's words. */
export function sentenceFailure(
  request: Request,
  e: unknown,
  options?: { safeMessage: boolean },
) {
  // Nobody is listening: the cancel is not a server error (#2444).
  if (request.signal?.aborted) return new Response(null, { status: 499 });
  if (e instanceof ModelProviderNotConfiguredError) {
    return refuse("BAD_REQUEST", "No AI provider is saved.", {
      reason: "not_configured",
    });
  }
  if (e instanceof ModelNotOfferedError) return modelNotOffered();
  if (e instanceof ProviderError) return providerFailure(e);
  if (e instanceof GroundingStructureUnavailableError) {
    return refuse(
      "CONNECTOR_UNAVAILABLE",
      "The connection's structure cannot be read.",
      { reason: "structure" },
    );
  }
  return handleRouteError(e, "Internal server error", options);
}
