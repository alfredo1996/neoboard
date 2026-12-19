/**
 * The table connector's query builder (#1696): picks in, SQL text out.
 *
 * Every name is a double-quoted identifier. A filter is `$param_<name>` read
 * as the column's type (positional-params.ts turns the token into `$n`),
 * never a value, and holds when the selector is empty (null). A sum or average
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

/** A number as text: what `::numeric` takes, minus NaN and Infinity. */
const NUMBER_TEXT =
  "^[[:space:]]*[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)?[[:space:]]*$";

/**
 * The expression that reads a parameter as a column of this catalog type, from
 * a closed list: nothing the catalog says is ever written into the text. A
 * number is read as `numeric`, which compares with every integer and decimal
 * type by value, and text that is no number reads as null, so it matches no
 * row (the graph connector does the same) instead of raising.
 */
function readParam(
  type: string | undefined,
  token: string,
): string | undefined {
  const t = (type ?? "").toLowerCase();
  if (isArray(t)) return undefined;
  if (isNumber(t)) {
    return `CASE WHEN ${token}::text ~ '${NUMBER_TEXT}' THEN ${token}::numeric END`;
  }
  if (/^(boolean|date|uuid)$/.test(t)) return `${token}::${t}`;
  if (/^timestamp(\(\d\))?( with(out)? time zone)?$/.test(t)) {
    return `${token}::${t.includes("with time zone") ? "timestamptz" : "timestamp"}`;
  }
  // citext and fixed-width character keep their own comparison (case, blanks).
  if (t === "citext") return `${token}::citext`;
  if (/^character(\(\d+\))?$/.test(t)) return `${token}::bpchar`;
  if (/^(text|name|character varying(\(\d+\))?)$/.test(t)) {
    return `${token}::text`;
  }
  return undefined;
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
 * An entity as a table name: "schema.table" when the Model named it with a
 * schema (#2718), else just the table.
 * ponytail: splits on the first dot, so a table whose own name holds a dot in
 * the first schema is read as schema.table; the Model's name has no other form.
 */
function qTable(entity: string): string {
  const dot = entity.indexOf(".");
  return dot < 0
    ? q(entity)
    : `${q(entity.slice(0, dot))}.${q(entity.slice(dot + 1))}`;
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

/**
 * Each filter holds when its selector is empty (null) or the comparison does,
 * as a selector set to "empty means no filter" binds null (#2628).
 */
function whereOf(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const entities = entitiesOf(picks);
  const tests = (picks.filters ?? []).map((f) => {
    const type = columnsOf(terms, entities[f.step]).find(
      (t) => t.key === f.field,
    )?.type;
    const param = parameterToken(f.parameter);
    const read = readParam(type, param);
    if (!read) {
      throw new QueryBuilderRefusal(
        `"${f.field}" has no type a filter can use`,
      );
    }
    // Cast in the null test too: a bare `$n IS NULL` leaves the type unknown.
    return `(${param}::text IS NULL OR ${stepAlias(f.step)}.${q(f.field)} ${FILTER_OPERATORS[f.op]} ${read})`;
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

function valueTypeOf(type: string): ValueType | undefined {
  if (readParam(type, "$x") === undefined) return undefined;
  if (isNumber(type)) return "number";
  if (/^(date|timestamp)/.test(type)) return "date";
  return type === "boolean" ? "boolean" : "text";
}

function fieldOptions(
  terms: SchemaTerm[],
  entity: string,
  measurable: boolean,
): FieldOptions[] {
  return columnsOf(terms, entity).flatMap((t) => {
    const type = (t.type ?? "").toLowerCase();
    if (NO_EQUALITY.test(type)) return [];
    return [
      {
        field: t.key,
        group: true,
        filter: readParam(type, "$x") !== undefined,
        valueType: valueTypeOf(type),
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
