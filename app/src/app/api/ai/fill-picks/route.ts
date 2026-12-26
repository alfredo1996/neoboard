import { getConnector, type SchemaTerm } from "@neoboard/connection";
import { apiError, apiSuccess } from "@/lib/api/api-response";
import { notFound } from "@/lib/api/api-utils";
import { buildFillPrompt, readFill } from "@/lib/ai/fill-picks";
import {
  askProvider,
  readSentence,
  refuse,
  refusedCall,
  sendableModel,
  sentenceFailure,
  type SentenceBody,
  type Session,
} from "@/lib/ai/sentence-route";
import { getVisibleModel } from "@/lib/ontology/visible-model";
import { canBuildFor, shapesFor } from "@/lib/query-builder/build-state";

const cannotDraw = () =>
  refuse(
    "BAD_REQUEST",
    "Build writes nothing for this chart on this connection.",
    { reason: "cannot_draw" },
  );

/** What the picks are checked against, or why Build has nothing to fill. */
async function buildable(
  session: Session,
  { connectionId, chartType }: SentenceBody,
) {
  if (!canBuildFor(chartType)) return { refused: cannotDraw() };
  const model = await getVisibleModel(session, connectionId);
  if (!model) return { refused: notFound("Connection not found") };
  const builder = getConnector(model.type)?.queryBuilder;
  if (!builder || shapesFor(chartType, builder.steps).length === 0) {
    return { refused: cannotDraw() };
  }
  const visible = model.visible as SchemaTerm[];
  return { ctx: { terms: model.terms, visible, builder } };
}

/**
 * POST: one sentence in, the query builder's picks out (#2663), or the part of
 * the sentence the picks cannot say. Writes no query and reads no rows.
 */
export async function POST(request: Request) {
  try {
    const asked = await readSentence(request);
    if (asked.refused) return asked.refused;
    const { session, body } = asked;
    const { connectionId, chartType, sentence } = body;

    const checked = await buildable(session, body);
    if (checked.refused) return checked.refused;
    const refused = await refusedCall(session);
    if (refused) return refused;
    const grounded = await sendableModel(session, connectionId);
    if (grounded.refused) return grounded.refused;

    const { ctx } = checked;
    const answer = await askProvider(
      request,
      session,
      buildFillPrompt(grounded.model, chartType, sentence, ctx.builder.steps),
      { connectionId, chartType, as: "picks" },
    );
    let fill;
    try {
      fill = readFill(answer, { sentence, chartType, ctx });
    } catch (e) {
      // A builder's bug, and its words may name picks: only its kind is logged.
      console.error("[fill-picks]", e instanceof Error ? e.name : typeof e);
      return apiError("INTERNAL_ERROR", "Internal server error");
    }
    if (fill.kind === "invalid") {
      return refuse("QUERY_ERROR", "The answer was not picks.", {
        reason: "not_picks",
      });
    }
    if (fill.kind === "misfit") {
      return apiSuccess({ misfit: { part: fill.part, reason: fill.reason } });
    }
    return apiSuccess({ picks: fill.picks, unsaidRows: fill.unsaidRows });
  } catch (e) {
    // safeMessage: an error here may echo a picked name; the log has it.
    return sentenceFailure(request, e, { safeMessage: true });
  }
}
