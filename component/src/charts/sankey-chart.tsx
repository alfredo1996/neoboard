import { useMemo } from "react";
import { useFormatLocale } from "../lib/format-locale";
import * as echarts from "echarts/core";
import { SankeyChart as ESankeyChart } from "echarts/charts";
import { TitleComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";
import {
  BaseChart,
  resolveSeriesPalette,
  useChartFontReady,
  useDarkMode,
} from "./base-chart";
import type { BaseChartProps } from "./types";
import { useContainerSize } from "@/hooks/useContainerSize";
import {
  buildEmptyDataOption,
  formatNumber,
  measureTextWidth,
  resolveItemColor,
} from "./chart-utils";
import { INK, SURFACE_COLOR } from "./theme";
import type { StylingRule } from "./styling-rule";

/**
 * `name` cut to fit `limit` px beside its value, an ellipsis where it was cut.
 * The name is cut, not the line, so the value at the end always shows (the
 * tooltip has the full name).
 */
function fitName(name: string, value: string, limit: number): string {
  let out = name;
  while (
    out.length > 1 &&
    measureTextWidth(`${out === name ? out : out + "…"} ${value}`, 12) > limit
  ) {
    out = out.slice(0, -1);
  }
  return out === name ? name : out + "…";
}

/**
 * Each target's column as ECharts lays it out: the longest path from a source.
 * A source is in column 0 and has no entry.
 */
function columnDepths(
  links: { source: string; target: string }[],
): Map<string, number> {
  const out = new Map<string, string[]>();
  const waiting = new Map<string, number>();
  for (const l of links) {
    const targets = out.get(l.source) ?? [];
    targets.push(l.target);
    out.set(l.source, targets);
    waiting.set(l.target, (waiting.get(l.target) ?? 0) + 1);
  }
  const depth = new Map<string, number>();
  const ready = [...out.keys()].filter((n) => !waiting.has(n));
  for (const n of ready) {
    for (const t of out.get(n) ?? []) {
      depth.set(t, Math.max(depth.get(t) ?? 0, (depth.get(n) ?? 0) + 1));
      waiting.set(t, (waiting.get(t) ?? 0) - 1);
      if (waiting.get(t) === 0) ready.push(t);
    }
  }
  return depth;
}

/** Each node's total flow in and out. */
function flowTotals(links: SankeyLink[]) {
  const inTotal = new Map<string, number>();
  const outTotal = new Map<string, number>();
  for (const l of links) {
    outTotal.set(l.source, (outTotal.get(l.source) ?? 0) + l.value);
    inTotal.set(l.target, (inTotal.get(l.target) ?? 0) + l.value);
  }
  return { inTotal, outTotal };
}

/**
 * Each node's width in a vertical Sankey, as ECharts lays it out: its flow
 * times the scale the fullest row allows. Sinks are in the last row.
 */
function verticalNodeWidths(
  nodes: SankeyNode[],
  links: SankeyLink[],
  plotWidth: number,
  nodeGap: number,
): Map<string, number> {
  const names = new Set(nodes.map((n) => n.name));
  // ECharts draws no link to a node that was not declared.
  const drawn = links.filter((l) => names.has(l.source) && names.has(l.target));
  const { inTotal, outTotal } = flowTotals(drawn);
  const depths = columnDepths(drawn);
  const last = Math.max(0, ...depths.values());
  const flow = (name: string) =>
    Math.max(inTotal.get(name) ?? 0, outTotal.get(name) ?? 0);
  const rows = new Map<number, { count: number; sum: number }>();
  for (const { name } of nodes) {
    const depth = outTotal.has(name) ? (depths.get(name) ?? 0) : last;
    const row = rows.get(depth) ?? { count: 0, sum: 0 };
    rows.set(depth, { count: row.count + 1, sum: row.sum + flow(name) });
  }
  const scale = Math.min(
    ...[...rows.values()].map(
      (r) => (plotWidth - (r.count - 1) * nodeGap) / r.sum,
    ),
  );
  // No flow at all scales to Infinity, and 0 times that is NaN.
  return new Map(
    nodes.map(({ name }) => [name, flow(name) * scale || 0] as const),
  );
}

echarts.use([ESankeyChart, TitleComponent, TooltipComponent, CanvasRenderer]);

/** The widest "name value" label among the nodes `pick` gives a value for. */
function widestLabel(
  nodes: { name: string }[],
  pick: (name: string) => number | undefined,
  locale: string | undefined,
): number {
  let max = 0;
  for (const n of nodes) {
    const v = pick(n.name);
    if (v === undefined) continue;
    const w = measureTextWidth(
      `${n.name} ${formatNumber(v, { context: "label", locale })}`,
      12,
    );
    if (w > max) max = w;
  }
  return max;
}

/**
 * Left and right margins for the first and last columns' labels: the widest
 * source label and the widest sink label, capped, plus 16px of air.
 */
function edgeMargins(
  nodes: { name: string }[],
  inTotal: Map<string, number>,
  outTotal: Map<string, number>,
  cap: number,
  locale: string | undefined,
): { left: number; right: number } {
  const sources = (n: string) => (inTotal.has(n) ? undefined : outTotal.get(n));
  const sinks = (n: string) => (outTotal.has(n) ? undefined : inTotal.get(n));
  return {
    left: Math.ceil(Math.min(cap, widestLabel(nodes, sources, locale)) + 16),
    right: Math.ceil(Math.min(cap, widestLabel(nodes, sinks, locale)) + 16),
  };
}

/**
 * A node's "name value" label cut to `limit` px, or empty when even the
 * shortest cut does not fit, measured as drawn (#2708).
 */
function nodeLabel(
  p: { name: string; value?: unknown },
  locale: string | undefined,
  limit: number,
): string {
  const value = formatNumber(p.value as number, { context: "label", locale });
  // Any cut starts with the first character: no room for it, no loop.
  if (measureTextWidth(`${p.name.slice(0, 1)} ${value}`, 12) > limit) return "";
  const name = fitName(p.name, value, limit);
  if (measureTextWidth(`${name} ${value}`, 12) > limit) return "";
  return `${name} {v|${value}}`;
}

/** Links coloured by the styling rules, or as given when there are none. */
function styledLinks<L extends { value: number }>(
  links: L[],
  rules: Parameters<typeof resolveItemColor>[1] | undefined,
  params: Parameters<typeof resolveItemColor>[2],
): L[] {
  if (!rules?.length) return links;
  return links.map((link) => {
    const color = resolveItemColor(link.value, rules, params);
    return { ...link, lineStyle: color ? { color } : {} };
  });
}

/** Room a middle-column label has before the next column (#2708). */
function middleColumnGap(
  links: { source: string; target: string }[],
  plotWidth: number,
  nodeWidth: number,
): number {
  // Columns are the longest path from a source, plus one.
  const columns = Math.max(0, ...columnDepths(links).values()) + 1;
  if (columns <= 2) return Number.POSITIVE_INFINITY;
  return (plotWidth - nodeWidth) / (columns - 1) - nodeWidth - 8;
}

/**
 * The series' margins, and the width each node's label has.
 *
 * Horizontal: the first column's labels sit left of the plot and the last
 * column's right of it; ECharts clips what leaves the canvas, so the margins
 * are measured from the labels rather than guessed. A sink is in the last
 * column (the default alignment pushes them there). Past the cap a label is cut
 * to it, so a long edge name cannot leave the canvas or squeeze the plot. A
 * middle label sits on the flows to its right: it is cut to the gap between
 * columns, or dropped when not even one character fits (#2708).
 *
 * Vertical: a label is centred over its node and gets the node's width plus the
 * gap, less 4px of air, so two neighbours cannot meet (#2786). The side margins
 * hold the half gap an end label sticks out, the top one the first row's labels.
 */
function labelRoom({
  nodes,
  links,
  horizontal,
  compact,
  showLabels,
  width,
  nodeWidth,
  nodeGap,
  locale,
}: Readonly<{
  nodes: SankeyNode[];
  links: SankeyLink[];
  horizontal: boolean;
  compact: boolean;
  showLabels: boolean;
  width: number;
  nodeWidth: number;
  nodeGap: number;
  locale: string | undefined;
}>): {
  margins: { left?: number; right?: number; top?: number };
  limitFor: (name: string) => number;
} {
  const unlimited = { margins: {}, limitFor: () => Number.POSITIVE_INFINITY };
  if (compact) return unlimited;

  if (!horizontal) {
    const side = Math.ceil(nodeGap / 2) + 4;
    const margins = { left: side, right: side, top: 24 };
    if (width <= 0) return { ...unlimited, margins };
    const widths = verticalNodeWidths(nodes, links, width - 2 * side, nodeGap);
    return {
      margins,
      limitFor: (name) => (widths.get(name) ?? 0) + nodeGap - 4,
    };
  }

  const { inTotal, outTotal } = flowTotals(links);
  const cap = width > 0 ? width * 0.3 : Number.POSITIVE_INFINITY;
  const margins = edgeMargins(nodes, inTotal, outTotal, cap, locale);
  const labelLimit = width > 0 ? cap - 16 : Number.POSITIVE_INFINITY;
  const columnGap =
    showLabels && width > 0
      ? middleColumnGap(links, width - margins.left - margins.right, nodeWidth)
      : Number.POSITIVE_INFINITY;
  const isMiddle = (name: string) => inTotal.has(name) && outTotal.has(name);
  return {
    margins,
    limitFor: (name) =>
      isMiddle(name) ? Math.min(labelLimit, columnGap) : labelLimit,
  };
}

export interface SankeyNode {
  name: string;
}

export interface SankeyLink {
  source: string;
  target: string;
  value: number;
}

export interface SankeyChartData {
  nodes: SankeyNode[];
  links: SankeyLink[];
}

export interface SankeyChartProps extends Omit<BaseChartProps, "options"> {
  /** Sankey data with nodes and links */
  data: SankeyChartData;
  /** Orientation of the flow */
  orient?: "horizontal" | "vertical";
  /** Show node labels */
  showLabels?: boolean;
  /** Node block width in pixels */
  nodeWidth?: number;
  /** Gap between nodes in pixels */
  nodeGap?: number;
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
}

/**
 * Sankey chart for visualizing flow between nodes.
 * Accepts `data` as `{ nodes: [{ name }], links: [{ source, target, value }] }`.
 */
function SankeyChart({
  data,
  orient = "horizontal",
  showLabels = true,
  nodeWidth = 20,
  nodeGap = 8,
  stylingRules,
  paramValues,
  colorPalette,
  ariaDescription,
  ...rest
}: SankeyChartProps) {
  const { width, height, containerRef } = useContainerSize();
  const compact = width > 0 && (width < 300 || height < 200);

  // The empty-state colour comes from the theme, so this memo has to
  // rebuild on a toggle — a DOM read inside it froze at mount (#1286).
  const dark = useDarkMode();
  const locale = useFormatLocale();
  // Margins are measured on a canvas in the face as it is then: a dependency
  // of the memo, so they are measured again once the face has loaded.
  const fontReady = useChartFontReady();

  // ECharts keys sankey nodes by name and throws from its layout on a
  // duplicate. A GROUP BY that is not actually unique produces one; the
  // app's transform dedupes, but direct callers and external chart plugins
  // hand nodes over as they are (#1667).
  const nodes = useMemo(() => {
    const seen = new Set<string>();
    return data.nodes.filter((n) =>
      seen.has(n.name) ? false : (seen.add(n.name), true),
    );
  }, [data.nodes]);

  const options = useMemo((): EChartsOption => {
    if (!nodes.length || !data.links.length) return buildEmptyDataOption(dark);

    const theme = dark ? "dark" : "light";
    const horizontal = orient === "horizontal";
    const palette = resolveSeriesPalette(colorPalette);

    const { margins, limitFor } = labelRoom({
      nodes,
      links: data.links,
      horizontal,
      compact,
      showLabels,
      width,
      nodeWidth,
      nodeGap,
      locale,
    });

    return {
      tooltip: {
        trigger: "item",
        triggerOn: "mousemove",
      },
      series: [
        {
          type: "sankey",
          orient,
          ...margins,
          // ECharts drags nodes by default, under a "move" cursor, and a
          // dropped node stays across the flows (#2786).
          draggable: false,
          // A per-node colour: the series-level palette never reaches a sankey
          // node that has one, so the palette is applied here.
          data: nodes.map((n, i) => ({
            ...n,
            itemStyle: { color: palette[i % palette.length] },
          })),
          links: styledLinks(data.links, stylingRules, paramValues),
          nodeWidth: compact ? Math.max(nodeWidth - 4, 10) : nodeWidth,
          nodeGap: compact ? Math.max(nodeGap - 2, 4) : nodeGap,
          itemStyle: { borderWidth: 0 },
          label: {
            show: showLabels && !compact,
            position: horizontal ? "right" : "top",
            fontSize: 12,
            // Halo in the card's colour where a label crosses a flow.
            textBorderColor: SURFACE_COLOR[theme],
            textBorderWidth: 3,
            formatter: (p: { name: string; value?: unknown }) =>
              nodeLabel(p, locale, limitFor(p.name)),
            rich: { v: { color: INK[theme].ink3, fontSize: 12 } },
          },
          // The first column reads to the left of its nodes, the rest to
          // the right (#2231).
          levels: horizontal
            ? [{ depth: 0, label: { position: "left" as const } }]
            : [],
          // A flow takes its source node's colour, so a path can be followed.
          lineStyle: {
            color: "source",
            opacity: 0.5,
            curveness: 0.5,
          },
          emphasis: {
            // The hovered flow's whole path stays; everything else fades.
            focus: "trajectory",
            lineStyle: { opacity: 0.6 },
          },
        },
      ],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fontReady: listed although not read here, so text is measured again once the face loads
  }, [
    nodes,
    data,
    orient,
    showLabels,
    nodeWidth,
    nodeGap,
    compact,
    width,
    stylingRules,
    paramValues,
    colorPalette,
    dark,
    locale,
    fontReady,
  ]);

  return (
    <div ref={containerRef} className="h-full w-full">
      <BaseChart
        options={options}
        ariaDescription={
          ariaDescription ??
          `Sankey diagram with ${nodes.length} nodes and ${data.links.length} links`
        }
        {...rest}
      />
    </div>
  );
}

export { SankeyChart };
