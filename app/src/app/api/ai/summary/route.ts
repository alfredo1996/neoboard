import { z } from "zod";
import { apiSuccess } from "@/lib/api/api-response";
import { notFound } from "@/lib/api/api-utils";
import {
  askProvider,
  bodySchema,
  chosenModel,
  MAX_QUERY,
  readSentence,
  refuse,
  refusedCall,
  sentenceFailure,
  type Session,
} from "@/lib/ai/sentence-route";
import { ProviderError } from "@/lib/ai/provider";
import {
  getProviderRow,
  ModelNotOfferedError,
  ModelProviderNotConfiguredError,
  SummariesOffError,
} from "@/lib/ai/store";
import { buildSummaryPrompt, MAX_SUMMARY_ROWS } from "@/lib/ai/summary";
import { usableConnections } from "@/lib/ontology/concepts";
import { runReadQuery } from "@/lib/query/run-read-query";
import { isQueueRejected, isQueueTimeout } from "@/lib/query/scheduler";

/** No rows: the server takes none, so what else a body holds is dropped. */
const summarySchema = bodySchema.extend({
  /** As the chat's (#2854). */
  model: z.string().min(1).max(200).optional(),
  /** The query whose rows are summarised, as it is: never trimmed or wrapped. */
  query: z
    .string()
    .min(1)
    .max(MAX_QUERY, "The query in the editor is too long to send."),
  /** Its `$param_` values, bound by the run. Never sent to the AI. */
  params: z.record(z.string(), z.unknown()).optional(),
});

/**
 * The rows of the query, run here read-only and capped, or why not. The error
 * is not logged or passed on: a database's words can quote a row.
 */
async function rowsOf(
  request: Request,
  { userId, tenantId }: Session,
  connection: Awaited<ReturnType<typeof usableConnections>>[number],
  { query, params }: z.infer<typeof summarySchema>,
) {
  try {
    return await runReadQuery({
      // No database override: readSentence has refused one.
      connection: { ...connection, allowPerCardDb: false },
      userId,
      tenantId,
      query,
      params,
      // One more than is sent, to know whether the result was cut.
      rowLimit: MAX_SUMMARY_ROWS + 1,
      priority: 1,
      signal: request.signal,
      hideErrorText: true,
    });
  } catch (e) {
    // A full or slow queue ran nothing: the shared handler answers 503.
    if (request.signal?.aborted || isQueueRejected(e) || isQueueTimeout(e)) {
      throw e;
    }
    return null;
  }
}

/**
 * Once rows are read, an error nobody knows can quote them: it is replaced
 * before the shared handler logs it. A provider's own are fixed words.
 */
function withoutWords(e: unknown): never {
  if (
    e instanceof ProviderError ||
    e instanceof ModelProviderNotConfiguredError ||
    e instanceof SummariesOffError ||
    e instanceof ModelNotOfferedError
  ) {
    throw e;
  }
  throw new Error("Summary failed");
}

const switchedOff = () =>
  refuse("FORBIDDEN", "Summaries are off.", { reason: "summaries_off" });

/**
 * POST: a question and its query in; a few sentences on the rows out (#2852).
 * The one AI route that sends rows, so only where an admin has switched it on.
 */
export async function POST(request: Request) {
  try {
    const asked = await readSentence(request, summarySchema);
    if (asked.refused) return asked.refused;
    const { session, body } = asked;
    const { connectionId, chartType, sentence } = body;

    const refused = await refusedCall(session);
    if (refused) return refused;
    const row = await getProviderRow(session.tenantId);
    // So that nothing runs for nothing. `complete` reads it again to send.
    if (!row?.allowSummaries) return switchedOff();
    const chosen = chosenModel(row.models ?? [], body.model);
    if (chosen.refused) return chosen.refused;
    const [connection] = await usableConnections(session, [connectionId]);
    if (!connection) return notFound("Connection not found");

    const ran = await rowsOf(request, session, connection, body);
    if (!ran) {
      return refuse("QUERY_ERROR", "The query could not be run.", {
        reason: "query_failed",
      });
    }
    const prompt = buildSummaryPrompt({
      question: sentence,
      data: ran.data,
      truncated: !!ran.truncated,
    });
    if (!prompt) {
      return refuse("QUERY_ERROR", "The query returned no rows.", {
        reason: "no_rows",
      });
    }
    if (prompt === "too_wide") {
      return refuse("QUERY_ERROR", "The result is too wide to send.", {
        reason: "too_wide",
      });
    }
    const { system, sent, cut, cellsCut } = prompt;
    const answer = await askProvider(
      request,
      session,
      { system, prompt: prompt.prompt, model: chosen.model },
      { connectionId, chartType, as: "summary" },
    ).catch(withoutWords);
    const summary = answer.trim();
    if (!summary) {
      return refuse("QUERY_ERROR", "The answer was empty.", {
        reason: "no_summary",
      });
    }
    return apiSuccess({ summary, sent, cut, cellsCut });
  } catch (e) {
    // Turned off while the query ran.
    if (e instanceof SummariesOffError) return switchedOff();
    return sentenceFailure(request, e);
  }
}
