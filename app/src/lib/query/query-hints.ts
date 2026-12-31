import type { ChartType } from "@/plugins/chart-types";

/**
 * Per-chart-type hints shown next to the Query label. They name the columns in
 * words, so they hold for every query language; an example is added only from
 * the editor's content for the widget's own language (#2066). Client-safe, so
 * the editor and the Describe route (#2418) read the same words.
 */
export const QUERY_HINTS: Partial<Record<ChartType, string>> = {
  bar: "Return 2+ columns: first = category label (string), rest = numeric series.",
  line: "Return 2+ columns: first = x-axis label, rest = numeric series.",
  pie: "Return 2 columns: first = slice label (string), second = numeric value.",
  "single-value":
    "Return a single row with 1 numeric column.\n" +
    "For trend mode, return 2 rows (current then previous period).",
  graph: "Return nodes, relationships, or paths — not tabular data.",
  map: "Return 3 columns in order: latitude (number), longitude (number), label (string).",
  table: "Return any columns — all are displayed as-is.",
  json: "Return any data — rendered as a collapsible JSON tree.",
  form: "Write a mutation query with $param_xxx placeholders for each form field.",
  gauge:
    "Return a single row with 1 numeric column: the value on the dial, which runs from 0 to 100.",
  sankey:
    "Return 3 columns in order: source (string), target (string), value (number). One row per flow; a source is never its own target and the flows form no loop.",
  sunburst:
    "Return 3 columns named parent, name and value, in that order, one row per outer segment: parent = the inner segment it belongs to, name = its own label, value = a positive number. Inner segments need no rows of their own.",
};
