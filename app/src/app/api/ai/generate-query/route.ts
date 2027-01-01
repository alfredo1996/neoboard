import { apiSuccess } from "@/lib/api/api-response";
import { handleRouteError } from "@/lib/api/api-utils";
import { requireSession } from "@/lib/auth/session";
import { getProviderRow } from "@/lib/ai/store";
import { buildPrompt, parseAnswer, termsFound } from "@/lib/ai/generate-query";
import {
  askProvider,
  readSentence,
  refuse,
  refusedCall,
  sendableModel,
  sentenceFailure,
} from "@/lib/ai/sentence-route";

/**
 * GET: is a provider saved, which models does the chat offer (#2854), and may
 * results be summarised (#2852)? For any signed-in user; nothing else of it.
 */
export async function GET() {
  try {
    const { tenantId } = await requireSession();
    const row = await getProviderRow(tenantId);
    return apiSuccess({
      available: !!row,
      summaries: !!row?.allowSummaries,
      models: (row?.models ?? []).map(({ id, name }) => ({
        id,
        name: name ?? id,
      })),
    });
  } catch (e) {
    return handleRouteError(e);
  }
}

/** POST: one sentence in, one query out. Runs no user query and reads no rows. */
export async function POST(request: Request) {
  try {
    const asked = await readSentence(request);
    if (asked.refused) return asked.refused;
    const { session, body } = asked;
    const { connectionId, chartType, sentence } = body;

    const refused = await refusedCall(session);
    if (refused) return refused;
    const grounded = await sendableModel(session, connectionId);
    if (grounded.refused) return grounded.refused;
    const { model } = grounded;

    const answer = await askProvider(
      request,
      session,
      buildPrompt(model, chartType, sentence),
      { connectionId, chartType },
    );
    const query = parseAnswer(answer);
    if (!query) {
      return refuse("QUERY_ERROR", "The answer was not a query.", {
        reason: "not_a_query",
      });
    }
    return apiSuccess({ query, terms: termsFound(query, model.terms) });
  } catch (e) {
    return sentenceFailure(request, e);
  }
}
