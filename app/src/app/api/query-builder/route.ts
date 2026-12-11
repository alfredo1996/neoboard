import { z } from "zod";
import {
  checkPath,
  checkPicks,
  followOptions,
  getConnector,
  MAX_RELATIONSHIPS,
  parsePath,
  parsePicks,
  type SchemaTerm,
} from "@neoboard/connection";
import { requireSession } from "@/lib/auth/session";
import { apiError, apiSuccess } from "@/lib/api/api-response";
import {
  badRequest,
  forbidden,
  handleRouteError,
  notFound,
  readJsonBody,
  validateBody,
} from "@/lib/api/api-utils";
import { GroundingStructureUnavailableError } from "@/lib/ontology/grounding";
import { getVisibleModel } from "@/lib/ontology/visible-model";

/**
 * The query builder (#1696): what can be picked for a path, and the query
 * text for a set of picks. It reads no data and sends nothing outside
 * NeoBoard, so it writes no audit row and has no rate limit. Nothing here is
 * ever logged: the picks and the text name the caller's own Model.
 */
const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("options"),
    connectionId: z.string().min(1),
    path: z.unknown().optional(),
  }),
  z.object({
    action: z.literal("build"),
    connectionId: z.string().min(1),
    picks: z.unknown(),
  }),
]);

/** A name a creator may pick: nothing the text rewrite would take for a parameter. */
const offered = (key: string) => !key.includes("$param_");

export async function POST(request: Request) {
  try {
    const session = await requireSession();
    if (session.role === "reader") return forbidden();
    const parsed = validateBody(bodySchema, await readJsonBody(request));
    if (!parsed.success) return parsed.response;
    const body = parsed.data;

    const model = await getVisibleModel(session, body.connectionId);
    if (!model) return notFound("Connection not found");
    const builder = getConnector(model.type)?.queryBuilder;
    if (!builder) return badRequest("This connection has no query builder");
    // OntologyTerm.kind is typed `string`; the connector's own terms made it.
    const visible = model.visible as SchemaTerm[];
    const ctx = { terms: model.terms, visible, builder };

    if (body.action === "build") {
      const picks = parsePicks(body.picks);
      if (!picks.ok) return badRequest(picks.error);
      const problem = checkPicks(picks.picks, ctx);
      if (problem) return badRequest(problem);
      try {
        return apiSuccess({ query: builder.build(picks.picks, model.terms) });
      } catch (e) {
        // A name the connector cannot write: its own message, never the picks.
        return badRequest((e as Error).message);
      }
    }

    const nameOf = (kind: string, key: string, parentKey = "") =>
      model.visible.find(
        (t) => t.kind === kind && t.key === key && t.parentKey === parentKey,
      )?.displayName ?? "";
    const entities = model.visible
      .filter((t) => t.kind === "entity" && offered(t.key))
      .map((t) => ({ entity: t.key, displayName: t.displayName }));
    if (body.path === undefined) {
      return apiSuccess({
        steps: builder.steps,
        entities,
        follow: [],
        path: [],
      });
    }

    const path = parsePath(body.path);
    if (!path.ok) return badRequest(path.error);
    const problem = checkPath(path.path, ctx);
    if (problem) return badRequest(problem);

    const last = path.path.steps.at(-1)?.entity ?? path.path.start;
    const canFollow =
      builder.steps.follow && path.path.steps.length < MAX_RELATIONSHIPS;
    const follow = canFollow
      ? followOptions(last, model.terms, visible).map((f) => ({
          ...f,
          displayName: nameOf("relationship", f.relationship),
          entityDisplayName: nameOf("entity", f.entity),
        }))
      : [];
    // The connector offers from its own terms, keys included; only what the
    // caller may see (and what could be written) goes out.
    const visibleField = (entity: string, field: string) =>
      offered(field) &&
      model.visible.some(
        (t) =>
          t.kind === "property" &&
          t.key === field &&
          t.parentKey === `entity:${entity}`,
      );
    const steps = builder.options(path.path, model.terms).map((s) => ({
      entity: s.entity,
      displayName: nameOf("entity", s.entity),
      count: s.count,
      fields: s.fields
        .filter((f) => visibleField(s.entity, f.field))
        .map((f) => ({
          ...f,
          displayName: nameOf("property", f.field, `entity:${s.entity}`),
        })),
    }));
    return apiSuccess({ steps: builder.steps, entities, follow, path: steps });
  } catch (e) {
    if (e instanceof GroundingStructureUnavailableError) {
      return apiError(
        "CONNECTOR_UNAVAILABLE",
        "The connection's structure cannot be read.",
        { reason: "structure" },
      );
    }
    return handleRouteError(e);
  }
}
