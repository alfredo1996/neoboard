import { useMemo } from "react";
import { useFormatLocale } from "../lib/format-locale";
import * as echarts from "echarts/core";
import { GaugeChart as EGaugeChart } from "echarts/charts";
import { TitleComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption, GaugeSeriesOption } from "echarts";
import { BaseChart, useDarkMode, resolveSeriesPalette } from "./base-chart";
import type { BaseChartProps } from "./types";
import { useContainerSize } from "@/hooks/useContainerSize";
import {
  buildEmptyDataOption,
  escapeHtml,
  formatNumber,
  normalizeDecimalPlaces,
  resolveItemColor,
  parseGaugeThresholdZones,
} from "./chart-utils";
import { CHART_FONT_FAMILY, TODAY_LINE_COLOR, TRACK_COLOR } from "./theme";
import type { StylingRule } from "./styling-rule";
import { fitFontSize } from "./fit-text";

// Room each side of the arc for an end label such as "1,000,000", in px.
const LABEL_ROOM = 50;

// Half the width of a threshold tick, as a share of the arc. Two zones closer
// than twice this (0.8%) would overlap, so the later tick is skipped.
const TICK_HALF = 0.004;

/** The value as the face prints it, as Single Value does: the author's decimals or the value's own. */
const faceText = (
  v: number,
  decimalPlaces?: number,
  prefix?: string,
  suffix?: string,
  locale?: string,
) =>
  formatNumber(v, {
    numberFormat: "comma",
    decimalPlaces: normalizeDecimalPlaces(decimalPlaces),
    prefix,
    suffix,
    locale,
  });

/** A transparent arc with one thin coloured tick at the end of each zone. */
function zoneTicks(zones: [number, string][]): [number, string][] {
  const stops: [number, string][] = [];
  let last = 0;
  for (const [stop, color] of [...zones].sort((a, b) => a[0] - b[0])) {
    if (stop <= last + TICK_HALF || stop >= 1) continue;
    stops.push([stop - TICK_HALF, "transparent"], [stop + TICK_HALF, color]);
    last = stop + TICK_HALF;
  }
  stops.push([1, "transparent"]);
  return stops;
}

echarts.use([EGaugeChart, TitleComponent, TooltipComponent, CanvasRenderer]);

export interface GaugeDataPoint {
  value: number;
  name?: string;
}

export interface GaugeChartProps extends Omit<BaseChartProps, "options"> {
  /** Array with a single gauge data point: [{ value, name }] */
  data: GaugeDataPoint[];
  /** Minimum value on the gauge scale */
  min?: number;
  /** Maximum value on the gauge scale */
  max?: number;
  /** Show progress arc filling */
  showProgress?: boolean;
  /** Show the numeric value and name detail */
  showDetail?: boolean;
  /** Start angle in degrees (0 = 3 o'clock) */
  startAngle?: number;
  /** End angle in degrees */
  endAngle?: number;
  /** JSON string of threshold zones: [{ value, color }] */
  thresholdZones?: string;
  /** Fixed decimal places (0-6); unset prints the value's own */
  decimalPlaces?: number;
  /** Prefix before the value (e.g. "$") */
  prefix?: string;
  /** Suffix after the value (e.g. "%") */
  suffix?: string;
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
}

/**
 * Where the arc sits. "100%" is half the shorter side; the end labels sit
 * LABEL_ROOM outside the arc, so on a squarer card the arc shrinks until they
 * fit. The half circle sits low in the card; a sweep past 180 degrees reaches
 * below its centre, so it is centred higher or its bottom clips.
 */
function gaugeGeometry(
  width: number,
  height: number,
  compact: boolean,
  startAngle: number,
  endAngle: number,
): { radius: string | number; center: [string, string] } {
  const fits = compact || width / 2 - LABEL_ROOM >= Math.min(width, height) / 2;
  return {
    radius: fits ? "100%" : Math.max(20, width / 2 - LABEL_ROOM),
    center: ["50%", startAngle - endAngle > 180 ? "55%" : "78%"],
  };
}

/**
 * The figure's size and room. It sits 22% of the radius above the centre, so
 * its room is the arc's inner chord there, at the size it is drawn; below the
 * floor it is cut with an ellipsis (the tooltip has it in full). A flat card's
 * arc has no room inside: there the figure takes the card's width and is drawn
 * over the arc.
 */
function fitDetail(
  text: string,
  width: number,
  height: number,
  radius: string | number,
  arcWidth: number,
  max: number,
) {
  const r = typeof radius === "number" ? radius : Math.min(width, height) / 2;
  const inner = (size: number) =>
    2 *
      Math.sqrt(Math.max(0, (r - arcWidth) ** 2 - (0.22 * r + size / 2) ** 2)) -
    8;
  const fontSize = fitFontSize(text, Math.max(inner(max), r), max, 12);
  const room = inner(fontSize);
  return {
    fontSize,
    width: Math.floor(room < r ? width : room),
    overflow: "truncate" as const,
    ellipsis: "…",
  };
}

/**
 * Gauge chart for displaying a single value on a dial.
 * Accepts `data` as `[{ value, name }]`.
 *
 * Adapts to container size:
 * - Below 200px: hides label detail for a compact view.
 */
function GaugeChart({
  data,
  min = 0,
  max = 100,
  showProgress = true,
  showDetail = true,
  startAngle = 180,
  endAngle = 0,
  thresholdZones: thresholdZonesJson,
  decimalPlaces,
  prefix,
  suffix,
  stylingRules,
  paramValues,
  ariaDescription,
  colorPalette,
  ...rest
}: GaugeChartProps) {
  const { width, height, containerRef } = useContainerSize();
  const measured = width > 0;
  const compact = measured && (width < 200 || height < 200);
  // Reactive theme so the accent shade rebuilds on toggle. (#chart-review)
  const dark = useDarkMode();
  const locale = useFormatLocale();

  const options = useMemo((): EChartsOption | undefined => {
    // Defer rendering until the container has been measured to prevent
    // a flash of tick marks / axis labels with incorrect sizing.
    if (!measured) return undefined;
    if (!data.length) return buildEmptyDataOption(dark);

    const point = data[0];
    const arcWidth = compact ? 10 : 12;
    const { radius, center } = gaugeGeometry(
      width,
      height,
      compact,
      startAngle,
      endAngle,
    );

    const thresholdZones = parseGaugeThresholdZones(
      thresholdZonesJson,
      min,
      max,
    ) as [number, string][];

    const hasCustomZones =
      thresholdZones.length > 1 ||
      (thresholdZones.length === 1 && thresholdZones[0][0] !== 1);

    const resolvedColor = resolveItemColor(
      point.value,
      stylingRules,
      paramValues,
    );

    // Determine the progress color: styling rule > threshold zone > default accent
    const gaugeSpan = max - min;
    const normalizedValue =
      gaugeSpan > 0
        ? Math.max(0, Math.min(1, (point.value - min) / gaugeSpan))
        : undefined;
    const thresholdColor =
      hasCustomZones && normalizedValue !== undefined
        ? thresholdZones.find(([stop]) => normalizedValue <= stop)?.[1]
        : undefined;
    // Else the chosen palette's first colour; the default is citrine (#2226).
    const progressColor =
      resolvedColor ?? thresholdColor ?? resolveSeriesPalette(colorPalette)[0];

    const mode = dark ? "dark" : "light";
    const trackColor = [[1, TRACK_COLOR[mode]]] as never;
    const main: GaugeSeriesOption = {
      type: "gauge",
      min,
      max,
      startAngle,
      endAngle,
      radius,
      center,
      progress: {
        show: showProgress,
        width: arcWidth,
        roundCap: true,
        // With `pointer.showAbove` off too, the arc is painted under the
        // figure, which lies over it on a flat card (#2792).
        overlap: false,
        itemStyle: {
          color: progressColor,
        },
      },
      pointer: {
        show: false,
        showAbove: false,
      },
      axisLine: {
        roundCap: true,
        lineStyle: {
          width: arcWidth,
          color: trackColor,
        },
      },
      axisTick: {
        show: false,
      },
      splitLine: {
        show: false,
      },
      // Min and max at the ends of the arc.
      splitNumber: 1,
      axisLabel: {
        show: !compact,
        distance: -40,
        color: TODAY_LINE_COLOR[mode],
        fontSize: 11,
        formatter: (v: number) =>
          formatNumber(v, { numberFormat: "comma", locale }),
      },
      anchor: {
        show: false,
      },
      detail: {
        show: showDetail,
        valueAnimation: true,
        ...fitDetail(
          faceText(point.value, decimalPlaces, prefix, suffix, locale),
          width,
          height,
          radius,
          arcWidth,
          compact ? 18 : 32,
        ),
        fontWeight: 600,
        fontFamily: CHART_FONT_FAMILY,
        formatter: (v: number) =>
          faceText(v, decimalPlaces, prefix, suffix, locale),
        offsetCenter: [0, "-22%"],
      },
      title: {
        show: showDetail && !compact,
        offsetCenter: [0, "2%"],
        fontSize: compact ? 11 : 14,
        fontWeight: 400,
      },
      animationDuration: 1000,
      animationEasingUpdate: "cubicOut",
      data: [
        {
          value: point.value,
          name: point.name ?? "",
          ...(resolvedColor ? { itemStyle: { color: resolvedColor } } : {}),
        },
      ],
    };
    const ticksSeries: GaugeSeriesOption = {
      type: "gauge",
      min,
      max,
      startAngle,
      endAngle,
      radius,
      center,
      silent: true,
      progress: { show: false },
      pointer: { show: false },
      anchor: { show: false },
      axisLine: {
        lineStyle: { width: arcWidth, color: zoneTicks(thresholdZones) },
      },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false },
      detail: { show: false },
      title: { show: false },
      data: [{ value: point.value }],
    };
    return {
      tooltip: {
        formatter: (params) => {
          const p = params as { name?: string; value?: unknown };
          return escapeHtml(
            `${p.name ?? ""}: ${faceText(Number(p.value), decimalPlaces, prefix, suffix, locale)}`,
          );
        },
      },
      series: [main, ...(hasCustomZones ? [ticksSeries] : [])],
    };
  }, [
    decimalPlaces,
    measured,
    width,
    height,
    data,
    min,
    max,
    startAngle,
    endAngle,
    showProgress,
    showDetail,
    thresholdZonesJson,
    prefix,
    suffix,
    compact,
    stylingRules,
    locale,
    paramValues,
    dark,
    colorPalette,
  ]);

  return (
    <div ref={containerRef} className="h-full w-full">
      <BaseChart
        options={options}
        colorPalette={colorPalette}
        ariaDescription={
          ariaDescription ??
          `Gauge showing ${faceText(data[0]?.value ?? 0, decimalPlaces, prefix, suffix, locale)} of ${min} to ${max}`
        }
        {...rest}
      />
    </div>
  );
}

export { GaugeChart };
