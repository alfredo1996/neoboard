import type { SchemaTerm } from "../schema/terms";
import type {
  BuilderPath,
  BuilderPicks,
  FieldRef,
  PathStep,
  QueryBuilder,
  StepOptions,
} from "./types";
import { typedValueProblem } from "./values";

/** A name holding this would be rewritten as a parameter inside query text. */
const RESERVED = "$param_";

const parentOf = (entity: string) => `entity:${entity}`;
const hasEntity = (terms: SchemaTerm[], key: string) =>
  terms.some((t) => t.kind === "entity" && t.key === key);

/** Does a join of the relationship take `from` to the step's entity? */
function joinFits(terms: SchemaTerm[], from: string, step: PathStep) {
  const rel = terms.find(
    (t) => t.kind === "relationship" && t.key === step.relationship,
  );
  return rel?.joins?.some((j) =>
    step.direction === "out"
      ? j.from === from && j.to === step.entity
      : j.to === from && j.from === step.entity,
  );
}

/**
 * What can be followed from `entity`: each relationship the caller can see
 * whose join leaves or reaches it, landing on an entity the caller can see.
 * Joins come from `terms` (the connector's own); names from `visible`.
 */
export function followOptions(
  entity: string,
  terms: SchemaTerm[],
  visible: SchemaTerm[],
): PathStep[] {
  const out: PathStep[] = [];
  for (const rel of visible) {
    if (rel.kind !== "relationship" || rel.key.includes(RESERVED)) continue;
    const joins =
      terms.find((t) => t.kind === "relationship" && t.key === rel.key)
        ?.joins ?? [];
    for (const j of joins) {
      const ends: Array<[PathStep["direction"], string, string]> = [
        ["out", j.from, j.to],
        ["in", j.to, j.from],
      ];
      for (const [direction, here, there] of ends) {
        if (
          here === entity &&
          hasEntity(visible, there) &&
          !there.includes(RESERVED)
        ) {
          out.push({ relationship: rel.key, direction, entity: there });
        }
      }
    }
  }
  return out;
}

export interface CheckContext {
  /** The connector's own terms: joins and keys, hidden or not. */
  terms: SchemaTerm[];
  /** What the caller may see; every PICKED name must be here. */
  visible: SchemaTerm[];
  builder: QueryBuilder;
}

function pathProblem(path: BuilderPath, { terms, visible }: CheckContext) {
  let here = path.start;
  const names = [path.start, ...path.steps.map((s) => s.entity)];
  for (const name of names) {
    if (!hasEntity(visible, name)) return `The Model has no entity "${name}"`;
  }
  for (const step of path.steps) {
    const known = visible.some(
      (t) => t.kind === "relationship" && t.key === step.relationship,
    );
    if (!known) return `The Model has no relationship "${step.relationship}"`;
    if (!joinFits(terms, here, step)) {
      return `"${step.relationship}" does not join "${here}" to "${step.entity}" that way`;
    }
    here = step.entity;
  }
  return undefined;
}

type Role = "group" | "filter" | "measure";

function fieldProblem(
  ref: FieldRef,
  role: Role,
  fn: string | undefined,
  entities: string[],
  options: StepOptions[],
  visible: SchemaTerm[],
) {
  const entity = entities[ref.step];
  const shown = visible.some(
    (t) =>
      t.kind === "property" &&
      t.key === ref.field &&
      t.parentKey === parentOf(entity),
  );
  if (!shown) return `"${entity}" has no field "${ref.field}"`;
  const offered = options[ref.step]?.fields.find((f) => f.field === ref.field);
  const ok =
    role === "measure"
      ? offered?.measures.includes(fn as never)
      : offered?.[role];
  if (ok) return undefined;
  const what = role === "measure" ? `take ${fn} of` : `${role} by`;
  return `This connection cannot ${what} "${ref.field}"`;
}

function fieldRefsOf(picks: BuilderPicks): FieldRef[] {
  const refs: FieldRef[] = [...(picks.filters ?? [])];
  if (picks.shape === "measureByGroup") refs.push(picks.group);
  if (picks.shape === "fields") refs.push(...picks.fields);
  if (
    (picks.shape === "measure" || picks.shape === "measureByGroup") &&
    picks.measure.fn !== "count"
  ) {
    refs.push(picks.measure);
  }
  return refs;
}

function declaredProblem(picks: BuilderPicks, builder: QueryBuilder) {
  const s = builder.steps;
  if (picks.path.steps.length > 0 && !s.follow) {
    return "This connection cannot follow relationships";
  }
  if (picks.filters?.length && !s.filter) {
    return "This connection cannot filter";
  }
  if (picks.filters?.some((f) => f.value !== undefined) && !s.typedValues) {
    return "This connection cannot filter by a typed value";
  }
  if (picks.shape === "path" && !s.path) {
    return "This connection cannot return a path";
  }
  if (picks.sort && !s.sort) return "This connection cannot sort";
  if (picks.rows !== undefined && !s.rows) {
    return "This connection cannot limit rows";
  }
  if (
    (picks.shape === "measure" || picks.shape === "measureByGroup") &&
    !s.measures.includes(picks.measure.fn)
  ) {
    return `This connection cannot ${picks.measure.fn}`;
  }
  return undefined;
}

/** Each typed value against its field's own value type (#2837). */
function valueProblem(picks: BuilderPicks, options: StepOptions[]) {
  for (const f of picks.filters ?? []) {
    if (f.value === undefined) continue;
    const type = options[f.step]?.fields.find(
      (x) => x.field === f.field,
    )?.valueType;
    const problem = type
      ? typedValueProblem(type, f.value)
      : "cannot be typed for this field";
    if (problem) return `The value for "${f.field}" ${problem}`;
  }
  return undefined;
}

function measureProblem(
  picks: BuilderPicks,
  entities: string[],
  options: StepOptions[],
  visible: SchemaTerm[],
) {
  if (picks.shape !== "measure" && picks.shape !== "measureByGroup") {
    return undefined;
  }
  const m = picks.measure;
  if (m.fn !== "count") {
    return fieldProblem(m, "measure", m.fn, entities, options, visible);
  }
  return options[m.step]?.count
    ? undefined
    : `This connection cannot count "${entities[m.step]}"`;
}

/**
 * Why a path cannot be followed, or undefined: its names are visible, hold
 * nothing the text rewrite would catch, and every relationship joins where the
 * step says. A path with a step needs `follow` declared.
 */
export function checkPath(
  path: BuilderPath,
  ctx: CheckContext,
): string | undefined {
  const names = [
    path.start,
    ...path.steps.flatMap((s) => [s.relationship, s.entity]),
  ];
  const reserved = names.find((n) => n.includes(RESERVED));
  if (reserved) return `"${reserved}" holds "${RESERVED}" and cannot be used`;
  if (path.steps.length > 0 && !ctx.builder.steps.follow) {
    return "This connection cannot follow relationships";
  }
  return pathProblem(path, ctx);
}

/**
 * Why `picks` cannot be built, or undefined. Every picked name must be in the
 * caller's visible Model; the steps and the fields must be what the connector
 * declares. Pure: nothing is read from a database.
 */
export function checkPicks(
  picks: BuilderPicks,
  ctx: CheckContext,
): string | undefined {
  const entities = [picks.path.start, ...picks.path.steps.map((s) => s.entity)];
  const reserved = fieldRefsOf(picks).find((r) => r.field.includes(RESERVED));
  if (reserved) {
    return `"${reserved.field}" holds "${RESERVED}" and cannot be used`;
  }
  const early =
    declaredProblem(picks, ctx.builder) ?? checkPath(picks.path, ctx);
  if (early) return early;

  const options = ctx.builder.options(picks.path, ctx.terms);
  const roles: Array<[FieldRef[], Role]> = [
    [picks.filters ?? [], "filter"],
    [picks.shape === "measureByGroup" ? [picks.group] : [], "group"],
    [picks.shape === "fields" ? picks.fields : [], "group"],
  ];
  for (const [refs, role] of roles) {
    for (const ref of refs) {
      const problem = fieldProblem(
        ref,
        role,
        undefined,
        entities,
        options,
        ctx.visible,
      );
      if (problem) return problem;
    }
  }
  return (
    valueProblem(picks, options) ??
    measureProblem(picks, entities, options, ctx.visible)
  );
}
