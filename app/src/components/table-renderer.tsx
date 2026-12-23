"use client";

import React, { useMemo, useRef, useState, useEffect } from "react";
import {
  EmptyState,
  DataGrid,
  parseColorThresholds,
  resolveThresholdColor,
  interpolateColor,
  contrastTextColor,
} from "@neoboard/components";
import type {
  StylingRule,
  ColorScaleConfig,
  DataGridColumn,
  DataGridColumnMeta,
} from "@neoboard/components";
import { formatCell } from "@neoboard/components/cell-text";
import {
  isNumericCell,
  toChartNumber,
} from "@neoboard/components/numeric-cell";
import { parseGroupByColumns } from "@/lib/widget/table-utils";
import {
  resolveStylingRuleRowStyle,
  makeCellStyleResolver,
} from "@/lib/widget/table-styling";

const AGG_SYMBOLS: Record<string, string> = {
  sum: "Σ",
  mean: "μ",
  median: "M̃",
  count: "#",
  min: "min",
  max: "max",
};

type GridRow = { getValue: (columnId: string) => unknown };
type GridColumn = DataGridColumn<Record<string, unknown>>;

// Module scope: flexRender mounts a renderer as a component, so a new
// function per refresh remounted every header and cell (#2106).
const ValueCell: GridColumn["cell"] = ({ getValue, column }) => {
  const v = getValue();
  if (v === null || v === undefined)
    return <span className="text-muted-foreground">null</span>;
  // The grid knows the separator and the widget's number format (#2222).
  const format = (column.columnDef.meta as DataGridColumnMeta | undefined)
    ?.formatNumber;
  const isFigure =
    typeof v === "number" ||
    (isNumericCell(v) &&
      (column.columnDef.meta as DataGridColumnMeta | undefined)?.numeric);
  const display =
    isFigure && format ? format(v as number | string) : formatCell(v);
  return (
    <span
      className="inline-block align-bottom truncate max-w-[240px]"
      title={display}
    >
      {display}
    </span>
  );
};

const AggregatedCell: GridColumn["aggregatedCell"] = ({ column, getValue }) => {
  const v = getValue();
  const format = (column.columnDef.meta as DataGridColumnMeta | undefined)
    ?.formatAggregate;
  if (v == null) return null;
  // The columns memo sets a name here, never a function.
  const symbol = AGG_SYMBOLS[column.columnDef.aggregationFn as string] ?? "Σ";
  return (
    <span className="text-muted-foreground text-xs font-medium">
      {symbol} {typeof v === "number" && format ? format(v) : formatCell(v)}
    </span>
  );
};

/**
 * One collator for every sort. `localeCompare` with options builds a new one
 * per call, which was most of a 5000-row sort's time.
 */
const byText = new Intl.Collator(undefined, { numeric: true });

/**
 * An object column groups, filters and sorts by the text its cells show
 * (#2050, #2070). TanStack reads the accessor's raw value, which the click
 * action needs: every node grouped under "[object Object]" in one group
 * headed by its first node, the filter matched "object", and the sort saw
 * every node as equal. A column of primitives keeps the grid's own filter
 * and comparators, numeric sort included.
 */
function byDisplayText(key: string) {
  return {
    getGroupingValue: (row: Record<string, unknown>) => formatCell(row[key]),
    filterFn: (row: GridRow, columnId: string, filterValue: unknown) =>
      formatCell(row.getValue(columnId))
        .toLowerCase()
        .includes(formatCell(filterValue).toLowerCase()),
    // ponytail: the remaining cost is formatting both cells on each
    // comparison; cache the text per value if a large sort shows up as slow.
    sortingFn: (a: GridRow, b: GridRow, columnId: string) =>
      byText.compare(
        formatCell(a.getValue(columnId)),
        formatCell(b.getValue(columnId)),
      ),
  };
}

export interface TableRendererProps {
  data: unknown;
  settings?: Record<string, unknown>;
  onCellClick?: (info: {
    column: string;
    value: unknown;
    row: Record<string, unknown>;
  }) => void;
  /** Restrict which columns are clickable. Undefined = all columns; empty = none (the grid's rule). */
  clickableColumns?: string[];
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
  /** Color scale configs for gradient cell backgrounds */
  colorScales?: ColorScaleConfig[];
}

/**
 * Auto-generates columns and renders DataGrid from query result records.
 * Uses a ResizeObserver on the wrapper div to pass a live containerHeight so
 * DataGrid can calculate the dynamic page size automatically.
 */
export function TableRenderer({
  data,
  settings = {},
  onCellClick,
  clickableColumns,
  stylingRules,
  paramValues,
  colorScales,
}: Readonly<TableRendererProps>) {
  const records = useMemo(() => (Array.isArray(data) ? data : []), [data]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerHeight, setContainerHeight] = useState<number | undefined>(
    undefined,
  );

  const decimalPlaces =
    typeof settings.decimalPlaces === "number" && settings.decimalPlaces >= 0
      ? settings.decimalPlaces
      : undefined;
  const enableSorting = settings.enableSorting !== false;
  const enableColumnResizing = settings.enableColumnResizing === true;
  const enableGrouping = settings.enableGrouping === true;
  const initialGrouping = useMemo(
    () =>
      parseGroupByColumns(
        enableGrouping,
        // Both shapes reach here: the editor writes a comma-separated string,
        // saved/imported layouts carry an array (#1395).
        settings.groupBy as string | string[],
      ),
    [enableGrouping, settings.groupBy],
  );

  // Hidden columns stay in the rows (a click action and a styling rule read
  // them) but get no column, so the grid never draws, searches or sorts them.
  const hiddenColumns = settings.hiddenColumns;
  const shownKeys = useMemo(() => {
    // Both shapes, as Group by: the editor writes a comma-separated string,
    // imported layouts an array. (ponytail: a column name with a comma cannot
    // be hidden from the editor, same ceiling as Group by.)
    const hide = new Set(
      parseGroupByColumns(true, hiddenColumns as string | string[]),
    );
    return records.length
      ? Object.keys(records[0]).filter((k) => !hide.has(k))
      : [];
  }, [records, hiddenColumns]);

  // A hidden column cannot group: left in, the grid shows its Collapse all bar
  // over plain rows. The grid resets its groups and its page whenever this
  // array is a new one, so it is keyed on its contents: new rows, or hiding a
  // column that does not group, hand the grid the same array.
  const groupingKey = JSON.stringify(
    initialGrouping?.filter((c) => shownKeys.includes(c)),
  );
  const shownGrouping = useMemo(
    () =>
      groupingKey === undefined
        ? undefined
        : (JSON.parse(groupingKey) as string[]),
    [groupingKey],
  );

  // Track the container's height so DataGrid can compute the page size.
  // The container only exists while there is a table to draw (not behind the
  // empty message), so the measuring restarts when it mounts.
  const hasTable = records.length > 0 && shownKeys.length > 0;
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setContainerHeight(entry.contentRect.height);
      }
    });
    observer.observe(el);
    // Capture the initial height before the first ResizeObserver callback.
    setContainerHeight(el.getBoundingClientRect().height);

    return () => observer.disconnect();
  }, [hasTable]);

  const aggregationFn = ((settings.aggregationFn as string) || "sum") as
    "sum" | "mean" | "median" | "count" | "min" | "max";

  const columns = useMemo((): DataGridColumn<Record<string, unknown>>[] => {
    if (!records.length) return [];
    return shownKeys.map((key) => {
      // Detect numeric columns for automatic aggregation in grouped mode
      const isNumeric = records.some(
        (r) => typeof (r as Record<string, unknown>)[key] === "number",
      );
      const holdsObjects = records.some((r) => {
        const v = (r as Record<string, unknown>)[key];
        return typeof v === "object" && v !== null;
      });
      return {
        ...(holdsObjects ? byDisplayText(key) : {}),
        id: key,
        accessorFn: (row: Record<string, unknown>) => row[key],
        // A string header: the grid makes it the column's menu button.
        header: key,
        cell: ValueCell,
        ...(enableGrouping && isNumeric
          ? { aggregationFn, aggregatedCell: AggregatedCell }
          : {}),
      };
    });
  }, [records, shownKeys, enableGrouping, aggregationFn]);

  const thresholds = useMemo(() => {
    const raw =
      typeof settings.colorThresholds === "string"
        ? settings.colorThresholds
        : "";
    return parseColorThresholds(raw);
  }, [settings.colorThresholds]);

  const thresholdColumn =
    typeof settings.colorThresholdsColumn === "string"
      ? settings.colorThresholdsColumn
      : "";

  // Compute a single fallback numeric column once so every row is colored consistently.
  const fallbackThresholdColumn = useMemo(() => {
    if (!records.length) return undefined;
    return Object.keys(records[0]).find(
      (k) => typeof (records[0] as Record<string, unknown>)[k] === "number",
    );
  }, [records]);

  // enablePagination defaults to true per chart-options-schema.
  const enablePagination = settings.enablePagination !== false;

  const getRowStyle = useMemo(() => {
    if (stylingRules?.length) {
      // Fallback column for rules without an explicit column
      const defaultCol = thresholdColumn || fallbackThresholdColumn;
      return (row: Record<string, unknown>): React.CSSProperties | undefined =>
        resolveStylingRuleRowStyle(stylingRules, row, defaultCol, paramValues);
    }
    if (thresholds.length > 0) {
      return (
        row: Record<string, unknown>,
      ): React.CSSProperties | undefined => {
        const col =
          thresholdColumn && thresholdColumn in row
            ? thresholdColumn
            : fallbackThresholdColumn;
        if (!col) return undefined;
        const val = row[col];
        if (typeof val !== "number") return undefined;
        const color = resolveThresholdColor(val, thresholds);
        if (!color) return undefined;
        return { backgroundColor: color, color: contrastTextColor(color) };
      };
    }
    return undefined;
  }, [
    stylingRules,
    paramValues,
    thresholds,
    thresholdColumn,
    fallbackThresholdColumn,
  ]);

  // Compute per-column min/max for color scales
  const columnMinMax = useMemo(() => {
    if (!colorScales?.length || !records.length)
      return new Map<string, { min: number; max: number }>();
    const result = new Map<string, { min: number; max: number }>();
    for (const scale of colorScales) {
      let min = Infinity;
      let max = -Infinity;
      for (const row of records) {
        const val = toChartNumber(
          (row as Record<string, unknown>)[scale.column],
        );
        if (val === null) continue;
        min = Math.min(min, val);
        max = Math.max(max, val);
      }
      if (min !== Infinity) result.set(scale.column, { min, max });
    }
    return result;
  }, [colorScales, records]);

  const colorScaleStyle = useMemo(() => {
    if (!colorScales?.length) return undefined;
    return (
      row: Record<string, unknown>,
      columnId: string,
    ): React.CSSProperties | undefined => {
      const scale = colorScales.find((s) => s.column === columnId);
      if (!scale) return undefined;
      const bounds = columnMinMax.get(columnId);
      if (!bounds) return undefined;
      // Number(null) and Number("") are 0, which painted a blank cell (#2105).
      const val = toChartNumber(row[columnId]);
      if (val === null) return undefined;
      const bg = interpolateColor(
        val,
        bounds.min,
        bounds.max,
        scale.minColor,
        scale.maxColor,
      );
      return { backgroundColor: bg, color: contrastTextColor(bg) };
    };
  }, [colorScales, columnMinMax]);

  // A rule that names a column paints that column's cell. Unscoped rules go
  // through getRowStyle and paint the row, as they always have (#1418).
  const getCellStyle = useMemo(
    () => makeCellStyleResolver(stylingRules, colorScaleStyle, paramValues),
    [stylingRules, colorScaleStyle, paramValues],
  );

  const emptyMessage =
    (settings.emptyMessage as string | undefined) ?? "No data";
  if (!records.length || !shownKeys.length) {
    return <EmptyState title={emptyMessage} className="py-6" />;
  }

  // Avoid the pagination "flash" on first render: when pagination is enabled
  // we depend on the measured container height to compute the page size. If
  // we render before the ResizeObserver fires, DataGrid mounts with the
  // default `pageSize=10`, then immediately re-renders with the dynamic size —
  // which visibly snaps the row count. Render an empty wrapper on the first
  // tick instead so the observer can measure, then commit a single DataGrid.
  // Treat 0/negative as "not ready" too — the wrapper can momentarily measure
  // to 0 before layout settles, which would otherwise trigger the same snap.
  const hasUsableHeight = containerHeight !== undefined && containerHeight > 0;
  const awaitingHeight = enablePagination && !hasUsableHeight;

  // Derive a screen-reader description from data shape — the underlying
  // <table> has no top-level label and the wrapper is otherwise just a
  // scroll container, so AT users hit it with no context.
  const columnCount = shownKeys.length;
  const ariaLabel =
    (settings.ariaLabel as string | undefined) ??
    `Table with ${records.length} rows and ${columnCount} columns`;

  return (
    <section
      ref={containerRef}
      className="-mx-2 h-full overflow-y-auto"
      aria-label={ariaLabel}
    >
      {awaitingHeight ? null : (
        <DataGrid
          key={enableGrouping ? `grp-${aggregationFn}` : undefined}
          columns={columns}
          data={records as Record<string, unknown>[]}
          enableSorting={enableSorting}
          enableColumnResizing={enableColumnResizing}
          enableSelection={settings.enableSelection as boolean | undefined}
          enableGlobalFilter={settings.enableGlobalFilter === true}
          enablePagination={enablePagination}
          // Passed through as-is, NOT `?? 10`: collapsing "unset" into a
          // number here is what made the Page Size control inert, because
          // DataGrid could no longer tell a configured 10 from no value at
          // all and always preferred the container height (#1530).
          pageSize={settings.pageSize as number | undefined}
          // "auto" and -1 are the option defaults: leave the grid's own.
          numberFormat={
            settings.numberFormat === "auto"
              ? undefined
              : (settings.numberFormat as
                  "comma" | "compact" | "percent" | "plain" | undefined)
          }
          decimalPlaces={decimalPlaces}
          containerHeight={
            enablePagination && hasUsableHeight ? containerHeight : undefined
          }
          onCellClick={onCellClick}
          clickableColumns={clickableColumns}
          getRowStyle={getRowStyle}
          getCellStyle={getCellStyle}
          enableGrouping={enableGrouping}
          initialGrouping={shownGrouping}
        />
      )}
    </section>
  );
}
