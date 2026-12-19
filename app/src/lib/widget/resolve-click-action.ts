import { isGraphNode } from "@neoboard/components/row-shapes";
import { parseGroupByColumns } from "./table-utils";
import type {
  DashboardWidget,
  ClickAction,
  ClickActionRule,
} from "@/lib/db/schema";

function isScalar(v: unknown): v is string | number | boolean | null {
  return (
    v === null ||
    typeof v === "string" ||
    typeof v === "number" ||
    typeof v === "boolean"
  );
}

/**
 * The scalar a click on this cell sets a parameter to, or `undefined` when the
 * cell holds nothing a parameter can carry.
 *
 * A tagged graph node resolves to its `elementId` (#1925): it is the one value
 * in a node that identifies it, and the id the graph transform already keys
 * on, so a parameter set from a node matches what a follow-up query selects by.
 * Every other non-scalar still sets nothing — an untagged object is data.
 */
export function clickScalar(
  v: unknown,
): string | number | boolean | null | undefined {
  if (isGraphNode(v)) return v.elementId;
  return isScalar(v) ? v : undefined;
}

export interface ClickActionResult {
  setParameter?: {
    parameterName: string;
    value: unknown;
    label: string;
    sourceField: string;
    /** What the user clicked, when the value comes from another column (#2655). */
    chipLabel?: string;
  };
  /** Multiple parameter settings from multi-rule resolution. */
  setParameters?: Array<{
    parameterName: string;
    value: unknown;
    label: string;
    sourceField: string;
    chipLabel?: string;
  }>;
  navigateToPageId?: string;
}

/**
 * Resolves the click action for a widget given the clicked data point.
 * Returns null if no action should be taken (no action configured, missing data, etc.).
 */
export function resolveClickAction(
  widget: DashboardWidget,
  point: Record<string, unknown>,
): ClickActionResult | null {
  const ws = widget.settings ?? {};
  const clickAction = ws.clickAction as ClickAction | undefined;
  if (!clickAction) return null;

  const { type } = clickAction;
  const result: ClickActionResult = {};

  // Resolve parameter setting
  if (type === "set-parameter" || type === "set-parameter-and-navigate") {
    const mapping = clickAction.parameterMapping;
    if (!mapping) return null;
    const { parameterName, sourceField } = mapping;

    let value: unknown;
    let effectiveSourceField: string;

    // Cell-click: value comes directly from the clicked cell
    if ("_clickedValue" in point) {
      const clickedColumn = point._clickedColumn;
      if (typeof clickedColumn !== "string" || !clickedColumn.trim())
        return null;
      // Validate clicked column against clickableColumns restriction
      const { clickableColumns } = clickAction;
      if (
        clickableColumns &&
        clickableColumns.length > 0 &&
        !clickableColumns.includes(clickedColumn)
      ) {
        return null;
      }
      value = point._clickedValue;
      effectiveSourceField = clickedColumn;
    } else {
      value = point[sourceField];
      effectiveSourceField = sourceField;
    }

    if (value === undefined) return null;
    const scalar = clickScalar(value);
    if (scalar === undefined) return null;
    const label = (ws.title as string) || widget.chartType;
    result.setParameter = {
      parameterName,
      value: scalar,
      label,
      sourceField: effectiveSourceField,
    };
  }

  // Resolve page navigation
  if (type === "navigate-to-page" || type === "set-parameter-and-navigate") {
    const { targetPageId } = clickAction;
    if (!targetPageId) return null;
    result.navigateToPageId = targetPageId;
  }

  return Object.keys(result).length > 0 ? result : null;
}

/** The value a rule reads from the clicked point, and the field it names. */
function readRuleValue(
  rule: ClickActionRule,
  point: Record<string, unknown>,
  sourceField: string,
): { value: unknown; field: string } {
  if (!("_clickedValue" in point)) {
    return { value: point[sourceField], field: sourceField };
  }
  const { valueColumn } = rule;
  if (!valueColumn) {
    return {
      value: point._clickedValue,
      field: (point._clickedColumn as string) || sourceField,
    };
  }
  // Own-key read: the row is query data, a column may be called anything.
  const row = point._clickedRow as Record<string, unknown> | undefined;
  return {
    value:
      row && Object.hasOwn(row, valueColumn) ? row[valueColumn] : undefined,
    field: valueColumn,
  };
}

/**
 * The text of the clicked cell, as the chip label, when the rule sets a hidden
 * column's value (an id): the user clicked the name and never saw the id
 * (#2655). A value column the table shows (a year beside a title, #2631) is
 * its own label.
 */
function clickedText(
  rule: ClickActionRule,
  point: Record<string, unknown>,
  widget: DashboardWidget,
): { chipLabel: string } | undefined {
  if (!rule.valueColumn || rule.valueColumn === point._clickedColumn) return;
  const chartOptions = widget.settings?.chartOptions as
    { hiddenColumns?: string | string[] } | undefined;
  const hidden = parseGroupByColumns(true, chartOptions?.hiddenColumns ?? []);
  if (!hidden?.includes(rule.valueColumn)) return;
  const cell = point._clickedValue;
  if (typeof cell === "string" || typeof cell === "number")
    return { chipLabel: `${cell}` };
}

/**
 * Resolves a single ClickActionRule against the clicked data point.
 */
function resolveRuleAction(
  rule: ClickActionRule,
  point: Record<string, unknown>,
  widget: DashboardWidget,
): ClickActionResult | null {
  const { type } = rule;
  const result: ClickActionResult = {};

  if (type === "set-parameter" || type === "set-parameter-and-navigate") {
    const mapping = rule.parameterMapping;
    if (!mapping) return null;
    const { parameterName, sourceField } = mapping;

    const { value, field: effectiveSourceField } = readRuleValue(
      rule,
      point,
      sourceField,
    );

    if (value === undefined) return null;
    const scalar = clickScalar(value);
    if (scalar === undefined) return null;
    const label = ((widget.settings ?? {}).title as string) || widget.chartType;
    result.setParameter = {
      parameterName,
      value: scalar,
      label,
      sourceField: effectiveSourceField,
      ...clickedText(rule, point, widget),
    };
  }

  if (type === "navigate-to-page" || type === "set-parameter-and-navigate") {
    const { targetPageId } = rule;
    if (!targetPageId) return null;
    result.navigateToPageId = targetPageId;
  }

  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Multi-rule resolution. Checks `rules[]` first, falls back to legacy single-rule behavior.
 */
export function resolveClickActions(
  widget: DashboardWidget,
  point: Record<string, unknown>,
): ClickActionResult | null {
  const clickAction = widget.settings?.clickAction as ClickAction | undefined;
  if (!clickAction) return null;

  const rules = clickAction.rules;
  if (!rules?.length) {
    return resolveClickAction(widget, point);
  }

  // A table cell click runs every rule on the clicked column; a chart click
  // runs every rule. Both merge the same way: later rules win on a page.
  const applicable =
    "_clickedColumn" in point
      ? rules.filter((r) => r.triggerColumn === point._clickedColumn)
      : rules;
  const merged: ClickActionResult = {};
  const params: NonNullable<ClickActionResult["setParameters"]> = [];

  for (const rule of applicable) {
    const ruleResult = resolveRuleAction(rule, point, widget);
    if (!ruleResult) continue;
    if (ruleResult.setParameter) params.push(ruleResult.setParameter);
    if (ruleResult.navigateToPageId)
      merged.navigateToPageId = ruleResult.navigateToPageId;
  }

  if (params.length === 1) merged.setParameter = params[0];
  if (params.length > 1) merged.setParameters = params;

  return Object.keys(merged).length > 0 ? merged : null;
}

/**
 * Derives which table columns are clickable from action rules.
 * When rules exist, extracts triggerColumn values.
 * Falls back to legacy clickableColumns when no rules.
 */
export function deriveClickableColumns(
  clickAction: ClickAction | undefined,
): string[] | undefined {
  if (!clickAction) return undefined;
  if (!clickAction.rules?.length)
    // Legacy: an empty list never restricted (the resolver agrees), so it is "all".
    return clickAction.clickableColumns?.length
      ? clickAction.clickableColumns
      : undefined;
  // A rule with no column makes no cell clickable: [] is "none", undefined "all".
  return clickAction.rules
    .map((r) => r.triggerColumn)
    .filter((c): c is string => !!c);
}
