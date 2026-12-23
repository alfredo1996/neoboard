import { useMemo } from "react";
import * as echarts from "echarts/core";
import { RadarChart as ERadarChart } from "echarts/charts";
import {
  TitleComponent,
  TooltipComponent,
  LegendComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";
import { BaseChart, useDarkMode } from "./base-chart";
import type { BaseChartProps } from "./types";
import { useContainerSize } from "@/hooks/useContainerSize";
import {
  buildEmptyDataOption,
  measureTextWidth,
  resolveItemColor,
} from "./chart-utils";
import { wrapLines } from "./fit-text";
import type { StylingRule } from "./styling-rule";

echarts.use([
  ERadarChart,
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  CanvasRenderer,
]);

export interface RadarIndicator {
  name: string;
  max: number;
}

export interface RadarSeries {
  name: string;
  /**
   * `null` = that axis was not measured for this series. ECharts plots it at
   * the radar centre (`radarLayout.js` getValueMissingPoint) — with min-0
   * indicators that is where a zero lands too, so the canvas position is not
   * the point. What changes is that the tooltip reads "-" instead of a
   * fabricated "0", the value label is blank rather than "null", and the
   * styling-rule mean below skips it (#1655).
   */
  values: (number | null)[];
}

export interface RadarChartData {
  indicators: RadarIndicator[];
  series: RadarSeries[];
}

export interface RadarChartProps extends Omit<BaseChartProps, "options"> {
  /** Radar data with indicators and series */
  data: RadarChartData;
  /** Shape of the radar grid */
  shape?: "polygon" | "circle";
  /** Fill the radar polygon area */
  filled?: boolean;
  /** Show legend */
  showLegend?: boolean;
  /** Show values at data points */
  showValues?: boolean;
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
}

// An axis name's size, and its gap past the axis end (ECharts' own 15 spends
// room a narrow card does not have).
const NAME_SIZE = 12;
const NAME_GAP = 8;
const NAME_LINE = 14;

/**
 * Keeps the axis names on the canvas (#2792): the radius gives up to a third
 * of its default for long names, which then wrap to two lines, or one where
 * there is no height for two, and end in an ellipsis past that. The tooltip
 * lists them in full. Unmeasured, nothing changes.
 */
function fitAxisNames(
  names: string[],
  width: number,
  height: number,
  cy: number,
  bottom: number,
  share: number,
) {
  const half = Math.min(width, height) / 2;
  const radius = `${share * 100}%`;
  if (!half) return { radius, axisNameGap: NAME_GAP, axisName: {} };
  // ECharts lays axes counterclockwise from twelve o'clock.
  const axes = names.map((name, i) => {
    const angle = Math.PI / 2 + (2 * Math.PI * i) / names.length;
    const cos = Math.cos(angle);
    return { name, cos: Math.abs(cos) < 1e-6 ? 0 : cos, sin: Math.sin(angle) };
  });
  const reach = axes
    .filter((a) => a.cos)
    .map((a) => {
      const full = measureTextWidth(a.name, NAME_SIZE);
      const wanted = Math.min(full / 2 + NAME_SIZE, width * 0.28);
      return (width / 2 - wanted - 4) / Math.abs(a.cos) - NAME_GAP;
    });
  const px = Math.max(0.65 * share * half, Math.min(share * half, ...reach));
  const rooms = new Map(
    axes.map((a) => {
      const past = (px + NAME_GAP) * Math.abs(a.cos);
      // A name over or under the plot also has to fit what is left of the height.
      const free = a.sin > 0 ? cy : height - cy - bottom;
      const lines = !a.cos && free - px - NAME_GAP < 2 * NAME_LINE ? 1 : 2;
      return [a.name, { room: (a.cos ? width / 2 - past : width) - 4, lines }];
    }),
  );
  return {
    radius: px < share * half ? px : radius,
    axisNameGap: NAME_GAP,
    axisName: {
      formatter: (name = "") => {
        const fit = rooms.get(name);
        return fit ? wrapLines(name, fit.room, NAME_SIZE, fit.lines) : name;
      },
    },
  };
}

/**
 * Radar chart for comparing multiple metrics across categories.
 * Accepts `data` as `{ indicators: [{ name, max }], series: [{ name, values: [] }] }`.
 *
 * Adapts to container size:
 * - Below 300px: hides legend
 */
function RadarChart({
  data,
  shape = "polygon",
  filled = true,
  showLegend = true,
  showValues = false,
  stylingRules,
  paramValues,
  ariaDescription,
  ...rest
}: RadarChartProps) {
  const { width, height, containerRef } = useContainerSize();
  const compact = width > 0 && (width < 300 || height < 200);
  const hideLegend = width > 0 && height < 200;

  // The empty-state colour comes from the theme, so this memo has to
  // rebuild on a toggle — a DOM read inside it froze at mount (#1286).
  const dark = useDarkMode();

  const options = useMemo((): EChartsOption => {
    if (!data.indicators.length || !data.series.length)
      return buildEmptyDataOption(dark);

    const effectiveShowLegend =
      hideLegend || compact ? false : showLegend && data.series.length > 1;

    const centreY = effectiveShowLegend ? 0.45 : 0.5;
    const names = fitAxisNames(
      data.indicators.map((d) => d.name),
      width,
      height,
      height * centreY,
      effectiveShowLegend ? 24 : 0,
      compact ? 0.7 : 0.65,
    );

    return {
      tooltip: {
        trigger: "item",
      },
      legend: effectiveShowLegend
        ? { bottom: 0, data: data.series.map((s) => s.name) }
        : undefined,
      radar: {
        shape,
        indicator: data.indicators,
        ...names,
        center: ["50%", `${centreY * 100}%`],
        // Text color intentionally omitted — picked up from theme.textStyle.color.
        splitArea: {
          show: true,
          areaStyle: {
            color: ["rgba(128,128,128,0.04)", "rgba(128,128,128,0.08)"],
          },
        },
      },
      series: [
        {
          type: "radar",
          data: data.series.map((s) => {
            // Mean of the axes that actually HAVE a value. `sum + null` is
            // `sum + 0` in JS, so an unmeasured axis dragged the mean toward
            // zero and fired a `< threshold` rule on data nobody measured
            // (#1655). An all-null series has no mean at all — pass null
            // through so only is_null / is_not_null can match it.
            const measured = s.values.filter(
              (v): v is number => typeof v === "number",
            );
            const seriesColor = resolveItemColor(
              measured.length
                ? measured.reduce((sum, v) => sum + v, 0) / measured.length
                : null,
              stylingRules,
              paramValues,
            );
            return {
              name: s.name,
              value: s.values,
              label: showValues
                ? {
                    show: true,
                    // Per-axis scalar, not the whole array. Guarded because
                    // steps 9-15 are what first put a null in here, and
                    // String(null) would paint the literal text "null" on an
                    // axis nobody measured (#1655).
                    // A point within 10% of the centre of its axis is dropped:
                    // one dominant axis crowds the rest into an unreadable
                    // pile at the origin (#1406). The tooltip keeps the number.
                    formatter: (params: unknown) => {
                      const { value: v, dimensionIndex } = params as {
                        value: unknown;
                        dimensionIndex: number;
                      };
                      if (typeof v !== "number")
                        return typeof v === "string" ? v : "";
                      const max = data.indicators[dimensionIndex]?.max;
                      return max && v / max < 0.1 ? "" : String(v);
                    },
                  }
                : { show: false },
              areaStyle: filled
                ? {
                    opacity: 0.15,
                    ...(seriesColor ? { color: seriesColor } : {}),
                  }
                : undefined,
              lineStyle: seriesColor ? { color: seriesColor } : undefined,
              itemStyle: seriesColor ? { color: seriesColor } : undefined,
            };
          }),
          emphasis: {
            lineStyle: { width: 4 },
          },
        },
      ],
    };
  }, [
    data,
    width,
    height,
    shape,
    filled,
    showLegend,
    showValues,
    compact,
    hideLegend,
    stylingRules,
    paramValues,
    dark,
  ]);

  return (
    <div ref={containerRef} className="h-full w-full">
      <BaseChart
        options={options}
        ariaDescription={
          ariaDescription ??
          `Radar chart comparing ${data.series.length} series across ${data.indicators.length} axes`
        }
        {...rest}
      />
    </div>
  );
}

export { RadarChart };
