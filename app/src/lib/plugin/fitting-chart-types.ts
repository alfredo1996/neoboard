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
