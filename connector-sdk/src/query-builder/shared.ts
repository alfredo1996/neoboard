import type { BuilderPicks } from "./types";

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
        for (let n = 2; used.has(name); n++) name = `${field}_${n}`;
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
