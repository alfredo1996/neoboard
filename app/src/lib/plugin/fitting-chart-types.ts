/**
 * The chart types a result can feed, best fit first (#2847).
 *
 * A shape rule names the candidates and their order; each candidate's own
 * `validate` can veto it. `validate` alone cannot build the list: Pie's and
 * Single Value's accept almost anything.
 */

import { isTimeSeriesData } from "@neoboard/components/charts/chart-utils";
import { isNumericCell } from "@neoboard/components/numeric-cell";
import { graphValues } from "@/plugins/graph/transform";
import { collectAllKeys, toRecords } from "@/plugins/transforms/shared-utils";
import type { ChartPlugin } from "./chart-plugin-registry";
import type { ChartType } from "./chart-helpers";

type Row = Record<string, unknown>;

const MAX_PIE_SLICES = 12;

const isBlank = (v: unknown) =>
  v === null || v === undefined || (typeof v === "string" && !v.trim());

/** A column's cells that hold something. */
const cells = (rows: Row[], key: string) =>
  rows.map((r) => r[key]).filter((v) => !isBlank(v));

/** A year, or what the line chart reads as a time, as a number to order by. */
function timeKey(v: unknown): number | null {
  const year = isNumericCell(v) ? Number(v) : null;
  if (year !== null && Number.isInteger(year) && year >= 1900 && year <= 2099)
    return year;
  if (!isTimeSeriesData([v])) return null;
  return typeof v === "number" ? v : Date.parse(v as string);
}

function isOrderedTime(values: unknown[]): boolean {
  let previous = -Infinity;
  return (
    values.length > 0 &&
    values.every((v) => {
      const key = timeKey(v);
      if (key === null || key < previous) return false;
      previous = key;
      return true;
    })
  );
}

const SCALARS = new Set(["string", "number", "boolean", "bigint"]);
const isScalar = (v: unknown) => SCALARS.has(typeof v) || v instanceof Date;

function candidates(rows: Row[], keys: string[]): ChartType[] {
  if (!graphValues(rows).next().done) return ["graph", "table"];
  const [first, ...others] = keys;
  if (rows.length === 1 && others.length === 0 && isNumericCell(rows[0][first]))
    return ["single-value", "gauge", "table"];
  // As a chart reads its values: numbers or blanks, and not all blank.
  const values = others.flatMap((key) => cells(rows, key));
  const labels = cells(rows, first);
  if (
    values.length === 0 ||
    !values.every(isNumericCell) ||
    labels.length === 0 ||
    !labels.every(isScalar)
  )
    return ["table"];
  // One row is no line.
  if (rows.length > 1 && isOrderedTime(labels)) return ["line", "bar", "table"];
  // A slice cannot be negative.
  const pie =
    others.length === 1 &&
    rows.length <= MAX_PIE_SLICES &&
    values.every((v) => Number(v) >= 0);
  return pie ? ["bar", "pie", "table"] : ["bar", "table"];
}
export function fittingChartTypes(
  data: unknown,
  getPlugin: (type: string) => Pick<ChartPlugin, "validate"> | undefined,
  feedable: readonly ChartType[],
): ChartType[] {
  const rows = toRecords(data);
  const keys = collectAllKeys(rows);
  if (keys.length === 0) return [];
  const allowed = new Set(feedable);
  return candidates(rows, keys).filter(
    (type) => allowed.has(type) && !getPlugin(type)?.validate?.(data),
  );
}

/** The types `candidates` can name; any other is judged by its own check. */
const SHAPE_RULED = new Set<ChartType>([
  "graph",
  "table",
  "single-value",
  "gauge",
  "line",
  "bar",
  "pie",
]);

/**
 * The types the chat's chart can be drawn as (#2845): the shape rule's list,
 * led by `type` when the rule does not name it (a map, a Sankey, a sunburst)
 * and its own check takes the rows.
 */
export function drawnAs(
  data: unknown,
  type: ChartType,
  getPlugin: Parameters<typeof fittingChartTypes>[1],
  feedable: readonly ChartType[],
): ChartType[] {
  const fits = fittingChartTypes(data, getPlugin, feedable);
  const extra =
    !SHAPE_RULED.has(type) &&
    feedable.includes(type) &&
    toRecords(data).length > 0 &&
    !getPlugin(type)?.validate?.(data);
  return extra ? [type, ...fits] : fits;
}

/**
 * The type an AI answer is drawn as. A picked type stays on a first question;
 * a follow-up is told to change the type only when asked, so its word counts.
 * A type picked while the question was out beats the answer's (`repicked`).
 * Either way the rows must feed it.
 */
export function chosenType(
  data: unknown,
  {
    current,
    ai,
    picked,
    followUp,
    repicked,
  }: {
    current: ChartType;
    ai: ChartType;
    picked: boolean;
    followUp: boolean;
    repicked?: boolean;
  },
  getPlugin: Parameters<typeof fittingChartTypes>[1],
  feedable: readonly ChartType[],
): ChartType {
  const wanted = picked && !followUp ? current : ai;
  if (toRecords(data).length === 0) return wanted;
  if (repicked && drawnAs(data, current, getPlugin, feedable).includes(current))
    return current;
  const options = drawnAs(data, wanted, getPlugin, feedable);
  if (options.includes(wanted)) return wanted;
  if (picked && drawnAs(data, current, getPlugin, feedable).includes(current))
    return current;
  return options[0] ?? wanted;
}
