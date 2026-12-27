import {
  memo,
  type ReactNode,
  useMemo,
  useRef,
  useState,
  useCallback,
  useEffect,
} from "react";
import { InteractiveNvlWrapper } from "@neo4j-nvl/react";
import type { InteractiveNvlWrapperProps } from "@neo4j-nvl/react";
import type NVL from "@neo4j-nvl/base";
import type {
  Node as NvlNode,
  Relationship as NvlRelationship,
  NvlOptions,
} from "@neo4j-nvl/base";
import type {
  GraphNode,
  GraphEdge,
  GraphNodeEvent,
  GraphEdgeEvent,
} from "./types";
import type { StylingRule } from "./styling-rule";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { Label } from "@/components/ui/label";
import { fieldBaseClasses } from "@/components/ui/control-sizes";
import { cn } from "@/lib/utils";
import { useDarkMode } from "./base-chart";
import { toNvlColor } from "./nvl-color";
import {
  buildLabelColorMap,
  colorLabel,
  nodeColor,
  relationshipId,
  resolveCaption,
} from "./graph-labels";

export type GraphLayout = "force" | "circular" | "hierarchical";

/** Hairline relationships in the rule colour of each theme (#2229). */
const EDGE_RULE_LIGHT = "#c9ced8";
const EDGE_RULE_DARK = "#6a7180";

/** Nodes per colour label, sorted by label — the legend rows. */
function countByLabel(nodes: GraphNode[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const n of nodes) {
    const l = colorLabel(n);
    if (l !== undefined) counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  return Array.from(counts).sort((a, b) => a[0].localeCompare(b[0]));
}

export type GraphNodeSize = "small" | "medium" | "large";

/** How much of the pane a graph with fixed positions fills after the fit. */
const FIXED_FIT_ROOM = 0.8;

/**
 * The zoom at which nodes placed at `at` fit a pane, padded by 50 units a side
 * whatever their size, as NVL 1's `fit` did. NVL 2 pads by twice the largest
 * node, which drew the Build map's big entities a third smaller (#2563).
 */
function fixedFitZoom(
  at: readonly { x?: number; y?: number }[],
  width: number,
  height: number,
): number {
  const dpr = window.devicePixelRatio || 1;
  const span = (values: number[]) =>
    Math.max(...values) - Math.min(...values) + 100 * (1 + dpr);
  return Math.min(
    (width * dpr) / span(at.map((p) => p.x ?? 0)),
    (height * dpr) / span(at.map((p) => p.y ?? 0)),
  );
}

/** Maps nodeSize option to a pixel multiplier for the base NVL node size. */
const NODE_SIZE_SCALE: Record<GraphNodeSize, number> = {
  small: 0.6,
  medium: 1.0,
  large: 1.6,
};

export interface GraphChartProps {
  /** Graph nodes */
  nodes: GraphNode[];
  /** Graph edges */
  edges: GraphEdge[];
  /**
   * Initial layout algorithm.
   * The toolbar lets the user switch layouts at runtime.
   */
  layout?: GraphLayout;
  /** Seed the layout state (takes precedence over layout prop when provided) */
  initialLayout?: GraphLayout;
  /**
   * Label → palette slot, by position. Labels it lacks follow, sorted: a graph
   * that grows passes the order it has, so nothing is repainted (#2788).
   */
  labelOrder?: readonly string[];
  /**
   * Where each node already sits, by node id (a settled copy of this graph,
   * e.g. the tile an expanded view opens from). When it covers every node the
   * chart opens on those positions with no loading overlay (#1509).
   */
  initialPositions?: Record<string, { x: number; y: number }>;
  /** Called with NVL's node positions each time its layout settles. */
  onPositionsChange?: (
    positions: Record<string, { x: number; y: number }>,
  ) => void;
  /** Show node labels (captions) */
  showLabels?: boolean;
  /** Show relationship/edge type labels */
  showRelationshipLabels?: boolean;
  /** Node size preset */
  nodeSize?: GraphNodeSize;
  /** Seed the caption map state */
  initialCaptionMap?: Record<string, string>;
  /** Controlled selection — IDs of selected nodes */
  selectedNodeIds?: string[];
  /** Toggle selection on click */
  onNodeSelect?: (ids: string[]) => void;
  /** Fired on double-click for neighbor loading */
  onExpandRequest?: (node: GraphNode) => void;
  /** Inspect / drill-down on double-click */
  onNodeDoubleClick?: (event: GraphNodeEvent) => void;
  /** Context-menu trigger — fired on right-click */
  onNodeRightClick?: (event: GraphNodeEvent) => void;
  /** Fired when a relationship (edge) is clicked */
  onRelationshipClick?: (event: GraphEdgeEvent) => void;
  /** Called whenever the user changes the layout */
  onLayoutChange?: (layout: GraphLayout) => void;
  /** Called whenever the user changes a caption mapping */
  onCaptionMapChange?: (captionMap: Record<string, string>) => void;
  /**
   * When true, triggers a fit-to-viewport after mount with a short delay.
   * Useful when the container size may change after initial render (e.g. fullscreen dialogs).
   */
  autoFit?: boolean;
  /**
   * Show the "N nodes, M edges" overlay pill (top-left). Default true.
   *
   * A consumer that renders its own status bar passes false — otherwise the
   * same counts appear twice in one widget, which is what
   * `graph-exploration-wrapper` did until #1521. Opt-out rather than removal:
   * the chart is also rendered bare (a graph widget with no connectionId),
   * where the pill is the only count there is.
   */
  showNodeCount?: boolean;
  /** Draw the colour legend (per-label counts). Default true. */
  showLegend?: boolean;
  /**
   * Nodes stay where their x and y put them: no layout runs and the layout
   * menu is gone (#2664). For a small graph a caller has already placed.
   */
  fixedPositions?: boolean;
  /** Relationship caption size, a multiple of NVL's default 1 (#2664). */
  relationshipCaptionSize?: number;
  /**
   * Content for the bottom row, shared with the legend so the two never
   * overlap (a consumer's status bar, for one).
   */
  footer?: ReactNode;
  /** Rule-based styling rules for node color/size */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for styling rule evaluation */
  paramValues?: Record<string, unknown>;
  /**
   * A panel docked over one side of the graph (#2515): the toolbar, the bottom
   * row and the hover tooltip keep clear of it. The canvas is not resized.
   */
  overlayInset?: { side: "left" | "right"; width: number };
  /** The relationship NVL highlights, by its edge id (or NVL's own id). */
  selectedRelationshipId?: string;
  /** Several relationships highlighted together, a path of them (#2664). */
  selectedRelationshipIds?: readonly string[];
  /** Additional CSS classes */
  className?: string;
}

/**
 * NVL layout names for each of our public layout identifiers.
 *
 * "force" is NVL's CPU `d3Force`, not its WebGL `forceDirected`. For graphs of
 * up to 100 nodes `forceDirected` runs a CoseBilkent pre-layout and then steps
 * its GPU physics in a blocking loop, reading back a 256x256 float texture
 * with `gl.readPixels` on every step. That is hundreds of synchronous GPU
 * stalls in one main-thread task: ~1.2 s per mount on software GL locally,
 * ~8 s on a loaded CI runner, and nothing paints meanwhile (#1777). NVL
 * deprecates that path in favour of `d3Force` for small datasets, and uses
 * `d3Force` itself when WebGL compute is unavailable.
 *
 * Above 100 nodes the blocking loop does not run, but `d3Force` is still the
 * cheaper choice, so there is no size split. Measured on hardware GL (Apple M1
 * Max, headed Chromium), main-thread long tasks over 10 s:
 * - 1,200 nodes: forceDirected 4.7-5.2 s total with ~550 readbacks;
 *   d3Force 1.4-1.9 s. d3Force's longest single task is 0.4-0.8 s against
 *   0.3-0.4 s.
 * - 6,000 nodes: forceDirected 11.1-11.4 s total, longest task 0.55-0.63 s;
 *   d3Force 6.8-7.0 s, longest task 0.44-0.45 s.
 * The arrangement differs from forceDirected's. Stored settings still say
 * "force", so nothing migrates.
 */
function toNvlLayout(
  layout: GraphLayout,
): "d3Force" | "circular" | "hierarchical" {
  if (layout === "circular") return "circular";
  if (layout === "hierarchical") return "hierarchical";
  return "d3Force";
}

const LAYOUT_LABELS: Record<GraphLayout, string> = {
  force: "Force",
  circular: "Circular",
  hierarchical: "Hierarchical",
};

/**
 * Scans nodes to build a map of node label → available property keys.
 */
function buildLabelPropertyMap(nodes: GraphNode[]): Map<string, string[]> {
  const map = new Map<string, Set<string>>();
  for (const node of nodes) {
    const nodeLabels = node.labels ?? [];
    const propKeys = node.properties ? Object.keys(node.properties) : [];
    for (const lbl of nodeLabels) {
      let set = map.get(lbl);
      if (!set) {
        set = new Set();
        map.set(lbl, set);
      }
      for (const k of propKeys) set.add(k);
    }
  }
  const result = new Map<string, string[]>();
  for (const [lbl, set] of map) {
    result.set(
      lbl,
      Array.from(set).sort((a, b) => a.localeCompare(b)),
    );
  }
  return result;
}

/**
 * Pick a sensible default caption property for a given label's available properties.
 */
function pickDefaultCaptionProp(propKeys: string[]): string {
  const preferred = ["name", "title", "label", "username", "email"];
  for (const p of preferred) {
    if (propKeys.includes(p)) return p;
  }
  return propKeys[0] ?? "";
}

/**
 * Maps our internal GraphNode type to an NVL Node.
 * Color priority: styling rule > explicit node.color > last-label color from palette > the theme's neutral grey.
 */
function toNvlNode(
  node: GraphNode,
  index: number,
  total: number,
  showLabels: boolean,
  captionMap: Record<string, string>,
  labelColorMap: Map<string, string>,
  nodeSizeScale: number,
  selectedIds: Set<string>,
  stylingRules?: StylingRule[],
  paramValues?: Record<string, unknown>,
): NvlNode {
  let x = node.x;
  let y = node.y;
  if (x === undefined && y === undefined) {
    const angle = (2 * Math.PI * index) / Math.max(total, 1);
    const radius = Math.max(150, total * 30);
    x = Math.cos(angle) * radius;
    y = Math.sin(angle) * radius;
  }

  const color = nodeColor(node, labelColorMap, stylingRules, paramValues);

  // Size: base from node.value, scaled by nodeSizeScale
  let baseSize: number | undefined;
  if (node.value) baseSize = Math.max(20, Math.min(60, node.value));

  const caption = showLabels ? resolveCaption(node, captionMap) : undefined;

  // A synthetic node gets a second, italic caption line so it reads as
  // "computed, not stored" at a glance. NVL exposes no border or stroke
  // styling, so the dashed outline that usually signals this is not available;
  // a caption is text, so it inherits NVL's own contrast handling and stays
  // legible on both the light and dark canvas.
  // The marker survives showLabels=false on purpose — "this is not a real
  // node" is not a label, and hiding it there would restore the exact silent
  // ambiguity this fixes.
  // ponytail: caption-only. A real dashed ring needs a custom NVL renderer;
  // revisit if NVL ever exposes stroke styling.
  const captions = node.synthetic
    ? [
        ...(caption === undefined ? [] : [{ value: caption }]),
        { value: "virtual", styles: ["italic"] },
      ]
    : undefined;

  return {
    id: node.id,
    caption,
    captions,
    color,
    size:
      baseSize !== undefined ? Math.round(baseSize * nodeSizeScale) : undefined,
    pinned: node.fixed,
    // Reflect controlled selection so NVL highlights selected nodes (e.g. a
    // restored or programmatic selection, not just the last in-canvas click).
    selected: selectedIds.has(node.id),
    x,
    y,
  };
}

const TOOLTIP_W = 224; // max-w-56
const TOOLTIP_H = 48; // two truncated 12px/16px lines + padding

/** Offset from the pointer, clamped so the tooltip stays inside the container. */
function tooltipPos(
  x: number,
  y: number,
  box: HTMLElement | null,
  inset?: GraphChartProps["overlayInset"],
) {
  const w = box?.clientWidth || Infinity;
  const h = box?.clientHeight || Infinity;
  const min = inset?.side === "left" ? inset.width : 0;
  // The room beside the panel; the tooltip narrows to fit it.
  const room = Math.max(0, w - (inset?.width ?? 0));
  const width = Math.min(TOOLTIP_W, room);
  return {
    left: Math.max(min, Math.min(x + 12, min + room - width)),
    top: Math.max(0, Math.min(y + 12, h - TOOLTIP_H)),
    width,
  };
}

/** The bottom row stops short of a docked panel. */
function bottomRowInset(inset: GraphChartProps["overlayInset"]) {
  if (!inset) return undefined;
  return inset.side === "left"
    ? { left: inset.width + 8 }
    : { right: inset.width + 8 };
}

function edgeColor(color: string | undefined, dark: boolean): string {
  if (color) return toNvlColor(color);
  return dark ? EDGE_RULE_DARK : EDGE_RULE_LIGHT;
}

/**
 * Maps our internal GraphEdge type to an NVL Relationship.
 */
function toNvlRelationship(
  edge: GraphEdge,
  index: number,
  showRelationshipLabels: boolean,
  dark: boolean,
  selected: ReadonlySet<string>,
  captionSize?: number,
): NvlRelationship {
  return {
    id: relationshipId(edge, index),
    from: edge.source,
    to: edge.target,
    caption: showRelationshipLabels ? edge.label : undefined,
    type: edge.label,
    captionSize,
    // NVL's default relationship grey nearly vanishes on the dark canvas
    // (#1154) — give uncolored edges an explicit mid-grey in dark mode.
    // Normalize to hex either way; NVL doesn't render hsl() (#1157).
    color: edgeColor(edge.color, dark),
    width: 1,
    selected:
      (edge.id !== undefined && selected.has(edge.id)) ||
      selected.has(relationshipId(edge, index)),
  };
}

/**
 * The element NVL lays over a relationship's name (`captionHtml`): it moves,
 * turns and zooms it with the drawing. NVL sizes it to the whole line, so the
 * hit area is a child as wide as the name, holding the same text unpainted.
 * Aria-hidden: the canvas is not keyboard-reachable either; a caller that
 * needs that offers the choice beside the graph, as the Build map does.
 */
function captionHitArea(
  id: string,
  name: string,
  captionSize = 1,
): HTMLElement {
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  // NVL wraps it in an element it positions, sizes and turns: fill that.
  box.style.cssText = "position:absolute;inset:0;pointer-events:none";
  const text = document.createElement("span");
  text.dataset.relCaption = id;
  text.textContent = name;
  // 6 units a caption step, NVL's own relationship font size.
  text.style.cssText = `position:absolute;left:50%;top:0;transform:translateX(-50%);height:100%;max-width:100%;overflow:hidden;white-space:nowrap;font-size:${6 * captionSize}px;line-height:1;color:transparent;pointer-events:auto;cursor:pointer;user-select:none`;
  box.appendChild(text);
  return box;
}

/**
 * GraphChart — renders a property graph with NVL (`@neo4j-nvl/react`).
 *
 * Features a built-in overlay toolbar (top-right) with:
 * - Fit button: re-centers and fits the graph in the viewport
 * - Layout dropdown: switch between Force, Circular, and Hierarchical layouts
 * - Label settings: per-label property selector for node captions
 *
 * Wrapped in React.memo — the component is expensive (NVL simulation + heavy
 * useMemo work) and parents often re-render for unrelated reasons. Memoization
 * skips re-renders when props are referentially stable.
 */
function GraphChartInner({
  nodes,
  edges,
  layout: layoutProp = "force",
  initialLayout,
  labelOrder,
  initialPositions,
  onPositionsChange,
  showLabels = true,
  showRelationshipLabels = false,
  nodeSize = "medium",
  initialCaptionMap,
  selectedNodeIds,
  onNodeSelect,
  onExpandRequest,
  onNodeDoubleClick,
  onNodeRightClick,
  onRelationshipClick,
  onLayoutChange,
  onCaptionMapChange,
  autoFit,
  showNodeCount = true,
  showLegend = true,
  relationshipCaptionSize,
  fixedPositions,
  footer,
  stylingRules,
  paramValues,
  overlayInset,
  selectedRelationshipId,
  selectedRelationshipIds,
  className,
}: GraphChartProps) {
  const nvlRef = useRef<NVL>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{
    title: string;
    sub: string;
    /** The pointer, in the container; the tooltip is placed at render, so a
     *  panel that opens under a standing tooltip still clears it. */
    x: number;
    y: number;
  } | null>(null);
  // A seed, read once: later position reports must not move nodes under NVL.
  const [seedPositions] = useState(initialPositions);
  const [layoutReady, setLayoutReady] = useState(
    () => nodes.length > 0 && nodes.every((n) => seedPositions?.[n.id] != null),
  );
  const [layout, setLayout] = useState<GraphLayout>(
    initialLayout ?? layoutProp,
  );
  const dark = useDarkMode();

  // Reset layoutReady synchronously during render when nodes change.
  // Using useEffect would race with onLayoutDone (which fires before
  // effects run when the simulation completes on the main thread).
  const prevNodesRef = useRef(nodes);
  // The layout fit runs once per node set; later settles (a drag, a select)
  // must not take the camera from a user who is inspecting (#2517).
  const fittedRef = useRef(false);
  if (prevNodesRef.current !== nodes) {
    prevNodesRef.current = nodes;
    fittedRef.current = false;
    if (layoutReady) setLayoutReady(false);
  }

  // A new layout setting replaces whatever the toolbar chose; a re-render with
  // the same one leaves the viewer's choice alone (#2788).
  const [prevLayoutProp, setPrevLayoutProp] = useState(layoutProp);
  if (prevLayoutProp !== layoutProp) {
    setPrevLayoutProp(layoutProp);
    setLayout(layoutProp);
    fittedRef.current = false;
  }

  // Build the label → property keys map from current nodes
  const labelPropertyMap = useMemo(() => buildLabelPropertyMap(nodes), [nodes]);

  // Build the label → color map for palette-based coloring (theme-aware)
  const labelColorMap = useMemo(
    () => buildLabelColorMap(nodes, dark, labelOrder),
    [nodes, dark, labelOrder],
  );

  const legendRows = useMemo(
    () => (showLegend ? countByLabel(nodes) : []),
    [nodes, showLegend],
  );
  // Per label, the distinct colours its nodes are painted with.
  const legendColors = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const n of nodes) {
      const l = colorLabel(n);
      const c = nodeColor(n, labelColorMap, stylingRules, paramValues);
      if (l === undefined || c === undefined) continue;
      m.set(l, (m.get(l) ?? new Set()).add(c));
    }
    return m;
  }, [nodes, labelColorMap, stylingRules, paramValues]);

  // Caption map: node label → chosen property key for display
  const [captionMap, setCaptionMap] = useState<Record<string, string>>(
    initialCaptionMap ?? {},
  );

  // Initialize caption map with defaults when new labels appear, and report
  // them: a parent that titles from the map sees what the canvas shows.
  const onCaptionMapChangeRef = useRef(onCaptionMapChange);
  onCaptionMapChangeRef.current = onCaptionMapChange;
  useEffect(() => {
    const next = { ...captionMap };
    let changed = false;
    for (const [lbl, propKeys] of labelPropertyMap) {
      if (!(lbl in next) && propKeys.length > 0) {
        next[lbl] = pickDefaultCaptionProp(propKeys);
        changed = true;
      }
    }
    if (!changed) return;
    setCaptionMap(next);
    onCaptionMapChangeRef.current?.(next);
  }, [labelPropertyMap, captionMap]);

  // Stable refs to latest callbacks
  const onNodeSelectRef = useRef(onNodeSelect);
  onNodeSelectRef.current = onNodeSelect;
  const onExpandRequestRef = useRef(onExpandRequest);
  onExpandRequestRef.current = onExpandRequest;
  const onNodeDoubleClickRef = useRef(onNodeDoubleClick);
  onNodeDoubleClickRef.current = onNodeDoubleClick;
  const onNodeRightClickRef = useRef(onNodeRightClick);
  onNodeRightClickRef.current = onNodeRightClick;
  const onRelationshipClickRef = useRef(onRelationshipClick);
  onRelationshipClickRef.current = onRelationshipClick;

  const captionMapRef = useRef(captionMap);
  captionMapRef.current = captionMap;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const onPositionsChangeRef = useRef(onPositionsChange);
  onPositionsChangeRef.current = onPositionsChange;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const selectedRef = useRef(selectedNodeIds);
  selectedRef.current = selectedNodeIds;

  const nodeSizeScale = NODE_SIZE_SCALE[nodeSize] ?? 1.0;

  const selectedIds = useMemo(
    () => new Set(selectedNodeIds ?? []),
    [selectedNodeIds],
  );

  const nvlNodes = useMemo(
    () =>
      nodes.map((n, i) =>
        toNvlNode(
          {
            ...n,
            x: seedPositions?.[n.id]?.x ?? n.x,
            y: seedPositions?.[n.id]?.y ?? n.y,
          },
          i,
          nodes.length,
          showLabels,
          captionMap,
          labelColorMap,
          nodeSizeScale,
          selectedIds,
          stylingRules,
          paramValues,
        ),
      ),
    [
      nodes,
      seedPositions,
      showLabels,
      captionMap,
      labelColorMap,
      nodeSizeScale,
      selectedIds,
      stylingRules,
      paramValues,
    ],
  );

  // NVL's hit test knows the line, not the name drawn beside it, and counts any
  // line within 10 units: between parallel relationships that is a neighbour.
  // Its caption element sits exactly on each name, so that is the hit area.
  // ponytail: only on fixed positions (a small graph to click, the Build map);
  // elsewhere it would cost one element per relationship on every frame.
  const nameClicks = !!(
    fixedPositions &&
    showRelationshipLabels &&
    onRelationshipClick
  );
  const captionElements = useMemo(
    () =>
      new Map(
        (nameClicks ? edges : []).map((e, i) => {
          const id = relationshipId(e, i);
          return [
            id,
            captionHitArea(id, e.label ?? "", relationshipCaptionSize),
          ];
        }),
      ),
    [nameClicks, edges, relationshipCaptionSize],
  );

  // Keyed by content: a parent passing a fresh array each render must not
  // rebuild every relationship.
  const highlightKey = JSON.stringify([
    selectedRelationshipId,
    selectedRelationshipIds,
  ]);
  const nvlRels = useMemo(() => {
    const [one, many] = JSON.parse(highlightKey) as [
      string | undefined,
      string[] | undefined,
    ];
    const selected = new Set([...(one == null ? [] : [one]), ...(many ?? [])]);
    return edges.map((e, i) => {
      const rel = toNvlRelationship(
        e,
        i,
        showRelationshipLabels,
        dark,
        selected,
        relationshipCaptionSize,
      );
      const captionHtml = captionElements.get(rel.id);
      return captionHtml ? { ...rel, captionHtml } : rel;
    });
  }, [
    edges,
    showRelationshipLabels,
    dark,
    highlightKey,
    relationshipCaptionSize,
    captionElements,
  ]);

  // By NVL's id: several relationships can join the same two nodes (#2518).
  const relationshipClicked = useCallback(
    (
      id: string,
      event: { clientX: number; clientY: number },
      fallback?: GraphEdge,
    ) => {
      const edge =
        edgesRef.current.find((e, i) => relationshipId(e, i) === id) ??
        fallback;
      if (!edge) return;
      onRelationshipClickRef.current?.({
        edge,
        position: { x: event.clientX, y: event.clientY },
      });
    },
    [],
  );

  // Capture phase, above NVL's own capture listener: a click on a name is that
  // relationship's alone. A pointer that ever travelled was panning, not
  // clicking, even if it came back before the release.
  const pressRef = useRef({ x: 0, y: 0, panned: false });
  const trackPan = (event: React.MouseEvent) => {
    const { x, y } = pressRef.current;
    if (Math.hypot(event.clientX - x, event.clientY - y) > 10) {
      pressRef.current.panned = true;
    }
  };
  const handleNameClick = (event: React.MouseEvent) => {
    const id = (event.target as Element).closest<HTMLElement>(
      "[data-rel-caption]",
    )?.dataset.relCaption;
    if (!id) return;
    event.stopPropagation();
    trackPan(event);
    if (pressRef.current.panned) return;
    relationshipClicked(id, event);
  };

  const stepBackRef = useRef(0);
  const fitGraph = useCallback(() => {
    const nvl = nvlRef.current;
    if (!nvl) return;
    const ids = nodesRef.current.map((n) => n.id);
    if (!fixedPositions) {
      nvl.fit(ids);
      return;
    }
    // NVL fits the nodes alone; a self-loop and the outer rings draw past
    // them, so step back a little rather than clip them.
    // NVL's own floor (0.075) cuts a ring of fifty in a short pane.
    nvl.fit(ids, { animated: false, minZoom: 0.001 });
    // NVL applies the fit (the centring, and a lower zoom floor) in its own
    // next frame, and setZoom drops a fit not yet applied: wait two frames.
    // Fits come in bursts (layout done, autoFit, a resize): only the last one
    // zooms, or an earlier one drops its fit.
    cancelAnimationFrame(stepBackRef.current);
    stepBackRef.current = requestAnimationFrame(() => {
      stepBackRef.current = requestAnimationFrame(() => {
        const box = containerRef.current;
        // A pane with no size (hidden) keeps NVL's own fit.
        if (!box?.clientWidth || !box.clientHeight) return;
        // null when the NVL wrapper has no instance (its constructor threw).
        const at = nvl.getNodePositions();
        if (!at?.length) return;
        const zoom = fixedFitZoom(at, box.clientWidth, box.clientHeight);
        nvl.setZoom(zoom * FIXED_FIT_ROOM);
      });
    });
  }, [fixedPositions]);

  /** Multiplier applied to the current zoom level on each zoom button press. */
  const ZOOM_STEP = 1.25;

  const zoomIn = useCallback(() => {
    const nvl = nvlRef.current;
    if (!nvl) return;
    const current = nvl.getScale();
    fittedRef.current = true;
    nvl.setZoom(current * ZOOM_STEP);
  }, []);

  const zoomOut = useCallback(() => {
    const nvl = nvlRef.current;
    if (!nvl) return;
    const current = nvl.getScale();
    fittedRef.current = true;
    nvl.setZoom(current / ZOOM_STEP);
  }, []);

  // When autoFit is true, fit the graph after layout has settled.
  // layoutReady flips to true when onLayoutDone fires — deterministic,
  // not based on an arbitrary timer.
  useEffect(() => {
    if (!autoFit || !layoutReady) return;
    fitGraph();
  }, [autoFit, layoutReady, fitGraph]);

  const mouseEventCallbacks = useMemo(
    (): InteractiveNvlWrapperProps["mouseEventCallbacks"] => ({
      onHover: (element, _hit, event) => {
        const box = containerRef.current?.getBoundingClientRect();
        const x = (event?.clientX ?? 0) - (box?.left ?? 0);
        const y = (event?.clientY ?? 0) - (box?.top ?? 0);
        if (!element) return setHover(null);
        if ("from" in element) {
          const name = (id: string) => {
            const n = nodesRef.current.find((c) => c.id === id);
            return n ? resolveCaption(n, captionMapRef.current) : id;
          };
          return setHover({
            title: `${name(element.from)} → ${name(element.to)}`,
            sub: element.type ?? "",
            x,
            y,
          });
        }
        const node = nodesRef.current.find((c) => c.id === element.id);
        if (!node) return setHover(null);
        setHover({
          title: resolveCaption(node, captionMapRef.current),
          sub: colorLabel(node) ?? "",
          x,
          y,
        });
      },
      onDrag: true,
      // A function keeps NVL's own zoom and pan; the camera is the user's now.
      onZoomAndPan: () => {
        fittedRef.current = true;
      },
      onPan: () => {
        fittedRef.current = true;
      },
      onNodeClick: (node, _hit, event) => {
        if (!onNodeSelectRef.current) return;
        const current = selectedRef.current ?? [];
        const id = node.id;
        // Cmd/Ctrl toggles a node in/out of a multi-selection (the file-manager
        // and graph-browser convention); Shift is accepted too — it is what plenty
        // of people reach for first and nothing else in this widget claims it
        // (the box-select and lasso interactions are not wired up). A plain
        // click REPLACES the selection, so stepping through nodes one at a time
        // keeps the single-node property inspector reachable (#1191).
        // `event` is optional-chained only for callers that omit it; NVL always
        // passes a MouseEvent as the third argument.
        const additive = !!(
          event?.metaKey ||
          event?.ctrlKey ||
          event?.shiftKey
        );
        let next: string[];
        if (additive) {
          next = current.includes(id)
            ? current.filter((x) => x !== id)
            : [...current, id];
        } else {
          // Clicking the already-sole-selected node clears the selection.
          next = current.length === 1 && current[0] === id ? [] : [id];
        }
        onNodeSelectRef.current(next);
      },
      onNodeDoubleClick: (node, _hit, event) => {
        const graphNode = nodesRef.current.find((n) => n.id === node.id) ?? {
          id: node.id,
        };
        onExpandRequestRef.current?.(graphNode as GraphNode);
        onNodeDoubleClickRef.current?.({
          node: graphNode as GraphNode,
          position: { x: event.clientX, y: event.clientY },
        });
      },
      onNodeRightClick: (node, _hit, event) => {
        if (!onNodeRightClickRef.current) return;
        event.preventDefault();
        const graphNode = nodesRef.current.find((n) => n.id === node.id) ?? {
          id: node.id,
        };
        onNodeRightClickRef.current({
          node: graphNode,
          position: { x: event.clientX, y: event.clientY },
        });
      },
      onRelationshipClick: (
        rel: NvlRelationship,
        _hit: unknown,
        event: MouseEvent,
      ) => {
        relationshipClicked(rel.id, event, {
          source: rel.from,
          target: rel.to,
          label: rel.type,
        });
      },
    }),
    [relationshipClicked],
  );

  const nvlCallbacks = useMemo(
    () => ({
      onLayoutDone: () => {
        const positions = nvlRef.current?.getNodePositions();
        if (positions) {
          onPositionsChangeRef.current?.(
            Object.fromEntries(
              positions.map((p) => [p.id, { x: p.x ?? 0, y: p.y ?? 0 }]),
            ),
          );
        }
        if (!fittedRef.current) {
          fittedRef.current = true;
          fitGraph();
        }
        setLayoutReady(true);
      },
    }),
    [fitGraph],
  );

  // NVL 2 takes the layout in its options; the wrapper calls setLayout when
  // that one value changes, and never rebuilds the instance for it (#2563).
  const nvlLayout = fixedPositions ? "free" : toNvlLayout(layout);
  const nvlOptions = useMemo(
    (): NvlOptions => ({
      layout: nvlLayout,
      allowDynamicMinZoom: true,
      initialZoom: 0.7,
      // Web workers require bundler-specific config in Next.js; keep on main thread.
      disableWebWorkers: true,
      // No usage tracking (#2229). 2.2.0 ships none; the option stays so a
      // release that brings it back finds it off.
      disableTelemetry: true,
    }),
    [nvlLayout],
  );

  // NVL does not always report a layout done (NVL 2 never does on returning to
  // a layout it had already settled; NVL 1 missed it now and then): the camera
  // would keep the zoom of the layout just left (#2563).
  // Still moving, its own onLayoutDone is on the way.
  useEffect(() => {
    const timer = setTimeout(() => {
      const nvl = nvlRef.current;
      if (fittedRef.current || !nvl || nvl.isLayoutMoving()) return;
      fittedRef.current = true;
      fitGraph();
    }, 800);
    return () => clearTimeout(timer);
  }, [nvlLayout, fitGraph]);

  const hasLabels = labelPropertyMap.size > 0;

  // Refit when the panel is resized (maximise, grid drag, window).
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // A drag fires this every frame, and each animated fit (NVL's default)
    // restarted the last one, so the graph crawled through every frame. Fit
    // once when the resize settles.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => fitGraph(), 150);
    });
    ro.observe(el);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [fitGraph, nodes.length]);

  // Safety timeout: if NVL's onLayoutDone never fires (e.g. when the component
  // mounts inside a CSS-animated dialog where the container starts at ~0 size),
  // force layoutReady after a short delay so the loading spinner doesn't persist
  // indefinitely.  When onLayoutDone fires normally this timeout is a no-op
  // because the state is already true.
  useEffect(() => {
    if (layoutReady || nodes.length === 0) return;
    const timer = setTimeout(() => {
      setLayoutReady(true);
      fitGraph();
    }, 800);
    return () => clearTimeout(timer);
  }, [layoutReady, nodes.length, fitGraph]);

  if (!nodes.length) {
    return (
      <div
        className={`flex h-full w-full items-center justify-center rounded ${className ?? ""}`}
      >
        <div className="text-center text-muted-foreground p-6">
          <p className="text-sm font-normal">No graph data</p>
          <p className="text-xs mt-1">
            Query must return nodes and relationships. Return the graph elements
            themselves, not only their properties.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`group/graph relative h-full w-full ${className ?? ""}`}
      onMouseLeave={() => setHover(null)}
      onPointerDownCapture={(e) => {
        pressRef.current = { x: e.clientX, y: e.clientY, panned: false };
      }}
      onPointerMoveCapture={trackPan}
      onClickCapture={handleNameClick}
    >
      {/* Node count display (top-left) — suppressed by a consumer that renders
          its own status bar, so the counts never appear twice (#1521). */}
      {showNodeCount && (
        <div
          className="absolute top-2 left-2 z-10 rounded-md border border-border/50 bg-background/80 px-2 py-1 text-xs text-muted-foreground shadow-sm backdrop-blur-sm"
          style={
            overlayInset?.side === "left"
              ? { left: overlayInset.width + 8 }
              : undefined
          }
          data-testid="graph-node-count"
        >
          {nodes.length} {nodes.length === 1 ? "node" : "nodes"}, {edges.length}{" "}
          {edges.length === 1 ? "edge" : "edges"}
        </div>
      )}

      {/* Overlay toolbar */}
      <div
        role="toolbar"
        aria-label="Graph controls"
        style={{
          // Wraps in the room beside the panel rather than running off the edge.
          maxWidth: `calc(100% - ${(overlayInset?.width ?? 0) + 16}px)`,
          ...(overlayInset?.side === "right"
            ? { right: overlayInset.width + 8 }
            : undefined),
        }}
        className="absolute top-2 right-2 z-10 flex flex-wrap items-center justify-end gap-1 rounded-md border border-border/50 bg-background/80 px-1.5 py-1 opacity-0 shadow-sm backdrop-blur-sm transition-opacity focus-within:opacity-100 group-hover/graph:opacity-100 group-focus-within/graph:opacity-100 [@media(hover:none)]:opacity-100"
      >
        <button
          onClick={zoomIn}
          className="flex h-6 w-6 items-center justify-center rounded text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          title="Zoom in"
          aria-label="Zoom in"
          data-testid="graph-zoom-in"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <circle cx="7" cy="7" r="5" />
            <path d="M7 4v6M4 7h6M11 11l3 3" />
          </svg>
        </button>
        <button
          onClick={zoomOut}
          className="flex h-6 w-6 items-center justify-center rounded text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          title="Zoom out"
          aria-label="Zoom out"
          data-testid="graph-zoom-out"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <circle cx="7" cy="7" r="5" />
            <path d="M4 7h6M11 11l3 3" />
          </svg>
        </button>
        <button
          onClick={fitGraph}
          className="flex h-6 w-6 items-center justify-center rounded text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          title="Fit graph"
          aria-label="Fit graph"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M1 5V2h3M12 2h3v3M15 11v3h-3M4 14H1v-3" />
          </svg>
        </button>
        {!fixedPositions && (
          <>
            <div className="h-4 w-px bg-border/60" />
            <select
              value={layout}
              onChange={(e) => {
                const next = e.target.value as GraphLayout;
                setLayout(next);
                fittedRef.current = false; // a new layout needs a new fit
                onLayoutChange?.(next);
              }}
              className="h-6 cursor-pointer rounded border-0 bg-transparent pr-4 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground"
              aria-label="Graph layout"
            >
              {(Object.keys(LAYOUT_LABELS) as GraphLayout[]).map((key) => (
                <option key={key} value={key}>
                  {LAYOUT_LABELS[key]}
                </option>
              ))}
            </select>
          </>
        )}
        {hasLabels && (
          <>
            <div className="h-4 w-px bg-border/60" />
            <Popover>
              <PopoverTrigger asChild>
                <button
                  className="flex h-6 items-center justify-center rounded px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  title="Label settings"
                  aria-label="Label settings"
                  data-testid="label-settings-button"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="h-3.5 w-3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path d="M6 2h4l1 3h3l-2 3 2 3H11l-1 3H6L5 11H2l2-3-2-3h3z" />
                  </svg>
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="w-56 p-3"
                data-testid="label-settings-panel"
              >
                <div className="mb-2 text-xs font-medium text-muted-foreground">
                  Node captions
                </div>
                {Array.from(labelPropertyMap.entries()).map(
                  ([lbl, propKeys]) => (
                    <div key={lbl} className="mb-2 last:mb-0">
                      <Label htmlFor={`caption-${lbl}`} className="text-xs">
                        {lbl}
                      </Label>
                      <select
                        id={`caption-${lbl}`}
                        value={captionMap[lbl] ?? ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCaptionMap((prev) => {
                            const next = { ...prev, [lbl]: val };
                            onCaptionMapChange?.(next);
                            return next;
                          });
                        }}
                        className={cn(
                          fieldBaseClasses,
                          "mt-0.5 h-7 cursor-pointer px-2 text-xs",
                        )}
                        aria-label={`Caption property for ${lbl}`}
                        data-testid={`caption-select-${lbl}`}
                      >
                        {propKeys.map((key) => (
                          <option key={key} value={key}>
                            {key}
                          </option>
                        ))}
                      </select>
                    </div>
                  ),
                )}
              </PopoverContent>
            </Popover>
          </>
        )}
      </div>

      {(legendRows.length > 0 || footer) && (
        <div
          className="pointer-events-none absolute bottom-2 left-2 right-2 z-10 flex flex-wrap items-end gap-2"
          style={bottomRowInset(overlayInset)}
        >
          {footer && <div className="pointer-events-auto">{footer}</div>}
          {legendRows.length > 0 && (
            <ul
              className="pointer-events-auto m-0 flex list-none flex-wrap gap-x-3 gap-y-1 rounded-md border border-border/50 bg-background/80 px-2 py-1 text-xs text-muted-foreground backdrop-blur-sm"
              data-testid="graph-legend"
            >
              {legendRows.map(([lbl, count]) => {
                const colors = Array.from(legendColors.get(lbl) ?? []);
                const mixed = colors.length > 1;
                return (
                  <li key={lbl} className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      // Mixed: a conic split of the colours in use, not one
                      // misleading swatch.
                      style={
                        mixed
                          ? {
                              backgroundImage: `conic-gradient(${colors
                                .map(
                                  (c, i, all) =>
                                    `${c} ${(i / all.length) * 100}% ${((i + 1) / all.length) * 100}%`,
                                )
                                .join(", ")})`,
                            }
                          : { backgroundColor: colors[0] }
                      }
                      data-mixed={mixed ? "true" : undefined}
                      data-testid={`graph-legend-swatch-${lbl}`}
                      aria-hidden="true"
                    />
                    {lbl}{" "}
                    <span data-testid={`graph-legend-count-${lbl}`}>
                      {count}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {hover && (
        <div
          className="pointer-events-none absolute z-30 max-w-56 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
          style={(() => {
            const t = tooltipPos(
              hover.x,
              hover.y,
              containerRef.current,
              overlayInset,
            );
            return { left: t.left, top: t.top, maxWidth: t.width };
          })()}
          data-testid="graph-hover"
        >
          <div className="truncate font-medium">{hover.title}</div>
          {hover.sub && (
            <div className="truncate text-muted-foreground">{hover.sub}</div>
          )}
        </div>
      )}

      {!layoutReady && nodes.length > 0 && (
        <div
          className="absolute inset-0 z-20 flex items-center justify-center bg-card/60"
          data-testid="graph-loading-overlay"
        >
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
        </div>
      )}

      <InteractiveNvlWrapper
        ref={nvlRef}
        nodes={nvlNodes}
        rels={nvlRels}
        mouseEventCallbacks={mouseEventCallbacks}
        nvlCallbacks={nvlCallbacks}
        nvlOptions={nvlOptions}
      />
    </div>
  );
}

export const GraphChart = memo(GraphChartInner);
GraphChart.displayName = "GraphChart";
