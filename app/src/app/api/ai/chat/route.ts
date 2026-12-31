import { z } from "zod";
import { getConnector } from "@neoboard/connection";
import { apiSuccess } from "@/lib/api/api-response";
import {
  buildChatPrompt,
  chatChartTypes,
  chatWrites,
  readChatAnswer,
  termsFound,
} from "@/lib/ai/generate-query";
import {
  askProvider,
  bodySchema,
  readSentence,
  refuse,
  refusedCall,
  sendableModel,
  sentenceFailure,
  type Session,
} from "@/lib/ai/sentence-route";
import { getProviderRow } from "@/lib/ai/store";
import { usableConnections } from "@/lib/ontology/concepts";
import { getCompatibleChartTypes } from "@/lib/plugin/chart-helpers";

/** ponytail: ceiling on the query sent back; the Model already takes 36k. */
const MAX_QUERY = 8_000;

const chatSchema = bodySchema.extend({
  /** One of the ticked models (#2854); absent: the first ticked. */
  model: z.string().min(1).max(200).optional(),
  /** The person picked `chartType`; the AI does not choose another. */
  picked: z.boolean(),
  /** The query in the editor, hand edits included. */
  query: z
    .string()
    .trim()
    .max(MAX_QUERY, "The query in the editor is too long to send.")
    .default(""),
  /** The dashboard's filter names. Never their values. */
  filters: z
    .array(z.string().regex(/^\w+$/).max(100))
    .max(100, "The dashboard has too many filter names to send.")
    .default([]),
});

/**
 * The model that answers (#2854): the one asked for only if the tenant's admin
 * ticked it, else the first ticked. None ticked: the typed one (undefined).
 */
async function chosenModel(tenantId: string, asked: string | undefined) {
  const ticked = (await getProviderRow(tenantId))?.models ?? [];
  const model = asked ?? ticked[0]?.id;
  if (asked && !ticked.some((m) => m.id === asked)) {
    return {
      refused: refuse("BAD_REQUEST", "That model is not offered.", {
        reason: "model_not_offered",
      }),
    };
  }
  return { model };
}

/** The chart types this connection's connector can feed. */
async function chartsOf(session: Session, connectionId: string) {
  const [connection] = await usableConnections(session, [connectionId]);
  return chatChartTypes(
    getCompatibleChartTypes(connection && getConnector(connection.type)),
  );
}

/**
 * POST: one question in; a chart type, one query and one line out (#2845).
 * One request per question: no earlier messages, no rows, no filter values.
 * Runs no query.
 */
export async function POST(request: Request) {
  try {
    const asked = await readSentence(request, chatSchema);
    if (asked.refused) return asked.refused;
    const { session, body } = asked;
    const { connectionId, chartType, picked, query, filters, sentence } = body;
    if (!chatWrites(chartType)) {
      return refuse("BAD_REQUEST", "The chat does not write this chart yet.", {
        reason: "chart_not_written",
      });
    }

    const refused = await refusedCall(session);
    if (refused) return refused;
    const chosen = await chosenModel(session.tenantId, body.model);
    if (chosen.refused) return chosen.refused;
    const grounded = await sendableModel(session, connectionId);
    if (grounded.refused) return grounded.refused;
    const { model } = grounded;
    const charts = await chartsOf(session, connectionId);
    // The type the widget has is always one the answer may keep.
    const kept = picked || query ? [chartType] : [];

    const prompt = buildChatPrompt(model, {
      sentence,
      chart: chartType,
      picked,
      query,
      charts,
      filters,
    });
    const answer = await askProvider(
      request,
      session,
      { ...prompt, model: chosen.model },
      { connectionId, chartType: kept[0] ?? "any" },
    );
    const read = readChatAnswer(answer, {
      charts: [...charts, ...kept],
      filters,
    });
    if (read.kind === "unusable") {
      return refuse("QUERY_ERROR", "The answer could not be used.", {
        reason: "unusable",
      });
    }
    if (read.kind === "cannot") return apiSuccess({ cannot: read.why });
    return apiSuccess({
      chart: read.chart,
      query: read.query,
      says: read.says,
      terms: termsFound(read.query, model.terms),
    });
  } catch (e) {
    return sentenceFailure(request, e);
  }
}
