import { z } from "zod";
import {
  checkPath,
  checkPicks,
  followOptions,
  getConnector,
  MAX_RELATIONSHIPS,
  parsePath,
  parsePicks,
  QueryBuilderRefusal,
  type BuilderPath,
  type QueryBuilder,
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
import {
  getVisibleModel,
  type VisibleModel,
} from "@/lib/ontology/visible-model";

/**
 * The query builder (#1696): what can be picked for a path, and the query
 * text for a set of picks. It reads no rows and writes no audit row; it has no
 * rate limit. It reads the connection's structure (never its data) through
 * the same five-minute schema cache as the Model pane, so a cache miss
 * contacts the database once, outside the query scheduler. Nothing here is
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

interface Ask {
  model: VisibleModel;
  builder: QueryBuilder;
  /** OntologyTerm.kind is typed `string`; the connector's own terms made it. */
  visible: SchemaTerm[];
}

function buildText(picksInput: unknown, { model, builder, visible }: Ask) {
  const picks = parsePicks(picksInput);
  if (!picks.ok) return badRequest(picks.error);
  const problem = checkPicks(picks.picks, {
    terms: model.terms,
    visible,
    builder,
  });
  if (problem) return badRequest(problem);
  try {
    return apiSuccess({ query: builder.build(picks.picks, model.terms) });
  } catch (e) {
    // Only a name the connector refuses to write is the caller's to hear about;
    // anything else is a bug in the builder and stays a 500.
    if (e instanceof QueryBuilderRefusal) return badRequest(e.message);
    throw e;
  }
}

const displayNameOf = (
  model: VisibleModel,
  kind: string,
  key: string,
  parentKey = "",
) =>
  model.visible.find(
    (t) => t.kind === kind && t.key === key && t.parentKey === parentKey,
  )?.displayName ?? "";

const startEntities = (model: VisibleModel) =>
  model.visible
    .filter((t) => t.kind === "entity" && offered(t.key))
    .map((t) => ({ entity: t.key, displayName: t.displayName }));

/** What can be followed from the end of the path. */
function followOf(path: BuilderPath, { model, builder, visible }: Ask) {
  const last = path.steps.at(-1)?.entity ?? path.start;
  const canFollow =
    builder.steps.follow && path.steps.length < MAX_RELATIONSHIPS;
  if (!canFollow) return [];
  return followOptions(last, model.terms, visible).map((f) => ({
    ...f,
    displayName: displayNameOf(model, "relationship", f.relationship),
    entityDisplayName: displayNameOf(model, "entity", f.entity),
  }));
}

/**
 * The connector offers from its own terms, keys included; only what the
 * caller may see (and what could be written) goes out.
 */
function fieldsOf(path: BuilderPath, { model, builder }: Ask) {
  const visibleField = (entity: string, field: string) =>
    offered(field) &&
    model.visible.some(
      (t) =>
        t.kind === "property" &&
        t.key === field &&
        t.parentKey === `entity:${entity}`,
    );
  return builder.options(path, model.terms).map((s) => ({
    entity: s.entity,
    displayName: displayNameOf(model, "entity", s.entity),
    count: s.count,
    fields: s.fields
      .filter((f) => visibleField(s.entity, f.field))
      .map((f) => ({
        ...f,
        displayName: displayNameOf(
          model,
          "property",
          f.field,
          `entity:${s.entity}`,
        ),
      })),
  }));
}

function optionsFor(pathInput: unknown, ask: Ask) {
  const { model, builder, visible } = ask;
  const entities = startEntities(model);
  if (pathInput === undefined) {
    return apiSuccess({ steps: builder.steps, entities, follow: [], path: [] });
  }
  const path = parsePath(pathInput);
  if (!path.ok) return badRequest(path.error);
  const problem = checkPath(path.path, {
    terms: model.terms,
    visible,
    builder,
  });
  if (problem) return badRequest(problem);
  return apiSuccess({
    steps: builder.steps,
    entities,
    follow: followOf(path.path, ask),
    path: fieldsOf(path.path, ask),
  });
}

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
    const ask: Ask = { model, builder, visible: model.visible as SchemaTerm[] };

    return body.action === "build"
      ? buildText(body.picks, ask)
      : optionsFor(body.path, ask);
  } catch (e) {
    if (e instanceof GroundingStructureUnavailableError) {
      return apiError(
        "CONNECTOR_UNAVAILABLE",
        "The connection's structure cannot be read.",
        { reason: "structure" },
      );
    }
    // safeMessage: an error here may echo a picked name; the log has it.
    return handleRouteError(e, "Internal server error", { safeMessage: true });
  }
}
