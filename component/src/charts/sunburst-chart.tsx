import { useCallback, useMemo, useState } from "react";
import { useFormatLocale } from "../lib/format-locale";
import * as echarts from "echarts/core";
import { SunburstChart as ESunburstChart } from "echarts/charts";
import {
  GraphicComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";
import { BaseChart, useDarkMode, resolveSeriesPalette } from "./base-chart";
import type { BaseChartProps, EChartsClickEvent } from "./types";
import { useContainerSize } from "@/hooks/useContainerSize";
import {
  buildEmptyDataOption,
  formatNumber,
  measureTextWidth,
  resolveItemColor,
} from "./chart-utils";
import { INK, SURFACE_COLOR } from "./theme";
import {
  drillAfterClick,
  paintTree,
  resolveDrill,
  sumValue,
  viewOf,
  type PaintedNode,
} from "./sunburst-view";
import type { StylingRule } from "./styling-rule";

echarts.use([
  ESunburstChart,
  GraphicComponent,
  TitleComponent,
  TooltipComponent,
  CanvasRenderer,
]);

export interface SunburstDataItem {
  name: string;
  value?: number;
  children?: SunburstDataItem[];
}

export interface SunburstChartProps extends Omit<BaseChartProps, "options"> {
  /** Hierarchical data for the sunburst chart */
  data: SunburstDataItem[];
  /** Show segment labels */
  showLabels?: boolean;
  /** Maximum depth at which labels are shown (1 = only first ring, 2 = first two, etc.). 0 or undefined = auto (show first 2 levels). */
  maxLabelDepth?: number;
  /** Sort order for segments */
  sort?: "desc" | "asc" | "none";
  /** Highlight segments on hover */
  highlightOnHover?: boolean;
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
  /** Label under the centre total ("revenue", "orders"). Blank shows the total alone. */
  sunburstCenterText?: string;
}

const EDGE_SHARES: Record<number, number[]> = {
  1: [1],
  2: [0.444, 0.556],
};

/** Where each ring ends, as a share of the radius left after the hole. */
function ringEdges(rings: number, hole: number): string[] {
  const span = 92 - hole;
  // The first two rings are the wide ones; any more share what is left.
  const share = EDGE_SHARES[rings] ?? [
    0.389,
    0.389,
    ...new Array<number>(rings - 2).fill(0.222 / (rings - 2)),
  ];
  let edge = hole;
  return [
    `${hole}%`,
    ...share.map((w) => {
      edge += w * span;
      return `${Math.round(edge * 10) / 10}%`;
    }),
  ];
}

/** Degrees of arc one 12px label line needs at the first ring's mid radius. */
function firstRingMinAngle(edges: string[], outerPx: number): number {
  const mid =
    ((Number.parseFloat(edges[0]) + Number.parseFloat(edges[1])) / 200) *
    outerPx;
  if (!mid) return 12;
  return Math.max(12, Math.ceil((12 * 1.4 * 360) / (2 * Math.PI * mid)));
}

/** One ECharts level per ring: its radii, and a label only where one fits. */
function ringLevels(
  edges: string[],
  labelDepth: number,
  labelsOn: boolean,
  outerPx: number,
): Record<string, unknown>[] {
  const levels: Record<string, unknown>[] = [{}];
  for (let i = 1; i < edges.length; i++) {
    const shown = labelsOn && i <= labelDepth;
    let label: Record<string, unknown> = { show: false };
    if (shown) {
      label = {
        rotate: 0,
        fontSize: i === 1 ? 12 : 10.5,
        fontWeight: i === 1 ? 600 : 400,
        // Hidden where the arc is too narrow to hold the name. The first
        // ring is nearer the hole, so it needs the angle for one line of its
        // larger text at its own mid radius (#2708).
        minAngle: i === 1 ? firstRingMinAngle(edges, outerPx) : 12,
        // A name wider than the ring it crosses is cut with an ellipsis
        // rather than spilling over its neighbours (#2708).
        ...(outerPx > 0 && {
          width: Math.floor(
            ((Number.parseFloat(edges[i]) - Number.parseFloat(edges[i - 1])) /
              100) *
              outerPx,
          ),
          overflow: "truncate",
          ellipsis: "…",
        }),
      };
    }
    levels.push({ r0: edges[i - 1], r: edges[i], label });
  }
  return levels;
}

/**
 * The width a horizontal label centred at the ring's mid radius can take
 * before it leaves the annulus: the nearer of the outer circle and (when the
 * line crosses the hole's height) the hole, measured along the horizontal.
 */
function horizontalRoom(inner: number, outer: number, turn: number): number {
  const mid = (inner + outer) / 2;
  const x = Math.abs(mid * Math.sin(2 * Math.PI * turn));
  const y = mid * Math.cos(2 * Math.PI * turn);
  let half = Math.sqrt(outer * outer - y * y) - x;
  if (Math.abs(y) < inner) {
    half = Math.min(half, x - Math.sqrt(inner * inner - y * y));
  }
  return 2 * Math.max(0, half);
}

/**
 * Gives each labelled node the room its own sector leaves for a horizontal
 * label: the arc length at the ring's mid radius, and the horizontal run
 * inside the ring at its centre. Under one character the label is hidden.
 * Siblings are laid out the way ECharts will draw them: sorted (equal values
 * by its tie-break), clockwise from 12 o'clock, every angle a share of the
 * top-level total (#2708).
 */
function fitNodeLabels(
  nodes: PaintedNode[],
  o: {
    edges: string[];
    outerPx: number;
    labelDepth: number;
    sort: "desc" | "asc" | undefined;
  },
  depth = 1,
  start = 0,
  unit = 0,
): PaintedNode[] {
  if (depth > o.labelDepth || depth >= o.edges.length) return nodes;
  const value = (n: PaintedNode) => sumValue([n]);
  const total = nodes.reduce((s, n) => s + value(n), 0);
  if (!total) return nodes;
  // ECharts breaks ties by data index: ascending for desc, descending for asc.
  const ordered = o.sort
    ? nodes
        .map((n, i) => ({ n, i }))
        .sort(
          (a, b) =>
            (o.sort === "asc" ? 1 : -1) * (value(a.n) - value(b.n)) ||
            (o.sort === "asc" ? b.i - a.i : a.i - b.i),
        )
        .map((e) => e.n)
    : nodes;
  const inner = (Number.parseFloat(o.edges[depth - 1]) / 100) * o.outerPx;
  const outer = (Number.parseFloat(o.edges[depth]) / 100) * o.outerPx;
  const oneChar = measureTextWidth("M…", depth === 1 ? 12 : 10.5);
  const perValue = unit || 1 / total;
  let before = start;
  const fitted = new Map<PaintedNode, PaintedNode>();
  for (const n of ordered) {
    const share = perValue * value(n);
    const arc = 2 * Math.PI * ((inner + outer) / 2) * share;
    const room = Math.floor(
      Math.min(arc, horizontalRoom(inner, outer, before + share / 2)),
    );
    const children = n.children?.length
      ? fitNodeLabels(n.children, o, depth + 1, before, perValue)
      : n.children;
    fitted.set(n, {
      ...n,
      children,
      label:
        room < oneChar
          ? { ...n.label, show: false }
          : { ...n.label, width: room, overflow: "truncate", ellipsis: "…" },
    });
    before += share;
  }
  return nodes.map((n) => fitted.get(n) ?? n);
}

function depthOf(nodes: PaintedNode[]): number {
  return nodes.length
    ? 1 + Math.max(0, ...nodes.map((n) => depthOf(n.children ?? [])))
    : 0;
}

/**
 * Sunburst chart for displaying hierarchical data as nested arcs.
 * Accepts `data` as a tree: `[{ name, value, children: [...] }]`.
 *
 * Without a click action it shows two rings, a click goes one level down and
 * the centre one level up. With a click action every ring shows and a click
 * runs the action: the two never compete (#1596, #2231).
 */
function SunburstChart({
  data,
  showLabels = true,
  maxLabelDepth,
  sort = "desc",
  highlightOnHover = true,
  stylingRules,
  paramValues,
  sunburstCenterText,
  ariaDescription,
  onClick,
  colorPalette,
  ...rest
}: SunburstChartProps) {
  const { width, height, containerRef } = useContainerSize();
  const compact = width > 0 && (width < 250 || height < 200);

  // The empty-state colour comes from the theme, so this memo has to
  // rebuild on a toggle — a DOM read inside it froze at mount (#1286).
  const dark = useDarkMode();
  const locale = useFormatLocale();

  const [drill, setDrill] = useState<string[]>([]);

  // A single top-level node is a container, not a ring: showing it would paint
  // every arc as tints of one hue. Circle packing unwraps the same way; the
  // transform keeps the root because circle packing uses its name as the first
  // breadcrumb crumb.
  const displayedRings =
    data.length === 1 && data[0].children?.length ? data[0].children : data;

  // Painted once on the whole tree, so a node keeps its colour whichever
  // level the view is centred on.
  const painted = useMemo(() => {
    const palette = resolveSeriesPalette(colorPalette);
    const bases = displayedRings.map((item, i) => {
      const numericValue = typeof item.value === "number" ? item.value : 0;
      const rule = stylingRules?.length
        ? resolveItemColor(numericValue, stylingRules, paramValues)
        : undefined;
      return rule ?? palette[i % palette.length];
    });
    return paintTree(
      displayedRings,
      bases,
      SURFACE_COLOR[dark ? "dark" : "light"],
    );
  }, [displayedRings, colorPalette, stylingRules, paramValues, dark]);

  const clickAction = onClick !== undefined;

  const handleClick = useCallback(
    (e: EChartsClickEvent) => {
      if (onClick) {
        onClick(e);
        return;
      }
      if (e.componentType !== "series") return;
      const relative = (e.treePathInfo ?? []).slice(1).map((x) => x.name ?? "");
      setDrill((d) =>
        drillAfterClick(painted, resolveDrill(painted, d), relative),
      );
    },
    [onClick, painted],
  );

  const options = useMemo((): EChartsOption => {
    if (!data.length) return buildEmptyDataOption(dark);

    // A path the data no longer has is the overview.
    const effective = clickAction ? [] : resolveDrill(painted, drill);
    const view = viewOf(painted, effective, clickAction ? undefined : 2);
    const rings = depthOf(view);
    const drilled = effective.length > 0;
    const theme = dark ? "dark" : "light";

    const sortFn = sort === "none" ? undefined : sort;

    // 0 / undefined / null → auto (default 2). Positive integer = exact depth.
    const labelDepth =
      typeof maxLabelDepth === "number" &&
      Number.isFinite(maxLabelDepth) &&
      maxLabelDepth > 0
        ? Math.floor(maxLabelDepth)
        : 2;

    // Room for the three-line centre once drilled.
    const hole = drilled ? 34 : 20;
    const edges = ringEdges(rings, hole);
    const levels = ringLevels(
      edges,
      labelDepth,
      showLabels && !compact,
      Math.min(width, height) / 2,
    );

    const outerPx = Math.min(width, height) / 2;
    const labelled =
      showLabels && !compact && outerPx > 0
        ? fitNodeLabels(view, {
            edges,
            outerPx,
            labelDepth,
            sort: sortFn,
          })
        : view;

    const total = formatNumber(
      sumValue(viewOf(painted, effective, undefined)),
      { context: "label", locale },
    );
    const parent = effective.length > 1 ? effective.at(-2) : "back";
    // The author's centre text, when set, labels the total from below.
    const centreLabel = sunburstCenterText ? `\n{b|${sunburstCenterText}}` : "";
    const centre = drilled
      ? `{n|${effective.at(-1)}}\n{a|${total}}\n{c|← ${parent}}`
      : `{a|${total}}${centreLabel}`;
    const radiusPx = (Math.min(width, height) / 2) * (hole / 100);
    const hit = { left: "center", top: "middle" } as const;
    const canGoUp = drilled;

    return {
      tooltip: {
        trigger: "item",
        formatter: (params: unknown) => {
          const p = params as {
            name: string;
            value: unknown;
            treePathInfo?: { name?: string }[];
          };
          const path = [
            ...effective,
            ...(p.treePathInfo ?? []).slice(1).map((x) => x.name ?? ""),
          ];
          const label = (path.length ? path : [p.name])
            .map((x) => echarts.format.encodeHTML(x))
            .join(" › ");
          return `${label}<br/><b>${formatNumber(p.value as number, { context: "tooltip", locale })}</b>`;
        },
      },
      graphic: [
        {
          type: "text" as const,
          ...hit,
          silent: true,
          z: 10,
          style: {
            text: centre,
            align: "center",
            rich: {
              n: {
                fontSize: 12,
                fontWeight: 600,
                fill: INK[theme].ink,
                align: "center",
                lineHeight: 16,
              },
              a: {
                fontSize: 15,
                fontWeight: 600,
                fill: INK[theme].ink,
                align: "center",
                lineHeight: 18,
              },
              b: { fontSize: 11, fill: INK[theme].ink3, align: "center" },
              c: {
                fontSize: 11,
                fill: INK[theme].ink3,
                align: "center",
                lineHeight: 16,
              },
            },
          },
        },
        {
          // The click target for "up": the whole hole, not just the glyphs.
          type: "circle" as const,
          ...hit,
          silent: !canGoUp,
          cursor: "pointer",
          shape: { r: radiusPx },
          style: { fill: "rgba(0,0,0,0)" },
          onclick: () => setDrill((d) => d.slice(0, -1)),
        },
      ],
      series: [
        {
          type: "sunburst",
          // Drilling is ours (see handleClick); ECharts' own drill would
          // fight a configured click action (#1596) and the two-ring view.
          nodeClick: false as const,
          data: labelled,
          center: ["50%", "50%"],
          radius: [`${hole}%`, "92%"],
          sort: sortFn,
          label: { show: !compact, fontSize: 11 },
          emphasis: highlightOnHover ? { focus: "ancestor" } : {},
          levels,
        },
      ],
    };
  }, [
    data,
    painted,
    drill,
    clickAction,
    showLabels,
    maxLabelDepth,
    sort,
    highlightOnHover,
    compact,
    sunburstCenterText,
    width,
    locale,
    height,
    dark,
  ]);

  return (
    <div ref={containerRef} className="h-full w-full">
      <BaseChart
        // A fresh instance per view. ECharts keeps the old hover's blur on
        // every node after a drill replaces the tree under a still pointer,
        // and the chart stays faded until the pointer moves.
        key={clickAction ? "all" : drill.join("\u0000")}
        options={options}
        ariaDescription={
          ariaDescription ??
          `Sunburst chart with ${displayedRings.length} top-level segments`
        }
        onClick={handleClick}
        colorPalette={colorPalette}
        {...rest}
      />
    </div>
  );
}

export { SunburstChart };
