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
  FILTER_OPERATORS,
  fieldsClauses,
  freshName,
  limitClause,
  orderClause,
  outputNames,
  parameterToken,
  QueryBuilderRefusal,
  stepAlias,
  type BuilderPicks,
  type FieldOptions,
  type QueryBuilder,
  type SchemaTerm,
  type StepOptions,
  type ValueType,
} from "@neoboard/connector-sdk";

/**
 * The Cypher that reads a parameter as a property of this type. A number is
 * read as a float, which compares with Integer and Float properties by value
 * and keeps a fraction (`toInteger` cut 30.5 to 30); text that is no number
 * reads as null, so it matches no row. Time and LocalTime are left out: a
 * date selector cannot be read as a time of day, and `time()` raises on it.
 */
const CAST: Record<string, (p: string) => string> = {
  Long: (p) => `toFloat(${p})`,
  Integer: (p) => `toFloat(${p})`,
  Double: (p) => `toFloat(${p})`,
  Float: (p) => `toFloat(${p})`,
  String: (p) => `toString(${p})`,
  Boolean: (p) => `toBoolean(${p})`,
  // A date selector may send a bare day or a full ISO instant; datetime()
  // reads both, where date() refuses the instant.
  Date: (p) => `date(datetime(${p}))`,
  DateTime: (p) => `datetime(${p})`,
  LocalDateTime: (p) => `localdatetime(datetime(${p}))`,
};
const NUMERIC = new Set(["Long", "Integer", "Double", "Float"]);
const DATES = new Set(["Date", "DateTime", "LocalDateTime"]);

function valueTypeOf(type: string | undefined): ValueType | undefined {
  if (type === undefined || !(type in CAST)) return undefined;
  if (NUMERIC.has(type)) return "number";
  if (DATES.has(type)) return "date";
  return type === "Boolean" ? "boolean" : "text";
}

/**
 * A name as a quoted identifier. A backslash is refused: Neo4j reads
 * ``` inside a quoted identifier as a backtick, which would end the
 * quote (measured on 5.26, see `quoteIdent` in the schema reader). So is
 * `$param_`, which the text rewrite would take for a parameter.
 */
function q(name: string): string {
  if (name.includes("\\")) {
    throw new QueryBuilderRefusal(
      `"${name}" holds a backslash, which Cypher cannot quote`,
    );
  }
  if (name.includes("$param_")) {
    throw new QueryBuilderRefusal(
      `"${name}" holds "$param_" and cannot be used`,
    );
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

/**
 * Every property can be grouped and listed; a filter needs a type it can
 * cast to, a measure a number.
 */
function fieldOptions(terms: SchemaTerm[], entity: string): FieldOptions[] {
  return terms.flatMap((t) => {
    if (t.kind !== "property" || t.parentKey !== `entity:${entity}`) return [];
    if (t.key.includes("\\")) return [];
    return [
      {
        field: t.key,
        group: true,
        filter: t.type !== undefined && t.type in CAST,
        valueType: valueTypeOf(t.type),
        measures: NUMERIC.has(t.type ?? "")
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

/**
 * Each filter holds when its selector is empty (null) or the comparison does,
 * as a selector set to "empty means no filter" binds null (#2628).
 */
function whereOf(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const entities = [picks.path.start, ...picks.path.steps.map((s) => s.entity)];
  const tests = (picks.filters ?? []).map((f) => {
    const type = propertyType(terms, entities[f.step], f.field) ?? "";
    const cast = CAST[type];
    if (!cast) {
      throw new QueryBuilderRefusal(
        `"${f.field}" has no type a filter can use`,
      );
    }
    const param = parameterToken(f.parameter);
    return `(${param} IS NULL OR ${stepAlias(f.step)}.${q(f.field)} ${FILTER_OPERATORS[f.op]} ${cast(param)})`;
  });
  return tests.length > 0 ? ` WHERE ${tests.join(" AND ")}` : "";
}

const at = (step: number, field: string) => `${stepAlias(step)}.${q(field)}`;

function fieldsQuery(
  head: string,
  picks: Extract<BuilderPicks, { shape: "fields" }>,
  names: string[],
): string {
  const { columns, order } = fieldsClauses(picks, names, at, q);
  return `${head} RETURN DISTINCT ${columns} ORDER BY ${order}${limitClause(picks.rows)}`;
}

type Measured = Exclude<BuilderPicks, { shape: "fields" | "path" }>;

/**
 * Each entity once per group: duplicates go before the aggregate. A count can
 * say so in one call; the others take the distinct (entity, value) rows first,
 * under generated names that no output name can be.
 */
function measureQuery(head: string, picks: Measured): string {
  const names = outputNames(picks);
  const m = picks.measure;
  const measure = q(names.measure!);
  const grouped = picks.shape === "measureByGroup";
  const order = grouped
    ? orderClause(picks.sort, names.group!, names.measure!, q) +
      limitClause(picks.rows)
    : "";

  if (m.fn === "count") {
    const counted = `count(DISTINCT ${stepAlias(m.step)}) AS ${measure}`;
    if (!grouped) return `${head} RETURN ${counted}`;
    return `${head} RETURN ${at(picks.group.step, picks.group.field)} AS ${q(names.group!)}, ${counted}${order}`;
  }

  const taken = new Set(
    [names.group, names.measure].filter(Boolean) as string[],
  );
  const [g, k, v] = ["_g", "_k", "_v"].map((n) => freshName(n, taken));
  const entity = `${stepAlias(m.step)} AS ${k}`;
  const value = `${at(m.step, m.field)} AS ${v}`;
  if (!grouped) {
    return `${head} WITH DISTINCT ${entity}, ${value} RETURN ${m.fn}(${v}) AS ${measure}`;
  }
  const group = `${at(picks.group.step, picks.group.field)} AS ${g}`;
  return (
    `${head} WITH DISTINCT ${group}, ${entity}, ${value} ` +
    `RETURN ${g} AS ${q(names.group!)}, ${m.fn}(${v}) AS ${measure}${order}`
  );
}

function build(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const head = matchOf(picks) + whereOf(picks, terms);
  if (picks.shape === "path") {
    return `${head} RETURN p${limitClause(picks.rows ?? 50)}`;
  }
  if (picks.shape === "fields") {
    return fieldsQuery(head, picks, outputNames(picks).fields!);
  }
  return measureQuery(head, picks);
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
