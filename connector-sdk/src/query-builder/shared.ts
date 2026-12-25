import type { BuilderPicks, BuilderSort, FilterOp } from "./types";

/**
 * What a builder throws for a name it cannot write (a quote it cannot escape,
 * `$param_` inside a name). A route answers 400 for this and only this: any
 * other error from a builder is a bug and stays a 500.
 */
export class QueryBuilderRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryBuilderRefusal";
  }
}

/** One short alias per step of the path: a, b, c, d. */
export const stepAlias = (step: number): string => "abcd"[step];

/** How a filter names its dashboard parameter in query text. Never a value. */
export const parameterToken = (name: string): string => `$param_${name}`;

/**
 * `base`, with underscores added until no name in `taken` is it. For the
 * names a connector generates inside a query, so none can meet an output name.
 */
export function freshName(base: string, taken: ReadonlySet<string>): string {
  let name = base;
  while (taken.has(name)) name += "_";
  return name;
}

export interface OutputNames {
  group?: string;
  measure?: string;
  fields?: string[];
}

/** A measure's own column name: the field, or `count` for a count. */
const measureName = (m: { fn: string; field?: string }) =>
  m.fn === "count" ? "count" : (m.field as string);

/**
 * The column names a result carries, one set for every connector: the field's
 * name, unique within the result. A measure that shares a name with the group
 * is called `<fn>_<name>`; a repeated field gets `_2`, `_3`.
 */
export function outputNames(picks: BuilderPicks): OutputNames {
  if (picks.shape === "fields") {
    const used = new Set<string>();
    return {
      fields: picks.fields.map(({ field }) => {
        let name = field;
        let n = 2;
        while (used.has(name)) name = `${field}_${n++}`;
        used.add(name);
        return name;
      }),
    };
  }
  if (picks.shape === "path") return {};
  const base = measureName(picks.measure);
  if (picks.shape === "measure") return { measure: base };
  const group = picks.group.field;
  return {
    group,
    measure: base === group ? `${picks.measure.fn}_${base}` : base,
  };
}

/** The comparison operators, written the same in Cypher and SQL. */
export const FILTER_OPERATORS: Record<FilterOp, string> = {
  "=": "=",
  "!=": "<>",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
};

/**
 * A comparison with a whole day (#2837): `from` is the day and `to` the next
 * one, both written by the connector. The field stays bare, so an index still
 * works, and a row with no value matches none of them, `!=` included.
 */
export function dayRange(
  op: FilterOp,
  field: string,
  from: string,
  to: string,
): string {
  const ranges: Record<FilterOp, string> = {
    "=": `(${field} >= ${from} AND ${field} < ${to})`,
    "!=": `(${field} < ${from} OR ${field} >= ${to})`,
    "<": `${field} < ${from}`,
    "<=": `${field} < ${to}`,
    ">": `${field} >= ${to}`,
    ">=": `${field} >= ${from}`,
  };
  return ranges[op];
}

/** ` LIMIT n`, or nothing. */
export const limitClause = (rows: number | undefined): string =>
  rows === undefined ? "" : ` LIMIT ${rows}`;

/**
 * ORDER BY for a measure by group: the measure (largest first unless told) or
 * the group, a tie broken by the group so the order is stable. `quote` is the
 * connector's own identifier quoting.
 */
export function orderClause(
  sort: BuilderSort | undefined,
  group: string,
  measure: string,
  quote: (name: string) => string,
): string {
  const { by, direction } = sort ?? { by: "measure", direction: "desc" };
  const dir = direction === "desc" ? " DESC" : "";
  return by === "measure"
    ? ` ORDER BY ${quote(measure)}${dir}, ${quote(group)}`
    : ` ORDER BY ${quote(group)}${dir}`;
}

/** The columns and the ORDER BY list of a distinct list of fields. */
export function fieldsClauses(
  picks: Extract<BuilderPicks, { shape: "fields" }>,
  names: string[],
  at: (step: number, field: string) => string,
  quote: (name: string) => string,
): { columns: string; order: string } {
  const dir = picks.sort?.direction === "desc" ? " DESC" : "";
  return {
    columns: picks.fields
      .map((f, i) => `${at(f.step, f.field)} AS ${quote(names[i])}`)
      .join(", "),
    order: names.map((n) => quote(n) + dir).join(", "),
  };
}
