/**
 * The graph connector's query builder (#1696): picks in, Cypher text out.
 *
 * Every name is quoted with backticks, doubled inside. A selector filter is a
 * `$param_<name>` token cast to the property's type: the driver binds it when
 * the query runs, and `coerce-params.ts` turns only JS numbers into Integers,
 * so a date or text selector aimed at a number property would otherwise
 * compare as a string and silently match nothing. A typed value (#2837) is
 * checked here again and written by `literal`, nowhere else. A date compares
 * by whole day, typed or selected, in the database's zone on a zoned property.
 */

import {
  dayRange,
  FILTER_OPERATORS,
  fieldsClauses,
  freshName,
  limitClause,
  orderClause,
  outputNames,
  parameterToken,
  QueryBuilderRefusal,
  stepAlias,
  typedValueProblem,
  type BuilderFilter,
  type BuilderPicks,
  type FieldOptions,
  type QueryBuilder,
  type SchemaTerm,
  type StepOptions,
  type ValueType,
} from "@neoboard/connector-sdk";

/** A date selector may send a bare day or a full ISO instant; datetime()
 * reads both, where date() refuses the instant. */
const dayOf = (p: string) => `date(datetime(${p}))`;

/** On a zoned property an instant is the day it is in the database's zone; a
 * plain day, read in that zone, stays that day. */
const zonedDayOf = (p: string) =>
  `date(datetime({datetime: datetime(${p}), timezone: datetime().timezone}))`;

/** A day as the value a property of this date type is compared with. */
const DAY_AS: Record<string, (day: string) => string> = {
  Date: (day) => day,
  DateTime: (day) => `datetime({date: ${day}})`,
  LocalDateTime: (day) => `localdatetime({date: ${day}})`,
};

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
  Date: dayOf,
  DateTime: zonedDayOf,
  LocalDateTime: dayOf,
};
const NUMERIC = new Set(["Long", "Integer", "Double", "Float"]);
const DATES = new Set(Object.keys(DAY_AS));
const INTEGERS = new Set(["Long", "Integer"]);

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

const INT64_MIN = BigInt("-9223372036854775808");
const INT64_MAX = BigInt("9223372036854775807");

/**
 * A checked number with every digit it was typed with. Cypher refuses an
 * integer past 64 bits, so there it goes as a float, and past a float as
 * infinity. On an integer property one whose float is the 64-bit limit goes as
 * infinity too: Cypher rounds the largest integer up to it and calls them equal.
 * ponytail: so a decimal past 64 bits on that property is on the wrong side of
 * such a number; a comparison per operator would tell them apart.
 */
function numberLiteral(value: string, integers: boolean): string {
  const sign = value.startsWith("-") ? "-" : "";
  const [int, fraction = ""] = value.replace(/^[+-]/, "").split(".");
  // A leading zero would read as another base, or not at all.
  const whole = int.replace(/^0+(?=\d)/, "") || "0";
  const infinity = `(${sign}1.0 / 0.0)`;
  const n = BigInt(sign + whole);
  const fits = n >= INT64_MIN && n <= INT64_MAX;
  if (fits && /^0*$/.test(fraction)) return sign + whole;
  const float = `${sign}${whole}.${fraction || "0"}`;
  const rounded = Number(float);
  const collides = integers && !fits && Math.abs(rounded) === 2 ** 63;
  return Number.isFinite(rounded) && !collides ? float : infinity;
}

/** Text as a quoted Cypher string: the only two characters that end or escape it. */
const textLiteral = (value: string): string =>
  "'" +
  value.replaceAll("\\", String.raw`\\`).replaceAll("'", String.raw`\'`) +
  "'";

/**
 * A typed value as Cypher, the one place a value becomes query text (#2837).
 * It is checked again right before it is written.
 */
function literal(field: string, type: string, value: string): string {
  const valueType = valueTypeOf(type)!;
  const problem = typedValueProblem(valueType, value);
  if (problem) {
    throw new QueryBuilderRefusal(`The value for "${field}" ${problem}`);
  }
  if (valueType === "number") {
    return numberLiteral(value, INTEGERS.has(type));
  }
  if (valueType === "boolean") return value === "true" ? "true" : "false";
  if (valueType === "date") return `date(${textLiteral(value)})`;
  return textLiteral(value);
}

/**
 * An integer property against a number whose fraction a float loses: compared
 * with the whole number below it instead. A row with no value matches none of
 * them, `!=` included. Any other fraction is compared as a float, as the
 * property may hold decimals too: its type is read from a sample.
 * ponytail: with such a value (17 digits or so) a decimal between it and that
 * whole number is on the wrong side. Below 2^53, comparing with the rounded
 * number and choosing the operator by which way it rounded would be right.
 */
function fractionTest(
  field: string,
  op: BuilderFilter["op"],
  value: string,
): string {
  const whole = BigInt(value.replace(/^[+-]/, "").split(".")[0] || "0");
  const floor = value.startsWith("-") ? -whole - BigInt(1) : whole;
  const below = numberLiteral(floor.toString(), true);
  const tests: Record<BuilderFilter["op"], string> = {
    "=": "false",
    "!=": `${field} IS NOT NULL`,
    "<": `${field} <= ${below}`,
    "<=": `${field} <= ${below}`,
    ">": `${field} > ${below}`,
    ">=": `${field} > ${below}`,
  };
  return tests[op];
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

/** `field op expr`; on a date property `expr` is a Date and the whole day counts. */
function comparison(
  field: string,
  op: BuilderFilter["op"],
  type: string,
  expr: string,
): string {
  const day = DAY_AS[type];
  if (!day) return `${field} ${FILTER_OPERATORS[op]} ${expr}`;
  return dayRange(op, field, day(expr), day(`${expr} + duration('P1D')`));
}

/**
 * A selector's filter holds when it is empty (null) or the comparison does, as
 * a selector set to "empty means no filter" binds null (#2628). A typed value
 * is always compared.
 */
function filterTest(f: BuilderFilter, type: string): string {
  const cast = CAST[type];
  if (!cast) {
    throw new QueryBuilderRefusal(`"${f.field}" has no type a filter can use`);
  }
  const field = `${stepAlias(f.step)}.${q(f.field)}`;
  if (f.value !== undefined) {
    const value = literal(f.field, type, f.value);
    const lost =
      /\.\d*[1-9]/.test(f.value) && Number.isInteger(Number(f.value));
    if (INTEGERS.has(type) && lost) {
      return fractionTest(field, f.op, f.value);
    }
    return comparison(field, f.op, type, value);
  }
  const param = parameterToken(f.parameter);
  return `(${param} IS NULL OR ${comparison(field, f.op, type, cast(param))})`;
}

function whereOf(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const entities = [picks.path.start, ...picks.path.steps.map((s) => s.entity)];
  const tests = (picks.filters ?? []).map((f) =>
    filterTest(f, propertyType(terms, entities[f.step], f.field) ?? ""),
  );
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
    typedValues: true,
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
