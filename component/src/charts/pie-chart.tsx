import { useMemo } from "react";
import { useFormatLocale } from "../lib/format-locale";
import type { EChartsOption } from "echarts";
import { BaseChart, useDarkMode } from "./base-chart";
import type { BaseChartProps, PieChartDataPoint } from "./types";
import { useContainerSize } from "@/hooks/useContainerSize";
import {
  buildEmptyDataOption,
  getCompactState,
  resolveItemColor,
  groupTopN,
  formatNumber,
  formatOneDecimal,
  normalizeDecimalPlaces,
  escapeHtml,
  measureTextWidth,
  highlight,
} from "./chart-utils";
import type { StylingRule } from "./styling-rule";
import { fitFontSize, wrapLines } from "./fit-text";
import { CHART_FONT_FAMILY, INK, LABEL_MUTED } from "./theme";

/** Up to this many slices every label fits, so the legend stays off. */
const MAX_LABELLED_SLICES = 6;

/** The subset of ECharts' pie label/tooltip params this chart formats (#1248). */
interface PieLabelParams {
  name?: string;
  value?: unknown;
  percent?: unknown;
}

export interface PieChartProps extends Omit<BaseChartProps, "options"> {
  /** Array of `{ name, value }` slices */
  data: PieChartDataPoint[];
  /** Render as a donut chart */
  donut?: boolean;
  /** Show slice labels */
  showLabel?: boolean;
  /** Show legend */
  showLegend?: boolean;
  /** Use nightingale/rose mode (radii vary by value) */
  roseMode?: boolean;
  /** Label position */
  labelPosition?: "outside" | "inside" | "center";
  /** Show percentage in labels */
  showPercentage?: boolean;
  /** Fixed decimal places on slice values and in the tooltip; -1 or unset = automatic */
  decimalPlaces?: number;
  /** Sort slices by value descending */
  sortSlices?: boolean;
  /** Group slices beyond top N into "Other". 0 = show all. */
  topN?: number;
  /** Text shown in the center of a donut chart (e.g. total value). Empty = auto-total. */
  donutCenterText?: string;
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
  /** Slice names kept in colour while the rest drop to grey (#2226). */
  highlighted?: unknown[];
}

/**
 * Room an inside label has: the arc at the slice's mid radius, and, where the
 * slice sits at 3 or 9 o'clock and the text runs across the ring, the ring's
 * thickness there. Radii mirror the series' (donut 48-66%, pie 70% of half the
 * smaller side); in rose mode a slice's outer radius scales with its value.
 */
function insideRoom(o: {
  half: number;
  donut: boolean;
  rose: boolean;
  share: number;
  before: number;
  valueRatio: number;
}): number {
  const inner = o.donut ? 0.48 * o.half : 0;
  const full = (o.donut ? 0.66 : 0.7) * o.half;
  const outer = o.rose ? inner + (full - inner) * o.valueRatio : full;
  const arc = 2 * Math.PI * ((inner + outer) / 2) * o.share;
  const sin = Math.abs(Math.sin(2 * Math.PI * (o.before + o.share / 2)));
  return sin > 1e-6 ? Math.min(arc, (outer - inner) / sin) : arc;
}

/**
 * The donut's hole text: the total, with the author's text under it in at most
 * two lines, both kept to 80% of the hole's diameter (48% of the smaller side,
 * 0 while unmeasured: nothing is cut).
 */
function donutCentre(total: string, caption: string, side: number) {
  const room = side ? 0.8 * 0.48 * side : Infinity;
  return {
    size: fitFontSize(total, room, 22, 12),
    text: caption
      ? `{a|${total}}\n{b|${wrapLines(caption, room, 12, 2)}}`
      : total,
  };
}

/**
 * Pie/donut chart for part-to-whole comparisons.
 * Accepts `data` as `Array<{ name, value }>`.
 *
 * Adapts to container size:
 * - Below 300px wide or 200px tall: hides labels (visible on hover)
 * - Below 200px tall: hides legend
 */
function PieChart({
  data,
  donut = false,
  showLabel = true,
  showLegend = true,
  roseMode = false,
  labelPosition = "outside",
  showPercentage = true,
  decimalPlaces,
  sortSlices = false,
  topN = 0,
  donutCenterText,
  stylingRules,
  paramValues,
  highlighted,
  ariaDescription,
  ...rest
}: PieChartProps) {
  const { width, height, containerRef } = useContainerSize();
  const compact = width > 0 && (width < 300 || height < 200);
  const { hideLegend } = getCompactState(width, height);
  // Reactive theme value — memo must rebuild on toggle so the donut center
  // text / emphasis shadow don't freeze at their mount-time (often invisible)
  // dark color. (#chart-review)
  const dark = useDarkMode();
  const locale = useFormatLocale();
  const hlKey = JSON.stringify(highlighted ?? []);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- highlighted: the app builds a new array every render; hlKey is its content
  const selected = useMemo(() => highlighted, [hlKey]);

  // EChartsOption from modular imports may not include 'graphic' —
  // we use GraphicComponent which extends the option type at runtime.
  const options = useMemo((): EChartsOption & { graphic?: unknown } => {
    if (!data.length) return buildEmptyDataOption(dark);

    const effectiveShowLabel = compact ? false : showLabel;
    const sorted = sortSlices
      ? [...data].sort((a, b) => b.value - a.value)
      : data;
    const sortedData = groupTopN(sorted, topN);
    // Labels name every slice up to 6, so the legend is redundant there; past
    // that labelLayout.hideOverlap drops some and the legend takes over. An
    // author who turned the legend off keeps it off (#2227).

    const coloredData = highlight(
      sortedData.map((d) => {
        const color = resolveItemColor(d.value, stylingRules, paramValues);
        return color ? { ...d, itemStyle: { color } } : d;
      }),
      selected,
      dark,
    );

    // Numeric output goes through the shared formatter so the same value reads
    // identically in a chart label and a KPI card (#1248). ECharts' own {c}/{d}
    // templates give an unseparated value and 2dp percentages ("38.09%"), which
    // is more precision than the data justifies.
    //
    // `decimalPlaces` stays undefined unless the widget asks for a fixed count
    // (#1581), so integers stay clean ("2,751") instead of gaining the
    // helper's 2dp default ("2,751.00").
    const dp = normalizeDecimalPlaces(decimalPlaces);
    // Slice labels read to three figures, the tooltip and the donut total in
    // full (#2226); a chosen decimalPlaces wins in both.
    const fmtValue = (v: unknown, context: "label" | "tooltip" = "tooltip") =>
      typeof v === "number"
        ? formatNumber(v, { context, decimalPlaces: dp, locale })
        : "";
    const fmtPercent = (p: unknown) =>
      `${formatOneDecimal(typeof p === "number" ? p : 0, locale)}%`;

    const labelFormatter = (p: PieLabelParams) =>
      showPercentage
        ? `${p.name} ${fmtPercent(p.percent)}`
        : `${p.name} ${fmtValue(p.value, "label")}`;

    // An inside label wider than the room in its slice is truncated to it with
    // an ellipsis, and hidden only where not even a character fits (the
    // tooltip has the name): the arc, and across the ring where the label is
    // horizontal (#2708). Estimated from the container; unmeasured, nothing is
    // cut.
    const dataTotal = sortedData.reduce((s, d) => s + d.value, 0);
    const dataMax = Math.max(...sortedData.map((d) => d.value));
    const half = Math.min(width, height) / 2;
    let before = 0;
    const roomFor = (d: PieChartDataPoint) => {
      const start = before;
      before += d.value;
      if (labelPosition !== "inside" || !half || !dataTotal) return Infinity;
      return insideRoom({
        half,
        donut,
        rose: roseMode,
        share: d.value / dataTotal,
        before: start / dataTotal,
        valueRatio: d.value / dataMax,
      });
    };
    const oneChar = measureTextWidth("M…", 12);

    // The legend stands in for labels that do not name every slice: too many
    // slices, or fitting dropped some (#2708).
    const rooms = coloredData.map(roomFor);
    const fits = coloredData.map(
      (d, i) =>
        measureTextWidth(
          labelFormatter({ ...d, percent: (d.value / dataTotal) * 100 }),
          12,
        ) <= rooms[i],
    );
    const labelsNameSlices =
      effectiveShowLabel &&
      labelPosition !== "center" &&
      sortedData.length <= MAX_LABELLED_SLICES &&
      fits.every(Boolean);
    const effectiveShowLegend = hideLegend
      ? false
      : showLegend && !labelsNameSlices;

    // The centre is the total, with the author's donutCenterText under it as
    // its label; the words are user copy and are never reworded (#1248, #2227).
    const centre = donutCentre(
      fmtValue(dataTotal),
      donutCenterText ?? "",
      Math.min(width, height),
    );
    // A centred slice label would print on top of that total (#2792).
    const underTotal = donut && !compact && labelPosition === "center";
    const sliceLabels = effectiveShowLabel && !underTotal;

    // The ring sits higher when a legend takes the bottom; the text is centred
    // on it (#2792). Unmeasured, there is no ring centre to aim at.
    const centerY = effectiveShowLegend ? 0.45 : 0.5;
    const textAt = height
      ? { x: width / 2, y: centerY * height }
      : { left: "center", top: "middle" };

    return {
      tooltip: {
        trigger: "item",
        // Built by hand rather than via the "{b}: {c} ({d}%)" template so the
        // value and percentage match the labels (#1248). ECharts renders the
        // return value as HTML, and the name comes from query results, so it
        // must be escaped — the template form did not escape it either.
        // Typed as `unknown` and narrowed, matching buildTooltipFormatter:
        // ECharts' callback signature also admits an array (axis trigger),
        // which a narrower parameter type would reject at compile time.
        formatter: (params: unknown) => {
          const p = (
            Array.isArray(params) ? params[0] : params
          ) as PieLabelParams;
          return `${escapeHtml(String(p?.name ?? ""))}: ${fmtValue(p?.value)} (${fmtPercent(p?.percent)})`;
        },
      },
      legend: effectiveShowLegend
        ? {
            bottom: 0,
            type: "scroll",
            orient: "horizontal",
            width: "90%",
            pageIconSize: 12,
            pageTextStyle: { fontSize: 11 },
            pageButtonItemGap: 6,
            itemGap: 12,
            textStyle: { fontSize: 12 },
          }
        : undefined,
      series: [
        {
          type: "pie",
          roseType: roseMode ? ("radius" as const) : undefined,
          radius: donut ? ["48%", "66%"] : "70%",
          center: ["50%", `${centerY * 100}%`],
          data: coloredData.map((d, i) => {
            if (fits[i]) return d;
            if (rooms[i] < oneChar) return { ...d, label: { show: false } };
            return {
              ...d,
              label: { width: rooms[i], overflow: "truncate", ellipsis: "…" },
            };
          }),
          label: {
            show: sliceLabels,
            position: labelPosition,
            formatter: labelFormatter,
            fontSize: 12,
            overflow: "truncate",
            ellipsis: "…",
            // Hide labels for slices smaller than 3%
            minMargin: 5,
          },
          labelLine: {
            show: effectiveShowLabel && labelPosition === "outside",
            length: 8,
            length2: 10,
          },
          labelLayout: effectiveShowLabel ? { hideOverlap: true } : undefined,
          emphasis: {
            label: {
              show: !underTotal,
              fontSize: compact ? 12 : 14,
              fontWeight: "bold",
            },
            itemStyle: {
              shadowBlur: 10,
              shadowOffsetX: 0,
              shadowColor: dark
                ? "rgba(255, 255, 255, 0.15)"
                : "rgba(0, 0, 0, 0.5)",
            },
          },
        },
      ],
      // Donut center text: show total or custom text in the center hole
      ...(donut && !compact
        ? {
            graphic: [
              {
                type: "text",
                ...textAt,
                style: {
                  text: centre.text,
                  align: "center",
                  verticalAlign: "middle",
                  fontFamily: CHART_FONT_FAMILY,
                  fontSize: Math.min(20, centre.size),
                  fontWeight: 600,
                  fill: INK[dark ? "dark" : "light"].ink,
                  rich: {
                    a: {
                      align: "center",
                      fontFamily: CHART_FONT_FAMILY,
                      fontSize: centre.size,
                      fontWeight: 600,
                      lineHeight: 26,
                    },
                    b: {
                      fontSize: 12,
                      fontWeight: "normal",
                      align: "center",
                      fontFamily: CHART_FONT_FAMILY,
                      fill: dark ? LABEL_MUTED.dark : LABEL_MUTED.light,
                    },
                  },
                },
              },
            ],
          }
        : {}),
    };
  }, [
    data,
    width,
    height,
    donut,
    showLabel,
    showLegend,
    roseMode,
    labelPosition,
    showPercentage,
    decimalPlaces,
    sortSlices,
    topN,
    donutCenterText,
    stylingRules,
    paramValues,
    selected,
    compact,
    hideLegend,
    dark,
    locale,
  ]);

  return (
    <div ref={containerRef} className="h-full w-full">
      <BaseChart
        options={options}
        ariaDescription={
          ariaDescription ?? `Pie chart with ${data.length} segments`
        }
        {...rest}
      />
    </div>
  );
}

export { PieChart };
