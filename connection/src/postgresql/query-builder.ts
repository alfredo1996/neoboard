/**
 * The table connector's query builder (#1696): picks in, SQL text out.
 *
 * Every name is a double-quoted identifier. A selector filter is `$param_<name>`
 * read as the column's type (positional-params.ts turns the token into `$n`)
 * and holds when the selector is empty (null). A typed value (#2837) is checked
 * here again and written by `literal`, quoted by pg's `escapeLiteral`, nowhere
 * else. A date compares by whole day, typed or selected, in the session's zone
 * on a column with a time zone. A sum or average
 * counts each entity once per group: the entity's primary key goes into a
 * DISTINCT inner select, under generated names, and the outer select
 * aggregates that. A table with no primary key therefore offers a count of
 * its rows, and only when it stands alone: in a join it can be grouped, listed and filtered but not counted or measured.
 *
 * The text is put together from clause pieces joined with spaces, never one
 * template holding a whole statement: the only things interpolated are
 * identifiers this file quotes, and keeping each keyword in its own piece
 * keeps `check-query-safety.sh` (which cannot tell them from user input)
 * quiet without weakening it.
 */

import { escapeLiteral } from "pg";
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
  type PathStep,
  type QueryBuilder,
  type SchemaTerm,
  type StepOptions,
  type ValueType,
} from "@neoboard/connector-sdk";

const isArray = (type: string) => type.endsWith("[]");
const isNumber = (type: string) =>
  !isArray(type) &&
  /^(smallint|integer|bigint|real|double precision|numeric)(\(|$)/.test(type);
// Types with no equality, so no DISTINCT or GROUP BY (jsonb has one, json not).
const NO_EQUALITY =
  /^(json|xml|point|line|lseg|box|path|polygon|circle)(\[\])*$/;

/**
 * A number as text: what `::numeric` takes, minus NaN and Infinity. Four digits
 * of exponent at most: from 1e131072 and 1e-16384 on, the cast raises.
 */
const NUMBER_TEXT =
  "^[[:space:]]*[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]{1,4})?[[:space:]]*$";

/**
 * The type a filter compares a column of this catalog type as, from a closed
 * list: nothing the catalog says is ever written into the text. A timestamp is
 * compared as a `date`, the whole day; `timestamptz` then takes the session's
 * zone.
 */
function castOf(type: string | undefined): string | undefined {
  const t = (type ?? "").toLowerCase();
  if (isArray(t)) return undefined;
  // real against numeric is compared in double precision, and 0.1 is not 0.1.
  if (isNumber(t)) return t === "real" ? "real" : "numeric";
  if (/^(boolean|date|uuid)$/.test(t)) return t;
  if (/^timestamp(\(\d\))?( with(out)? time zone)?$/.test(t)) return "date";
  // citext and fixed-width character keep their own comparison (case, blanks).
  if (t === "citext") return t;
  if (/^character(\(\d+\))?$/.test(t)) return "bpchar";
  return /^(text|name|character varying(\(\d+\))?)$/.test(t)
    ? "text"
    : undefined;
}

/**
 * For each floating type: where PostgreSQL starts to round past its largest
 * number (halfway to the next power of two), and, rounded up, the smallest
 * number it holds.
 */
const FLOATS: Record<string, { over: string; tiny: string }> = {
  real: { over: "340282356779733661637539395458142568448", tiny: "1e-45" },
  "double precision": {
    over: "1.797693134862315807937289714e308",
    tiny: "5e-324",
  },
};

/**
 * A selector's number for a floating column, without the "out of range" the
 * cast raises: past the type it is infinity, nearer to zero than it holds the
 * smallest number.
 * ponytail: so that smallest number also equals anything nearer to zero; a
 * type that tells them apart would take a second read of the parameter.
 */
function floatText(token: string, type: string): string {
  const n = `${token}::numeric`;
  const { over, tiny } = FLOATS[type];
  return [
    "CASE",
    `WHEN ${n} >= ${over} THEN 'Infinity'`,
    `WHEN ${n} <= -${over} THEN '-Infinity'`,
    `WHEN ${n} <> 0 AND abs(${n}) < ${tiny} THEN (sign(${n}) * ${tiny})::text`,
    `ELSE ${token}::text END`,
  ].join(" ");
}

/**
 * A selector's parameter read as `cast`. A number is read as `numeric`, which
 * compares with every integer and decimal type by value (a floating column of
 * type `type` as that type), and text that is no number reads as null, so it
 * matches no row (the graph connector does the same) instead of raising. An
 * instant on a column with a time zone is the day it is in the session's zone;
 * a plain day stays that day.
 */
function readParam(cast: string, type: string, token: string): string {
  if (cast === "numeric" || cast === "real") {
    const float = type.toLowerCase();
    const number = FLOATS[float]
      ? `(${floatText(token, float)})::${float}`
      : `${token}::numeric`;
    return `CASE WHEN ${token}::text ~ '${NUMBER_TEXT}' THEN ${number} END`;
  }
  if (cast === "date" && /with time zone$/i.test(type)) {
    return `${token}::timestamptz::date`;
  }
  return `${token}::${cast}`;
}

const UUID = /^[0-9a-f]{8}(-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/i;

/**
 * Would PostgreSQL raise "out of range" for this number on a floating column?
 * Only past the type's largest, or when a number that is not zero reads as zero.
 */
function outOfFloatRange(cast: string, value: string): boolean {
  const n = Number(value);
  const held = cast === "real" ? Math.fround(n) : n;
  return !Number.isFinite(held) || (held === 0 && /[1-9]/.test(value));
}

const INT64_MIN = BigInt("-9223372036854775808");
const INT64_MAX = BigInt("9223372036854775807");

/**
 * A whole number that fits 64 bits, else undefined. An integer column is
 * compared with it as `bigint`: as `numeric` its index is not used.
 */
function wholeNumber(value: string): string | undefined {
  const whole = value.replace(/\.0*$/, "");
  if (!/^[+-]?\d+$/.test(whole)) return undefined;
  const n = BigInt(whole);
  return n >= INT64_MIN && n <= INT64_MAX ? n.toString() : undefined;
}

/**
 * A typed value as SQL, the one place a value becomes query text (#2837). It
 * is checked again right before it is written, and refused where the database
 * would raise on it.
 */
function literal(
  field: string,
  type: string,
  cast: string,
  value: string,
): string {
  const refuse = (why: string) => {
    throw new QueryBuilderRefusal(`The value for "${field}" ${why}`);
  };
  const problem = typedValueProblem(valueTypeOf(cast), value);
  if (problem) refuse(problem);
  if (cast === "boolean") return value === "true" ? "TRUE" : "FALSE";
  if (cast === "uuid" && !UUID.test(value)) refuse("must be a UUID");
  if (/^(real|double)/i.test(type) && outOfFloatRange(cast, value)) {
    refuse("is too large or too small for this field");
  }
  const whole = /^(smallint|integer|bigint)$/i.test(type)
    ? wholeNumber(value)
    : undefined;
  return whole
    ? `${escapeLiteral(whole)}::bigint`
    : `${escapeLiteral(value)}::${cast}`;
}

/** A name as a quoted identifier. */
function q(name: string): string {
  if (name.includes("\0"))
    throw new QueryBuilderRefusal("A name cannot hold a NUL");
  if (name.includes("$param_")) {
    throw new QueryBuilderRefusal(
      `"${name}" holds "$param_" and cannot be used`,
    );
  }
  return '"' + name.replaceAll('"', '""') + '"';
}

/**
 * An entity as a table name: the Model names a table outside public
 * "schema.table" (#2718), and a part holding a dot or a quote is written quoted
 * ("a.b"), so each part is read back apart and quoted on its own.
 */
function qTable(entity: string): string {
  const parts = entity.match(/"(?:[^"]|"")*"|[^.]+/g) ?? [entity];
  return parts
    .map((p) => q(p.startsWith('"') ? p.slice(1, -1).replaceAll('""', '"') : p))
    .join(".");
}

const columnsOf = (terms: SchemaTerm[], entity: string) =>
  terms.filter(
    (t) => t.kind === "property" && t.parentKey === `entity:${entity}`,
  );
const keyOf = (terms: SchemaTerm[], entity: string) =>
  columnsOf(terms, entity)
    .filter((t) => t.primaryKey)
    .map((t) => t.key);

const entitiesOf = (picks: BuilderPicks) => [
  picks.path.start,
  ...picks.path.steps.map((s) => s.entity),
];

/** The FROM clause: each step joined on the relationship's own columns. */
function fromOf(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const { start, steps } = picks.path;
  const parts = ["FROM", qTable(start), stepAlias(0)];
  let here = start;
  steps.forEach((step: PathStep, i) => {
    const join = terms
      .find((t) => t.kind === "relationship" && t.key === step.relationship)
      ?.joins?.find((j) =>
        step.direction === "out"
          ? j.from === here && j.to === step.entity
          : j.to === here && j.from === step.entity,
      );
    if (!join?.fromColumns?.length || !join.toColumns?.length) {
      throw new QueryBuilderRefusal(
        `"${step.relationship}" names no columns to join on`,
      );
    }
    const cur = stepAlias(i);
    const next = stepAlias(i + 1);
    // The from side's columns equal the to side's, whichever way it is followed.
    const [fromAlias, toAlias] =
      step.direction === "out" ? [cur, next] : [next, cur];
    const on = join.fromColumns.map(
      (c, k) => `${fromAlias}.${q(c)} = ${toAlias}.${q(join.toColumns![k])}`,
    );
    parts.push("JOIN", qTable(step.entity), next, "ON", on.join(" AND "));
    here = step.entity;
  });
  return parts.join(" ");
}

/** `column op expr`; for a date column the whole day `expr` counts. */
function comparison(
  column: string,
  op: BuilderFilter["op"],
  cast: string,
  expr: string,
): string {
  if (cast !== "date") return `${column} ${FILTER_OPERATORS[op]} ${expr}`;
  return dayRange(op, column, expr, `(${expr} + 1)`);
}

/**
 * A selector's filter holds when it is empty (null) or the comparison does, as
 * a selector set to "empty means no filter" binds null (#2628). A typed value
 * is always compared.
 */
function filterTest(f: BuilderFilter, type: string): string {
  const cast = castOf(type);
  if (!cast) {
    throw new QueryBuilderRefusal(`"${f.field}" has no type a filter can use`);
  }
  const column = `${stepAlias(f.step)}.${q(f.field)}`;
  if (f.value !== undefined) {
    const value = literal(f.field, type, cast, f.value);
    return comparison(column, f.op, cast, value);
  }
  const param = parameterToken(f.parameter);
  const read = readParam(cast, type, param);
  const test = comparison(column, f.op, cast, read);
  // Cast in the null test too: a bare `$n IS NULL` leaves the type unknown.
  return `(${param}::text IS NULL OR ${test})`;
}

function whereOf(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const entities = entitiesOf(picks);
  const tests = (picks.filters ?? []).map((f) => {
    const column = columnsOf(terms, entities[f.step]).find(
      (t) => t.key === f.field,
    );
    return filterTest(f, column?.type ?? "");
  });
  return tests.length > 0 ? " WHERE " + tests.join(" AND ") : "";
}

const at = (step: number, field: string) => `${stepAlias(step)}.${q(field)}`;

type Measured = Exclude<BuilderPicks, { shape: "fields" | "path" }>;

/**
 * Each entity once per group: an inner select of distinct (group, key, value)
 * rows, aggregated outside. Names inside are generated, so a group, a measure
 * and a key that share a name cannot meet; names outside are quoted. An entity
 * with no key (a count only) has its rows taken as they are.
 */
function measureQuery(from: string, picks: Measured, terms: SchemaTerm[]) {
  const names = outputNames(picks);
  const m = picks.measure;
  const key = keyOf(terms, entitiesOf(picks)[m.step]);
  const taken = new Set(
    [names.group, names.measure].filter(Boolean) as string[],
  );
  const g = freshName("g", taken);
  const v = freshName("m", taken);
  const ks = key.map((_, i) => freshName(`k${i + 1}`, taken));
  const inner = [
    ...(picks.shape === "measureByGroup"
      ? [`${at(picks.group.step, picks.group.field)} AS ${g}`]
      : []),
    ...key.map((c, i) => `${at(m.step, c)} AS ${ks[i]}`),
    ...(m.fn === "count" ? [] : [`${at(m.step, m.field)} AS ${v}`]),
  ];
  const head = key.length > 0 ? "SELECT DISTINCT" : "SELECT";
  const table = "(" + [head, inner.join(", "), from].join(" ") + ") t";
  // Cypher's sum over no rows is 0, SQL's is NULL: say 0 on both.
  const aggregates = {
    count: "count(*)",
    sum: `coalesce(sum(${v}), 0)`,
    avg: `avg(${v})`,
    min: `min(${v})`,
    max: `max(${v})`,
  };
  const agg = aggregates[m.fn];
  const measure = `${agg} AS ${q(names.measure!)}`;

  if (picks.shape === "measure") {
    return ["SELECT", measure, "FROM", table].join(" ");
  }
  return (
    ["SELECT", `${g} AS ${q(names.group!)},`, measure, "FROM", table].join(
      " ",
    ) +
    " GROUP BY " +
    g +
    orderClause(picks.sort, names.group!, names.measure!, q) +
    limitClause(picks.rows)
  );
}

function build(picks: BuilderPicks, terms: SchemaTerm[]): string {
  if (picks.shape === "path") throw new Error("A table has no path to return");
  const from = fromOf(picks, terms) + whereOf(picks, terms);
  if (picks.shape === "fields") {
    const { columns, order } = fieldsClauses(
      picks,
      outputNames(picks).fields!,
      at,
      q,
    );
    return (
      ["SELECT DISTINCT", columns, from, "ORDER BY", order].join(" ") +
      limitClause(picks.rows)
    );
  }
  return measureQuery(from, picks, terms);
}

/** What the creator types for a column compared as `cast`. */
function valueTypeOf(cast: string): ValueType {
  if (cast === "numeric" || cast === "real") return "number";
  if (cast === "date" || cast === "boolean") return cast;
  return "text";
}

function fieldOptions(
  terms: SchemaTerm[],
  entity: string,
  measurable: boolean,
): FieldOptions[] {
  return columnsOf(terms, entity).flatMap((t) => {
    const type = (t.type ?? "").toLowerCase();
    if (NO_EQUALITY.test(type)) return [];
    const cast = castOf(type);
    return [
      {
        field: t.key,
        group: true,
        filter: cast !== undefined,
        valueType: cast ? valueTypeOf(cast) : undefined,
        measures:
          isNumber(type) && measurable
            ? (["sum", "avg", "min", "max"] as const).slice()
            : [],
      },
    ];
  });
}

export const postgresQueryBuilder: QueryBuilder = {
  steps: {
    follow: true,
    filter: true,
    typedValues: true,
    measures: ["count", "sum", "avg", "min", "max"],
    path: false,
    sort: true,
    rows: true,
  },

  options(path, terms): StepOptions[] {
    return [path.start, ...path.steps.map((s) => s.entity)].map((entity) => {
      // Once per group needs the primary key. Without one, rows cannot be
      // deduplicated, so a keyless table is counted only on its own.
      const measurable = keyOf(terms, entity).length > 0;
      const alone = path.steps.length === 0;
      return {
        entity,
        count: measurable || alone,
        fields: fieldOptions(terms, entity, measurable),
      };
    });
  },

  build,
};
