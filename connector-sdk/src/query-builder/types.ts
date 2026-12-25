/**
 * The query builder (#1696): the picks a creator makes, as plain data, and the
 * optional contract a connector implements to turn them into query text.
 *
 * Nothing here is a query. A pick names things in the connection's Model (an
 * entity, a relationship, a field) and, for a filter, either a dashboard
 * parameter by NAME or a value typed by the creator, as text (#2837). A typed
 * value is the only value that reaches query text, and only a connector's
 * builder may write it there: it checks the value's type (`typedValueProblem`)
 * and quotes it itself, for its own language.
 */

import type { SchemaTerm } from "../schema/terms";

/** Relationships followed after the start entity. */
export const MAX_RELATIONSHIPS = 3;
/** Filters in one set of picks; all of them must hold. */
export const MAX_FILTERS = 3;
/** Rows a path returns when the picks name no count. */
export const DEFAULT_PATH_ROWS = 50;
/** The most rows a pick may ask for; the query executor caps a run anyway. */
export const MAX_PICK_ROWS = 10_000;

export const MEASURE_FNS = ["count", "sum", "avg", "min", "max"] as const;
export type MeasureFn = (typeof MEASURE_FNS)[number];

export const FILTER_OPS = ["=", "!=", "<", "<=", ">", ">="] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

/**
 * One relationship followed. `out` follows the relationship's join from its
 * `from` entity to its `to` entity, `in` the other way; `entity` is where the
 * step lands. A self-reference needs the direction, and a graph relationship
 * type that joins several pairs needs the landing entity.
 */
export interface PathStep {
  relationship: string;
  direction: "out" | "in";
  entity: string;
}

/** A start entity and the relationships followed from it, one after another. */
export interface BuilderPath {
  start: string;
  steps: PathStep[];
}

/**
 * A field of one STEP of the path: 0 is the start entity, 1 the entity the
 * first relationship lands on. The same entity may appear at two steps.
 */
export interface FieldRef {
  step: number;
  field: string;
}

export type Measure =
  | { fn: "count"; step: number }
  | { fn: Exclude<MeasureFn, "count">; step: number; field: string };

/** What a filter compares its field with: a selector or a typed value. */
export type FilterTarget =
  /** A dashboard parameter's name, `[A-Za-z0-9_]+`; written as `$param_<name>`. */
  | { parameter: string; value?: undefined }
  /** A typed value, as text so a long number keeps its digits. */
  | { value: string; parameter?: undefined };

export type BuilderFilter = FieldRef & { op: FilterOp } & FilterTarget;

export interface BuilderSort {
  by: "measure" | "group";
  direction: "asc" | "desc";
}

interface CommonPicks {
  path: BuilderPath;
  filters?: BuilderFilter[];
  sort?: BuilderSort;
  /** Optional; a path returns {@link DEFAULT_PATH_ROWS} without it. */
  rows?: number;
}

/** The four shapes a set of picks can take. */
export type BuilderPicks = CommonPicks &
  (
    | { shape: "measureByGroup"; group: FieldRef; measure: Measure }
    | { shape: "measure"; measure: Measure }
    | { shape: "fields"; fields: FieldRef[] }
    | { shape: "path" }
  );

/** Which steps a connector can build. The app renders only what is true. */
export interface BuilderSteps {
  /** Follow relationships (a path longer than the start entity). */
  follow: boolean;
  filter: boolean;
  /**
   * `build` can write a filter's typed value, checked and quoted. Absent means
   * no: only selectors are offered and a typed value is refused (#2837).
   */
  typedValues?: boolean;
  /** The measures it can write; `count` included when it counts. */
  measures: MeasureFn[];
  /** Return the path itself (graph elements). */
  path: boolean;
  sort: boolean;
  rows: boolean;
}

/**
 * The kind of value a filter on a field compares with, in the builder's own
 * words, so the app can offer only the selectors that fit (#2664). Absent for
 * a field a filter cannot use.
 */
export type ValueType = "number" | "text" | "date" | "boolean";

/** What one field of one step offers. */
export interface FieldOptions {
  field: string;
  /** What a filter on this field compares with; set when `filter` is true. */
  valueType?: ValueType;
  group: boolean;
  filter: boolean;
  /** The measures this field can take (never `count`, which counts entities). */
  measures: Exclude<MeasureFn, "count">[];
}

/** What one step of a path offers. */
export interface StepOptions {
  entity: string;
  /** Can this entity be counted, once per group? */
  count: boolean;
  fields: FieldOptions[];
}

/**
 * The optional builder of a connector (#1696). It declares what it can build
 * and writes every clause itself: its identifiers quoted for its language, one
 * alias per step, the cast of a filter's parameter to the field's type, the
 * parameter as `$param_<name>` and, with `typedValues`, the quoted value. A
 * date compares by whole day (`dayRange`). NeoBoard infers nothing from a key,
 * a type or a language.
 */
export interface QueryBuilder {
  steps: BuilderSteps;
  /** The fields each step of `path` offers, from the connector's own terms. */
  options(path: BuilderPath, terms: SchemaTerm[]): StepOptions[];
  /**
   * The query text for picks already checked against `options`. Throws a
   * `QueryBuilderRefusal` for a name it cannot write.
   */
  build(picks: BuilderPicks, terms: SchemaTerm[]): string;
}
