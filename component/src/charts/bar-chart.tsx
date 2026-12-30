import { useMemo } from "react";
import type { EChartsOption } from "echarts";
import { BaseChart, resolveSeriesPalette, useDarkMode } from "./base-chart";
import type { BaseChartProps, BarChartDataPoint } from "./types";
import { useContainerSize } from "@/hooks/useContainerSize";
import { useFormatLocale } from "../lib/format-locale";
import {
  buildAutoAriaDescription,
  collectSeriesKeys,
  getCompactState,
  resolveShowLegend,
  buildCompactGrid,
  buildLegend,
  resolveItemColor,
  buildTooltipFormatter,
  buildPercentTooltipFormatter,
  formatNumber,
  formatOneDecimal,
  normalizeDecimalPlaces,
  buildCategoryAxisLabel,
  parseReferenceLines,
  highlight,
  buildMarkLineFromRefs,
  refAxisExtent,
  axisShare,
  REF_LABEL_ROW,
  readableLabelColor,
} from "./chart-utils";
import type { StylingRule } from "./styling-rule";

/** Hides a stacked bar's number when its segment cannot hold it (#2778). */
function hideUnlessItFits({
  rect,
  labelRect,
}: {
  rect: { width: number; height: number };
  labelRect: { width: number; height: number };
}) {
  return labelRect.width > rect.width || labelRect.height > rect.height
    ? { fontSize: 0 }
    : {};
}

export type BarStackMode = "none" | "stacked" | "percent";

export interface BarChartProps extends Omit<BaseChartProps, "options"> {
  /** Array of data points. Each object has a `label` key and one or more numeric series keys. */
  data: BarChartDataPoint[];
  /** Bar orientation */
  orientation?: "vertical" | "horizontal";
  /** Stack mode: none (grouped), stacked (absolute), percent (100% stacked) */
  stackMode?: BarStackMode;
  /** Show values on bars */
  showValues?: boolean;
  /** Fixed decimal places in the tooltip and value labels; -1 or unset = automatic */
  decimalPlaces?: number;
  /** Show legend (auto-shown when multiple series) */
  showLegend?: boolean;
  /** Bar width in pixels; 0 means auto */
  barWidth?: number;
  /** Gap between bars in a group (e.g. "30%") */
  barGap?: string;
  /** Show Y-axis grid lines */
  showGridLines?: boolean;
  /** X-axis name label */
  xAxisLabel?: string;
  /** Y-axis name label */
  yAxisLabel?: string;
  /** Override axis label rotation angle (0-90). Omit for automatic. */
  axisLabelRotation?: number;
  /** JSON string of reference lines: [{ value, label?, color? }] */
  referenceLines?: string;
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
  /** Category labels kept in colour while the rest drop to grey (#2226). */
  highlighted?: unknown[];
}

/**
 * Bar chart for categorical comparisons.
 * Accepts `data` as `Array<{ label, value }>` for single series
 * or `Array<{ label, series1, series2 }>` for grouped/stacked bars.
 *
 * Adapts to container size:
 * - Below 300px wide: hides value labels and axis labels, tightens grid
 * - Below 200px tall: hides legend
 */
function BarChart({
  data,
  orientation = "vertical",
  stackMode = "none",
  showValues = false,
  decimalPlaces,
  showLegend,
  barWidth = 0,
  barGap = "30%",
  showGridLines = true,
  xAxisLabel,
  yAxisLabel,
  axisLabelRotation,
  referenceLines: referenceLinesJson,
  stylingRules,
  paramValues,
  highlighted,
  enableDataZoom,
  ariaDescription,
  ...rest
}: BarChartProps) {
  const { width, height, containerRef } = useContainerSize();
  const { compact, hideLegend } = getCompactState(width, height);

  const isPercent = stackMode === "percent";
  const isStacked = stackMode === "stacked" || isPercent;
  const dark = useDarkMode();
  const { colorPalette } = rest;
  const locale = useFormatLocale();
  // Same marks, same identity: the app builds a fresh array per render.
  const selectedKey = JSON.stringify(highlighted ?? []);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- highlighted: the app builds a new array every render; selectedKey is its content
  const selectedNames = useMemo(() => highlighted ?? [], [selectedKey]);

  const options = useMemo((): EChartsOption => {
    // ponytail: no empty-data branch here. BarChart renders a DOM empty state
    // and never mounts BaseChart when data is empty (#1053), so the option
    // built on that path was never handed to ECharts. The body below is
    // total over an empty array — it produces an unused option, not a throw.

    const seriesKeys = collectSeriesKeys(data, "label");

    // Pre-compute row totals for percentage normalization
    const rowTotals = isPercent
      ? data.map((d) =>
          seriesKeys.reduce((sum, key) => {
            const v = Number(d[key]);
            return sum + (Number.isFinite(v) ? Math.abs(v) : 0);
          }, 0),
        )
      : [];
    const effectiveShowLegend = resolveShowLegend(
      showLegend,
      seriesKeys.length,
      hideLegend,
    );
    const isHorizontal = orientation === "horizontal";
    const effectiveShowValues = compact ? false : showValues;
    const effectiveBarWidth = barWidth > 0 ? barWidth : undefined;
    // Legacy colorThresholds removed — styling is now handled exclusively
    // via stylingRules (migrated at the card-container level).
    const refLines = parseReferenceLines(referenceLinesJson);
    // The value axis is X when the chart is horizontal — the markLine has to
    // follow the same swap the axes do below (#1548).
    // Vertical: about the plot, the card less its value ticks and title.
    const valueSide = compact ? 60 : 100;
    const markLine = buildMarkLineFromRefs(
      refLines,
      isHorizontal ? "x" : "y",
      width && width - (isHorizontal ? 0 : valueSide),
    );

    const categoryLabels = data.map((d) => d.label);
    const axisLabelConfig = buildCategoryAxisLabel(categoryLabels.length, {
      rotateOverride: axisLabelRotation,
      containerWidth: width,
      categoryAxis: isHorizontal ? "y" : "x",
      compact,
      zoom: enableDataZoom,
    });

    const categoryAxis = {
      type: "category" as const,
      data: categoryLabels,
      axisLabel: axisLabelConfig,
      axisPointer: { type: "shadow" as const },
      // A category y axis draws bottom-up; inverse puts the first row on top (#2709).
      ...(isHorizontal ? { inverse: true } : {}),
      name: compact ? undefined : isHorizontal ? yAxisLabel : xAxisLabel,
      nameLocation: "middle" as const,
      nameGap: axisLabelConfig.rotate > 0 ? 50 : 30,
    };
    const valueAxis = {
      type: "value" as const,
      axisLabel: {
        show: !compact,
        ...(isPercent ? { formatter: "{value}%" } : {}),
      },
      splitLine: { show: showGridLines },
      name: compact ? undefined : isHorizontal ? xAxisLabel : yAxisLabel,
      nameLocation: "middle" as const,
      nameGap: 50,
      ...refAxisExtent(refLines),
      ...(isPercent ? { max: 100 } : {}),
    };

    // A horizontal bar's reference label hangs from its line towards the middle
    // of the axis, so it stays on the card and takes no width (#2778).
    const rowValues = data.flatMap((d) => {
      const values = seriesKeys.map((key) => Number(d[key]) || 0);
      return isStacked
        ? [
            values.reduce((sum, v) => sum + Math.max(v, 0), 0),
            values.reduce((sum, v) => sum + Math.min(v, 0), 0),
          ]
        : values;
    });
    const share = axisShare([
      ...(isPercent ? [100] : rowValues),
      ...refLines.map((line) => line.value),
    ]);
    const placedMarkLine =
      markLine && isHorizontal
        ? {
            ...markLine,
            data: markLine.data.map((d) => ({
              ...d,
              label: {
                ...d.label,
                align:
                  share(d.xAxis!) > 0.5
                    ? ("right" as const)
                    : ("left" as const),
              },
            })),
          }
        : markLine;

    const extraRows = isHorizontal ? refLines.length - 1 : 0;

    // On the card for a grouped bar; inside its own segment for a stacked one,
    // where "outside" is the next segment (#2778).
    const stackedPosition = isStacked ? ("inside" as const) : undefined;
    const outsidePosition = isHorizontal
      ? ("right" as const)
      : ("top" as const);
    const palette = resolveSeriesPalette(colorPalette);
    // A number inside a segment has to read on that segment's own fill.
    const onOwnFill = <T extends { itemStyle?: { color?: string } }>(
      item: T,
    ) => {
      const fill = item.itemStyle?.color;
      return isStacked && fill
        ? { ...item, label: { color: readableLabelColor(fill) } }
        : item;
    };

    // Same rounding for the tooltip and the value labels, so a bar never shows
    // one number on the bar and another on hover (#1581). In percent mode the
    // values are percentages, which carry their own precision rule — one
    // decimal, matching the tooltip beside them and pie (#1248, #1587).
    const dp = normalizeDecimalPlaces(decimalPlaces);
    const labelFormatter = (p: { value?: unknown }) => {
      if (typeof p.value !== "number") return String(p.value ?? "");
      return isPercent
        ? formatOneDecimal(p.value, locale)
        : formatNumber(p.value, {
            context: "label",
            decimalPlaces: dp,
            locale,
          });
    };

    return {
      tooltip: {
        trigger: "axis" as const,
        axisPointer: { type: "shadow" as const },
        formatter: isPercent
          ? buildPercentTooltipFormatter(seriesKeys, data, locale)
          : buildTooltipFormatter(
              { decimalPlaces: dp, locale },
              { total: isStacked },
            ),
      },
      legend: buildLegend(effectiveShowLegend),
      grid: {
        ...buildCompactGrid(compact, effectiveShowLegend),
        // containLabel makes room for tick labels but not for the axis name,
        // which fell off the card (#1420, #2778). Containing "all" moves the
        // name past the labels and keeps it on the canvas.
        containLabel: false,
        outerBoundsMode: "same" as const,
        outerBoundsContain: "all" as const,
        // Room for the reference labels above the plot, a row each when
        // the lines are upright.
        ...(markLine ? { top: 20 + extraRows * REF_LABEL_ROW } : {}),
      },
      xAxis: isHorizontal ? valueAxis : categoryAxis,
      yAxis: isHorizontal ? categoryAxis : valueAxis,
      series: seriesKeys.map((key, idx) => ({
        name: key,
        type: "bar" as const,
        data: data.map((d, rowIdx) => {
          const rawValue = d[key];
          const numericValue =
            typeof rawValue === "number" ? rawValue : Number(rawValue);

          // In percent mode, normalize to percentage of row total
          let displayValue = rawValue as number | string | null;
          if (isPercent) {
            const total = rowTotals[rowIdx];
            displayValue =
              total > 0 && Number.isFinite(numericValue)
                ? Math.round((numericValue / total) * 10000) / 100
                : 0;
          }

          // The RAW cell, not numericValue: Number(null) is 0 and finite, so
          // coercing here handed the rule engine a zero for every missing
          // cell and `is_null` could never fire (#1655).
          const color = resolveItemColor(rawValue, stylingRules, paramValues);
          if (selectedNames.length) {
            // Highlight (#2226): the clicked category keeps its colour, the
            // others drop to grey. Keyed by the category label.
            const point = {
              name: d.label,
              value: displayValue,
              ...(color ? { itemStyle: { color } } : {}),
            };
            return onOwnFill(highlight([point], selectedNames, dark)[0]);
          }
          return color
            ? onOwnFill({ value: displayValue, itemStyle: { color } })
            : displayValue;
        }),
        stack: isStacked ? "total" : undefined,
        barWidth: effectiveBarWidth,
        // Narrow bars (#2227): a lone bar is not a slab. An explicit width wins.
        barMaxWidth: effectiveBarWidth ? undefined : 56,
        barGap,
        label: effectiveShowValues
          ? {
              show: true,
              position: stackedPosition ?? outsidePosition,
              formatter: labelFormatter,
              ...(isStacked
                ? { color: readableLabelColor(palette[idx % palette.length]) }
                : {}),
            }
          : undefined,
        labelLayout:
          effectiveShowValues && isStacked ? hideUnlessItFits : undefined,
        emphasis: seriesKeys.length > 1 ? { focus: "series" as const } : {},
        // Attach reference lines to the first series only
        ...(idx === 0 && placedMarkLine ? { markLine: placedMarkLine } : {}),
      })),
    };
  }, [
    data,
    orientation,
    isStacked,
    isPercent,
    showValues,
    decimalPlaces,
    showLegend,
    barWidth,
    barGap,
    showGridLines,
    xAxisLabel,
    yAxisLabel,
    axisLabelRotation,
    referenceLinesJson,
    stylingRules,
    paramValues,
    selectedNames,
    dark,
    locale,
    enableDataZoom,
    compact,
    hideLegend,
    colorPalette,
    // #1546: `width` is read via buildCategoryAxisLabel. Omitting it latched
    // the axis rotation to the width-0 fallback until an unrelated dep changed
    // identity.
    width,
  ]);

  // Auto-derive a screen-reader description from the data shape so the
  // generic "Chart visualization" fallback is only used when the chart is
  // truly empty. Callers can still pass an explicit ariaDescription to
  // override (e.g., a widget title that already conveys the meaning).
  const effectiveAria =
    ariaDescription ??
    buildAutoAriaDescription("Bar chart", data, "label", "categories");

  return (
    <div ref={containerRef} className="h-full w-full">
      {data.length === 0 ? (
        // The ECharts "No data" title is canvas-only; render a DOM element so
        // the empty state is visible to screen readers too (#1053).
        <div
          role="status"
          data-testid="bar-chart-empty"
          className="flex h-full w-full items-center justify-center text-sm text-muted-foreground"
        >
          No data
        </div>
      ) : (
        <BaseChart
          options={options}
          {...rest}
          enableDataZoom={enableDataZoom}
          ariaDescription={effectiveAria}
        />
      )}
    </div>
  );
}

export { BarChart };
