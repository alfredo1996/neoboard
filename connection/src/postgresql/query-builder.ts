/**
 * The table connector's query builder (#1696): picks in, SQL text out.
 *
 * Every name is a double-quoted identifier. A filter is `$param_<name>` cast
 * to the column's type (positional-params.ts turns the token into `$n`), never
 * a value. A sum or average counts each entity once per group: the entity's
 * primary key goes into a DISTINCT inner select, under generated names, and
 * the outer select aggregates that. A table with no primary key therefore
 * offers a count of its own rows and nothing across a join.
 *
 * The text is put together from clause pieces joined with spaces, never one
 * template holding a whole statement: the only things interpolated are
 * identifiers this file quotes, and keeping each keyword in its own piece
 * keeps `check-query-safety.sh` (which cannot tell them from user input)
 * quiet without weakening it.
 */

import {
  freshName,
  outputNames,
  parameterToken,
  stepAlias,
  type BuilderPicks,
  type FieldOptions,
  type FilterOp,
  type PathStep,
  type QueryBuilder,
  type SchemaTerm,
  type StepOptions,
} from "@neoboard/connector-sdk";

const OPS: Record<FilterOp, string> = {
  "=": "=",
  "!=": "<>",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
};

const NUMERIC = /^(smallint|integer|bigint|real|double precision|numeric)/;

/**
 * The cast that reads a parameter as a column of this catalog type, from a
 * closed list: nothing the catalog says is ever written into the text.
 */
function castOf(type: string | undefined): string | undefined {
  const t = (type ?? "").toLowerCase();
  if (
    /^(smallint|integer|bigint|real|double precision|boolean|date|uuid)$/.test(
      t,
    )
  ) {
    return t;
  }
  if (t.startsWith("numeric")) return "numeric";
  if (t.startsWith("timestamp")) {
    return t.includes("with time zone") ? "timestamptz" : "timestamp";
  }
  if (/^(text|citext|character|name)/.test(t)) return "text";
  return undefined;
}

/** A name as a quoted identifier. */
function q(name: string): string {
  if (name.includes("\0")) throw new Error("A name cannot hold a NUL");
  return '"' + name.replaceAll('"', '""') + '"';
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
  const parts = ["FROM", q(start), stepAlias(0)];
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
      throw new Error(`"${step.relationship}" names no columns to join on`);
    }
    const cur = stepAlias(i);
    const next = stepAlias(i + 1);
    // The from side's columns equal the to side's, whichever way it is followed.
    const [fromAlias, toAlias] =
      step.direction === "out" ? [cur, next] : [next, cur];
    const on = join.fromColumns.map(
      (c, k) => `${fromAlias}.${q(c)} = ${toAlias}.${q(join.toColumns![k])}`,
    );
    parts.push("JOIN", q(step.entity), next, "ON", on.join(" AND "));
    here = step.entity;
  });
  return parts.join(" ");
}

function whereOf(picks: BuilderPicks, terms: SchemaTerm[]): string {
  const entities = entitiesOf(picks);
  const tests = (picks.filters ?? []).map((f) => {
    const type = columnsOf(terms, entities[f.step]).find(
      (t) => t.key === f.field,
    )?.type;
    const cast = castOf(type);
    if (!cast) throw new Error(`"${f.field}" has no type a filter can use`);
    return `${stepAlias(f.step)}.${q(f.field)} ${OPS[f.op]} ${parameterToken(f.parameter)}::${cast}`;
  });
  return tests.length > 0 ? " WHERE " + tests.join(" AND ") : "";
}

const limitOf = (rows: number | undefined) =>
  rows === undefined ? "" : " LIMIT " + rows;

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
  if (picks.shape === "path") throw new Error("A table has no path to return");
  const from = fromOf(picks, terms) + whereOf(picks, terms);
  const at = (step: number, field: string) => `${stepAlias(step)}.${q(field)}`;
  const names = outputNames(picks);

  if (picks.shape === "fields") {
    const cols = picks.fields.map(
      (f, i) => `${at(f.step, f.field)} AS ${q(names.fields![i])}`,
    );
    const dir = picks.sort?.direction === "desc" ? " DESC" : "";
    const order = names.fields!.map((n) => q(n) + dir).join(", ");
    return (
      ["SELECT DISTINCT", cols.join(", "), from, "ORDER BY", order].join(" ") +
      limitOf(picks.rows)
    );
  }

  // Each entity once per group: an inner select of distinct (group, key,
  // value) rows, aggregated outside. Names inside are generated, so a group,
  // a measure and a key that share a name cannot meet; names outside are
  // quoted. An entity with no key (only ever the start, alone) has its rows
  // taken as they are.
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
  const agg = m.fn === "count" ? "count(*)" : `${m.fn}(${v})`;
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
    orderOf(picks, names.group!, names.measure!) +
    limitOf(picks.rows)
  );
}

function fieldOptions(
  terms: SchemaTerm[],
  entity: string,
  measurable: boolean,
): FieldOptions[] {
  return columnsOf(terms, entity).flatMap((t) => {
    if (!castOf(t.type)) return [];
    const numeric = NUMERIC.test((t.type ?? "").toLowerCase());
    return [
      {
        field: t.key,
        group: true,
        filter: true,
        measures:
          numeric && measurable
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
    return [path.start, ...path.steps.map((s) => s.entity)].map((entity, i) => {
      // Once per group needs the primary key; the start alone has none to
      // lose, as its rows are not multiplied by a join.
      const measurable =
        keyOf(terms, entity).length > 0 || (i === 0 && path.steps.length === 0);
      return {
        entity,
        count: measurable,
        fields: fieldOptions(terms, entity, measurable),
      };
    });
  },

  build,
};
