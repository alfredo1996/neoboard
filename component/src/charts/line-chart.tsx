import { useMemo } from "react";
import { useFormatLocale } from "../lib/format-locale";
import * as echarts from "echarts/core";
import { VisualMapComponent } from "echarts/components";
import type { EChartsOption } from "echarts";
import { BaseChart, resolveSeriesPalette, useDarkMode } from "./base-chart";
import type { BaseChartProps, LineChartDataPoint } from "./types";
import { useContainerSize } from "@/hooks/useContainerSize";
import {
  buildAutoAriaDescription,
  buildEmptyDataOption,
  collectSeriesKeys,
  getCompactState,
  resolveShowLegend,
  buildCompactGrid,
  buildLegend,
  resolveItemColor,
  buildTooltipFormatter,
  normalizeDecimalPlaces,
  parseReferenceLines,
  buildMarkLineFromRefs,
  refAxisExtent,
  measureTextWidth,
  isTimeSeriesData,
  toTimeAxisValues,
  buildCategoryAxisLabel,
  buildTimeAxisLabelFormatter,
  lineAxisInsets,
  type ReferenceLine,
} from "./chart-utils";
import type { StylingRule } from "./styling-rule";

// Rule colours that vary along a line are drawn by a hidden visualMap (#1417).
echarts.use([VisualMapComponent]);

export interface LineChartProps extends Omit<BaseChartProps, "options"> {
  /** Array of data points. Each object has an `x` key and one or more numeric series keys. */
  data: LineChartDataPoint[];
  /** X-axis label */
  xAxisLabel?: string;
  /** Y-axis label */
  yAxisLabel?: string;
  /** Smooth the line curve */
  smooth?: boolean;
  /** Fill area under the line */
  area?: boolean;
  /** Show legend (auto-shown when multiple series) */
  showLegend?: boolean;
  /** Where to place the legend (#1053). */
  /** Fixed decimal places in the tooltip; -1 or unset = automatic */
  decimalPlaces?: number;
  /** Show data point markers */
  showPoints?: boolean;
  /** Line stroke width in pixels */
  lineWidth?: number;
  /** Show grid lines */
  showGridLines?: boolean;
  /** Use stepped line style */
  stepped?: boolean;
  /** Draw lines through missing (null) data points */
  connectNulls?: boolean;
  /** Show series name label at the end of each line */
  endLabel?: boolean;
  /** JSON string of reference lines: [{ value, label?, color? }] */
  referenceLines?: string;
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
  /**
   * Series names to render on a secondary (right) Y-axis. When non-empty,
   * the chart renders two independent Y-axes so series with different
   * scales can share the same chart.
   */
  rightAxisSeries?: string[];
  /** Right Y-axis label (used when rightAxisSeries is non-empty) */
  rightYAxisLabel?: string;
}

/**
 * Line chart for time-series and continuous data.
 * Accepts `data` as `Array<{ x, y }>` for single series
 * or `Array<{ x, series1, series2 }>` for multiple series.
 *
 * Adapts to container size:
 * - Below 300px wide: hides axis labels, tightens grid margins
 * - Below 200px tall: hides legend
 */
type RulePiece = { gt?: number; lt?: number; value?: number; color: string };

/**
 * The value intervals a line is coloured by (#1417). A rule's verdict on a
 * number can only change at one of the rules' own bounds, so asking the rule
 * engine at every bound and once inside every gap reproduces it exactly: the
 * line changes colour where it crosses the threshold, and a value no rule
 * matches keeps the series' palette colour.
 *
 * No finite bound (only text rules, or a missing parameter) means no gap to
 * sample, so it returns no pieces: ECharts 6.1.0 throws on a lone open-ended
 * piece and the line keeps its palette colour instead.
 *
 * ponytail: text operators (contains, starts_with) are not constant between
 * bounds on a number; next to a numeric bound they get one sample per gap.
 */
function buildRulePieces(
  rules: StylingRule[],
  paramValues: Record<string, unknown> | undefined,
  fallback: string,
  numbers: number[],
): RulePiece[] {
  const bounds = [
    ...new Set(
      rules
        .flatMap((r) => [
          r.parameterRef ? paramValues?.[r.parameterRef] : r.value,
          r.parameterRefTo ? paramValues?.[r.parameterRefTo] : r.valueTo,
        ])
        .filter((b) => b !== null && b !== undefined && b !== "")
        .map(Number)
        .filter(Number.isFinite),
    ),
  ].sort((a, b) => a - b);
  if (!bounds.length) return [];
  // ECharts 6.1.0 turns the gradient upright only when its first stop sits
  // below its last one, so a lone bound painted the line upside down (#2778).
  // A second bound a hair above it keeps them apart; "a hair" is relative to
  // the data too, or it vanishes in the pixel arithmetic.
  if (bounds.length === 1) {
    const scale = numbers.reduce(
      (max, n) => Math.max(max, Math.abs(n)),
      Math.max(Math.abs(bounds[0]), 1),
    );
    bounds.push(bounds[0] + scale * 1e-9);
  }
  const colourAt = (v: number) =>
    resolveItemColor(v, rules, paramValues) ?? fallback;

  let prev = bounds[0];
  const pieces: RulePiece[] = [
    { lt: prev, color: colourAt(prev - Math.abs(prev) - 1) },
  ];
  for (const bound of bounds) {
    if (bound !== prev) {
      pieces.push({ gt: prev, lt: bound, color: colourAt((prev + bound) / 2) });
    }
    pieces.push({ value: bound, color: colourAt(bound) });
    prev = bound;
  }
  pieces.push({ gt: prev, color: colourAt(prev + Math.abs(prev) + 1) });
  return pieces;
}

/**
 * Colour a series by its rules: one line colour when every drawn point gets
 * the same answer, otherwise value pieces for a visualMap (#1417). It used to
 * ask only the LAST point, so a rising series was drawn wholly "above".
 *
 * A single-value piece coloured unlike both neighbours (`==`, or `between`
 * with equal bounds) has zero width in the line gradient, so when a point
 * lands on one the series shows its symbols, which the visualMap colours.
 */
function resolveSeriesRuleColour(
  values: unknown[],
  rules: StylingRule[] | undefined,
  paramValues: Record<string, unknown> | undefined,
  fallback: () => string,
): { seriesColor?: string; pieces?: RulePiece[]; markPoints?: boolean } {
  if (!rules?.length) return {};
  const numbers = values.filter((v): v is number => typeof v === "number");
  const colours = new Set(
    numbers.map((v) => resolveItemColor(v, rules, paramValues)),
  );
  if (colours.size <= 1) return { seriesColor: [...colours][0] };
  const pieces = buildRulePieces(rules, paramValues, fallback(), numbers);
  if (!pieces.length) return {};
  const markPoints = pieces.some(
    (p, i) =>
      p.value !== undefined &&
      p.color !== pieces[i - 1].color &&
      p.color !== pieces[i + 1].color &&
      numbers.includes(p.value),
  );
  return { pieces, markPoints };
}

/** The value-axis stretch for the reference lines: [left axis, right axis]. */
function refExtentPerAxis(lines: ReferenceLine[], onRight: boolean) {
  const extent = refAxisExtent(lines);
  return onRight ? [{}, extent] : [extent, {}];
}

/** What the left and the right value axis share. */
function valueAxis(
  name: string | undefined,
  compact: boolean,
  splitLines: boolean,
) {
  return {
    type: "value" as const,
    name: compact ? undefined : name,
    nameLocation: "middle" as const,
    nameGap: 50,
    axisLabel: { show: !compact },
    splitLine: { show: splitLines },
  };
}

/** Room right of the plot: end labels sit past the last point (#2778). */
function planRightSide(
  endLabels: string[],
  dualAxis: boolean,
  width: number,
  compact: boolean,
) {
  const endLabelWidth = endLabels.length
    ? Math.ceil(
        Math.min(
          Math.max(...endLabels.map((name) => measureTextWidth(name, 12))),
          width / 4 || 100, // width is 0 until measured
          100,
        ),
      )
    : 0;
  const endLabelRoom = endLabelWidth ? endLabelWidth + 8 : 0;
  // A visible right axis moves past the end labels, which would otherwise
  // cover its numbers; containLabel then counts that offset itself.
  const axisRoom = dualAxis && !compact ? 56 : 0;
  const margin = compact ? 8 : 16;
  return {
    endLabelWidth,
    endLabelRoom,
    gridRight: axisRoom || margin + endLabelRoom,
    // About the plot: the card less its value ticks, titles and right side.
    plotWidth: width && width - (compact ? 60 : 100) - axisRoom - endLabelRoom,
  };
}

function LineChart({
  data,
  xAxisLabel,
  yAxisLabel,
  // v1.1 defaults (#822): a subtle area fill makes
  // charts look deliberately styled out of the box. Lines are unsmoothed
  // unless the author asks (#2226). The area fill defaults on for a single
  // series only: several overlapping fills turn muddy (#2702).
  smooth = false,
  area,
  showLegend,
  decimalPlaces,
  showPoints = false,
  lineWidth = 2,
  showGridLines = true,
  stepped = false,
  connectNulls = false,
  endLabel = false,
  referenceLines: referenceLinesJson,
  stylingRules,
  paramValues,
  rightAxisSeries,
  rightYAxisLabel,
  ariaDescription,
  colorPalette,
  samplingThreshold = 1000,
  samplingMethod = "lttb",
  enableDataZoom,
  ...rest
}: LineChartProps & { samplingThreshold?: number; samplingMethod?: string }) {
  const { width, height, containerRef } = useContainerSize();
  const { compact, hideLegend } = getCompactState(width, height);
  // Subscribed, not sampled: the memo below decides the area fill and the
  // empty-state colour from the theme, so it has to rebuild on a toggle (#1286).
  const dark = useDarkMode();
  const locale = useFormatLocale();

  const options = useMemo((): EChartsOption => {
    if (!data.length) return buildEmptyDataOption(dark);

    const seriesKeys = collectSeriesKeys(data, "x");
    const effectiveShowLegend = resolveShowLegend(
      showLegend,
      seriesKeys.length,
      hideLegend,
    );
    const refLines = parseReferenceLines(referenceLinesJson);
    const xValues = data.map((d) => d.x);
    const useTimeAxis = isTimeSeriesData(xValues);
    const timeValues = useTimeAxis ? toTimeAxisValues(xValues) : [];
    const rightAxisSet = new Set(rightAxisSeries ?? []);
    const useDualAxis = rightAxisSet.size > 0;
    const useSampling =
      samplingThreshold > 0 && data.length > samplingThreshold;

    // The reference lines hang on the first series, so its axis stretches.
    const [leftExtent, rightExtent] = refExtentPerAxis(
      refLines,
      useDualAxis && rightAxisSet.has(seriesKeys[0]),
    );
    const { endLabelWidth, endLabelRoom, gridRight, plotWidth } = planRightSide(
      endLabel ? seriesKeys : [],
      useDualAxis,
      width,
      compact,
    );
    const markLine = buildMarkLineFromRefs(refLines, "y", plotWidth);

    // ECharts keeps a name it pushes apart on the canvas, not above the plot,
    // so only a name drawn high enough to stay clear of the ticks and the
    // legend moves (about 70px below the plot, 14px a name). The rest stay at
    // their line's end, and any name still colliding drops out.
    const lowestMovable = height - 70 - seriesKeys.length * 14;
    const endLabelLayout = (drawn: { labelRect: { y: number } }) => ({
      ...(drawn.labelRect.y < lowestMovable
        ? { moveOverlap: "shiftY" as const }
        : {}),
      hideOverlap: true,
    });

    const leftYAxis = {
      ...valueAxis(yAxisLabel, compact, showGridLines),
      ...leftExtent,
    };
    const rightYAxis = {
      // Only the left axis draws grid split lines to avoid visual clutter
      ...valueAxis(rightYAxisLabel, compact, false),
      offset: endLabelRoom,
      ...rightExtent,
    };

    const visualMap: Array<{
      type: "piecewise";
      show: false;
      seriesIndex: number;
      dimension: number;
      pieces: RulePiece[];
    }> = [];
    const buildSeries = (key: string, idx: number) => {
      const { seriesColor, pieces, markPoints } = resolveSeriesRuleColour(
        data.map((d) => d[key]),
        stylingRules,
        paramValues,
        () => {
          const palette = resolveSeriesPalette(colorPalette);
          return palette[idx % palette.length];
        },
      );
      if (pieces) {
        // dimension 1 is the value on both axis types; ECharts only draws a
        // line gradient along an x or y dimension.
        visualMap.push({
          type: "piecewise",
          show: false,
          seriesIndex: idx,
          dimension: 1,
          pieces,
        });
      }
      return {
        name: key,
        type: "line" as const,
        yAxisIndex: useDualAxis && rightAxisSet.has(key) ? 1 : 0,
        data: useTimeAxis
          ? data.map((d, i) => [timeValues[i], d[key]])
          : data.map((d) => d[key] as number | null),
        smooth,
        step: stepped ? ("start" as const) : undefined,
        connectNulls,
        endLabel: endLabel
          ? {
              show: true,
              formatter: "{a}",
              width: endLabelWidth,
              overflow: "truncate" as const,
            }
          : undefined,
        labelLayout: endLabel ? endLabelLayout : undefined,
        lineStyle: { width: lineWidth, color: seriesColor },
        itemStyle: seriesColor ? { color: seriesColor } : undefined,
        showSymbol: showPoints || !!markPoints,
        // Flat 10% fill in both themes (#2227), tinted by a styling rule when
        // one resolved a colour; otherwise ECharts uses the series colour.
        areaStyle:
          (area ?? seriesKeys.length === 1)
            ? { opacity: 0.1, ...(seriesColor ? { color: seriesColor } : {}) }
            : undefined,
        emphasis: seriesKeys.length > 1 ? { focus: "series" as const } : {},
        // LTTB downsampling for large datasets
        ...(useSampling
          ? { sampling: samplingMethod as "lttb" | "average" | "max" | "min" }
          : {}),
        // Attach reference lines to the first series only
        ...(idx === 0 && markLine ? { markLine } : {}),
      };
    };

    const series = seriesKeys.map((key, idx) => buildSeries(key, idx));

    return {
      ...(visualMap.length ? { visualMap } : {}),
      tooltip: {
        trigger: "axis",
        formatter: buildTooltipFormatter({
          decimalPlaces: normalizeDecimalPlaces(decimalPlaces),
          locale,
        }),
      },
      legend: buildLegend(effectiveShowLegend),
      grid: {
        ...buildCompactGrid(compact, effectiveShowLegend),
        // Keep room for the y-axis labels; the legend is bottom-only (#1592).
        left: compact ? 8 : 48,
        right: gridRight,
        // A reference label at the top of the axis needs room above the plot.
        ...(markLine ? { top: 20 } : {}),
      },
      // Built as two literals rather than one object with ternaries: ECharts
      // discriminates the axis union on `type`, so a `"time" | "category"`
      // union defeats narrowing and the whole option fails to type-check.
      // Compact drops the axis *name* and the value numbers, never the x
      // labels (#1247). The category branch takes the shared config so long
      // labels truncate exactly as they do on the bar chart; the time branch
      // keeps plain labels, since ECharts formats and thins dates itself and
      // the rotation heuristic is meaningless for them.
      xAxis: useTimeAxis
        ? {
            type: "time" as const,
            name: compact ? undefined : xAxisLabel,
            nameLocation: "middle" as const,
            nameGap: 30,
            axisLabel: {
              show: true,
              // A wider boundary label ("Oct 2024") must not run into the day
              // labels beside it; the crowded one is skipped (#2705).
              hideOverlap: true,
              formatter: buildTimeAxisLabelFormatter(locale),
            },
          }
        : {
            type: "category" as const,
            data: xValues.map(String),
            name: compact ? undefined : xAxisLabel,
            nameLocation: "middle" as const,
            nameGap: 30,
            axisLabel: buildCategoryAxisLabel(xValues.length, {
              containerWidth: width,
              compact,
              zoom: enableDataZoom,
              // grid.left 48 + right (56 with a second axis, else 16)
              insets: lineAxisInsets(compact, useDualAxis) + endLabelRoom,
            }),
          },
      yAxis: useDualAxis ? [leftYAxis, rightYAxis] : leftYAxis,
      series,
    };
  }, [
    data,
    xAxisLabel,
    yAxisLabel,
    smooth,
    area,
    showLegend,
    showPoints,
    lineWidth,
    showGridLines,
    stepped,
    connectNulls,
    endLabel,
    referenceLinesJson,
    stylingRules,
    paramValues,
    rightAxisSeries,
    rightYAxisLabel,
    compact,
    hideLegend,
    width,
    height,
    samplingThreshold,
    samplingMethod,
    dark,
    locale,
    decimalPlaces,
    colorPalette,
    enableDataZoom,
  ]);

  // Auto-derive a screen-reader description from the data shape so the
  // generic "Chart visualization" fallback is only used when the chart is
  // truly empty. Callers can still pass an explicit ariaDescription to
  // override (e.g., a widget title that already conveys the meaning).
  const effectiveAria =
    ariaDescription ??
    buildAutoAriaDescription("Line chart", data, "x", "points");

  return (
    <div ref={containerRef} className="h-full w-full">
      <BaseChart
        options={options}
        colorPalette={colorPalette}
        {...rest}
        enableDataZoom={enableDataZoom}
        ariaDescription={effectiveAria}
      />
    </div>
  );
}

export { LineChart };
