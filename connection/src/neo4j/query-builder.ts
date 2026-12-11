/**
 * The graph connector's query builder (#1696): picks in, Cypher text out.
 *
 * Every name is quoted with backticks, doubled inside. A filter is a
 * `$param_<name>` token cast to the property's type, never a value: the
 * driver binds it when the query runs, and `coerce-params.ts` turns only JS
 * numbers into Integers, so a date or text selector aimed at a number
 * property would otherwise compare as a string and silently match nothing.
 */

import {
  freshName,
  outputNames,
  parameterToken,
  stepAlias,
  type BuilderPicks,
  type FieldOptions,
  type FilterOp,
  type QueryBuilder,
  type SchemaTerm,
  type StepOptions,
} from "@neoboard/connector-sdk";

/** The Cypher that reads a parameter as a property of this type. */
const CAST: Record<string, (p: string) => string> = {
  Long: (p) => `toInteger(${p})`,
  Integer: (p) => `toInteger(${p})`,
  Double: (p) => `toFloat(${p})`,
  Float: (p) => `toFloat(${p})`,
  String: (p) => `toString(${p})`,
  Boolean: (p) => `toBoolean(${p})`,
  // A date selector may send a bare day or a full ISO instant; datetime()
  // reads both, where date() refuses the instant.
  Date: (p) => `date(datetime(${p}))`,
  DateTime: (p) => `datetime(${p})`,
  LocalDateTime: (p) => `localdatetime(datetime(${p}))`,
  Time: (p) => `time(${p})`,
  LocalTime: (p) => `localtime(${p})`,
};
const NUMERIC = new Set(["Long", "Integer", "Double", "Float"]);
const OPS: Record<FilterOp, string> = {
  "=": "=",
  "!=": "<>",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
};

/**
 * A name as a quoted identifier. A backslash is refused: Neo4j reads
 * ``` inside a quoted identifier as a backtick, which would end the
 * quote (measured on 5.26, see `quoteIdent` in the schema reader).
 */
function q(name: string): string {
  if (name.includes("\\")) {
    throw new Error(`"${name}" holds a backslash, which Cypher cannot quote`);
  }
  return "`" + name.replaceAll("`", "``") + "`";
}

const propertyType = (terms: SchemaTerm[], entity: string, field: string) =>
  terms.find(
    (t) =>
      t.kind === "property" &&
      t.key === field &&
      t.parentKey === `entity:${entity}`,
  )?.type;

function fieldOptions(terms: SchemaTerm[], entity: string): FieldOptions[] {
  return terms.flatMap((t) => {
    if (t.kind !== "property" || t.parentKey !== `entity:${entity}`) return [];
    if (t.key.includes("\\") || !t.type || !CAST[t.type]) return [];
    return [
      {
        field: t.key,
        group: true,
        filter: true,
        measures: NUMERIC.has(t.type)
          ? (["sum", "avg", "min", "max"] as const).slice()
          : [],
      },
    ];
  });
}

/** The MATCH, with the path bound to `p` when the picks return it. */
function matchOf(picks: BuilderPicks): string {
  const { start, steps } = picks.path;
  const bind = picks.shape === "path" ? "p = " : "";
  const hops = steps.map(({ relationship, direction, entity }, i) => {
    const rel = q(relationship);
    const to = `(${stepAlias(i + 1)}:${q(entity)})`;
    return direction === "out" ? `-[:${rel}]->${to}` : `<-[:${rel}]-${to}`;
  });
  return `MATCH ${bind}(a:${q(start)})${hops.join("")}`;
}

function whereOf(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const entities = [picks.path.start, ...picks.path.steps.map((s) => s.entity)];
  const tests = (picks.filters ?? []).map((f) => {
    const type = propertyType(terms, entities[f.step], f.field) ?? "";
    const cast = CAST[type];
    if (!cast) throw new Error(`"${f.field}" has no type a filter can use`);
    return `${stepAlias(f.step)}.${q(f.field)} ${OPS[f.op]} ${cast(parameterToken(f.parameter))}`;
  });
  return tests.length > 0 ? ` WHERE ${tests.join(" AND ")}` : "";
}

const limitOf = (rows: number | undefined) =>
  rows === undefined ? "" : ` LIMIT ${rows}`;

/** Sort by the measure (largest first unless told) or the group, ties by group. */
function orderOf(
  picks: Extract<BuilderPicks, { shape: "measureByGroup" }>,
  group: string,
  measure: string,
): string {
  const { by, direction } = picks.sort ?? { by: "measure", direction: "desc" };
  const dir = direction === "desc" ? " DESC" : "";
  return by === "measure"
    ? ` ORDER BY ${q(measure)}${dir}, ${q(group)}`
    : ` ORDER BY ${q(group)}${dir}`;
}

function build(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const head = matchOf(picks) + whereOf(picks, terms);
  const at = (step: number, field: string) => `${stepAlias(step)}.${q(field)}`;
  const names = outputNames(picks);

  if (picks.shape === "path") {
    return `${head} RETURN p${limitOf(picks.rows ?? 50)}`;
  }

  if (picks.shape === "fields") {
    const cols = picks.fields.map(
      (f, i) => `${at(f.step, f.field)} AS ${q(names.fields![i])}`,
    );
    const dir = picks.sort?.direction === "desc" ? " DESC" : "";
    const order = names.fields!.map((n) => q(n) + dir).join(", ");
    return `${head} RETURN DISTINCT ${cols.join(", ")} ORDER BY ${order}${limitOf(picks.rows)}`;
  }

  const m = picks.measure;
  const measure = q(names.measure!);
  // Each entity once per group: duplicates go before the aggregate. A count
  // can say so in one call; the others take the distinct (entity, value) rows
  // first, under generated names that no output name can be.
  if (m.fn === "count") {
    const counted = `count(DISTINCT ${stepAlias(m.step)}) AS ${measure}`;
    if (picks.shape === "measure") return `${head} RETURN ${counted}`;
    return (
      `${head} RETURN ${at(picks.group.step, picks.group.field)} AS ${q(names.group!)}, ${counted}` +
      orderOf(picks, names.group!, names.measure!) +
      limitOf(picks.rows)
    );
  }

  const taken = new Set(
    [names.group, names.measure].filter(Boolean) as string[],
  );
  const [g, k, v] = ["_g", "_k", "_v"].map((n) => freshName(n, taken));
  const value = `${at(m.step, m.field)} AS ${v}`;
  const entity = `${stepAlias(m.step)} AS ${k}`;
  if (picks.shape === "measure") {
    return `${head} WITH DISTINCT ${entity}, ${value} RETURN ${m.fn}(${v}) AS ${measure}`;
  }
  const group = `${at(picks.group.step, picks.group.field)} AS ${g}`;
  return (
    `${head} WITH DISTINCT ${group}, ${entity}, ${value} ` +
    `RETURN ${g} AS ${q(names.group!)}, ${m.fn}(${v}) AS ${measure}` +
    orderOf(picks, names.group!, names.measure!) +
    limitOf(picks.rows)
  );
}

export const neo4jQueryBuilder: QueryBuilder = {
  steps: {
    follow: true,
    filter: true,
    measures: ["count", "sum", "avg", "min", "max"],
    path: true,
    sort: true,
    rows: true,
  },

  options(path, terms): StepOptions[] {
    return [path.start, ...path.steps.map((s) => s.entity)].map((entity) => ({
      entity,
      count: !entity.includes("\\"),
      fields: fieldOptions(terms, entity),
    }));
  },

  build,
};
