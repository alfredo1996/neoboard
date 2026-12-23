import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import type { GraphNode, GraphEdge } from "@/charts/types";
import { extendLabelOrder } from "@/charts/graph-labels";

export interface FetchNeighborsResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface UseGraphExplorationOptions {
  /** Starting nodes */
  initialNodes: GraphNode[];
  /** Starting edges */
  initialEdges: GraphEdge[];
  /** Async function to load neighbors for a node */
  fetchNeighbors: (node: GraphNode) => Promise<FetchNeighborsResult>;
  /** Maximum expansion depth (0 = initial only, 1 = one hop, etc.) */
  maxDepth?: number;
  /**
   * Identity of the query result behind initialNodes/initialEdges. When it
   * changes (a new query ran), the exploration re-seeds to the new graph and
   * drops stale expansions/selection. Keyed on this stable id rather than
   * array identity, which churns on every parent render. Undefined disables
   * re-seeding (preview mode) — the same condition the wrapper's stale-state
   * check uses.
   */
  resultId?: string;
  /**
   * Where another copy of the same result stands (its `snapshot`): this one
   * opens there, expansions and all, and Reset still returns to the query's
   * result. Read once, at mount (#2788).
   */
  restore?: ExplorationSnapshot;
}

/** What it takes to open the same graph elsewhere. */
export interface ExplorationSnapshot {
  /** The query's own result, which Reset returns to. */
  nodes: GraphNode[];
  edges: GraphEdge[];
  expansions: ReadonlyMap<string, ExpansionEntry>;
  labelOrder: readonly string[];
}

export interface UseGraphExplorationReturn {
  snapshot: ExplorationSnapshot;
  /** The labels in the order they first appeared: hand it to GraphChart so a
   *  label keeps its colour as the graph grows. */
  labelOrder: readonly string[];
  /** Current visible nodes (initial + all expansions) */
  nodes: GraphNode[];
  /** Current visible edges (initial + all expansions) */
  edges: GraphEdge[];
  /** Currently selected node IDs */
  selectedNodeIds: string[];
  /** ID of the node currently being expanded (loading), or null */
  expandingNodeId: string | null;
  /** IDs of nodes that have been successfully expanded */
  expandedNodeIds: string[];
  /** Selection handler — pass directly to GraphChart's onNodeSelect */
  onNodeSelect: (ids: string[]) => void;
  /** Expansion handler — pass directly to GraphChart's onExpandRequest.
   *  Rejects with fetchNeighbors' error, for the caller to show. */
  onExpandRequest: (node: GraphNode) => Promise<void>;
  /** Collapse a previously expanded node, removing its uniquely-added neighbors */
  collapse: (nodeId: string) => void;
  /** Reset to initial state, clearing all expansions and selection */
  reset: () => void;
  /** Whether a node can be expanded (not already expanded, within depth limit) */
  canExpand: (nodeId: string) => boolean;
  /** Whether a node has been expanded and can be collapsed */
  canCollapse: (nodeId: string) => boolean;
}

export interface ExpansionEntry {
  result: FetchNeighborsResult;
  sourceDepth: number;
}

// Keyed by relationship, not node pair, so parallel relationships survive
// (#2094). The fallback matches the graph transform's id for an id-less edge.
function edgeKey(e: GraphEdge): string {
  return e.id ?? `${e.source}-${e.label}-${e.target}`;
}

/**
 * Recompute the visible graph by merging initial data with all active expansions.
 * Only includes an expansion's results if the expanded node itself is reachable.
 * This naturally cascades: collapsing node A removes B (added by A),
 * which removes B's expansion results (if B was also expanded).
 */
function recomputeGraph(
  initialNodes: GraphNode[],
  initialEdges: GraphEdge[],
  expansions: Map<string, ExpansionEntry>,
): {
  nodes: GraphNode[];
  edges: GraphEdge[];
  depthMap: Map<string, number>;
  activeExpansionIds: Set<string>;
} {
  const nodeMap = new Map<string, GraphNode>();
  const depthMap = new Map<string, number>();
  const edgeSet = new Set<string>();
  const allEdges: GraphEdge[] = [];

  // Seed with initial data (depth 0)
  for (const n of initialNodes) {
    nodeMap.set(n.id, n);
    depthMap.set(n.id, 0);
  }
  for (const e of initialEdges) {
    const k = edgeKey(e);
    if (!edgeSet.has(k)) {
      edgeSet.add(k);
      allEdges.push(e);
    }
  }

  // Iterate until no new nodes/edges are added.
  // An expansion's results are only included if its source node is visible.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [nodeId, entry] of expansions) {
      if (!nodeMap.has(nodeId)) continue;

      const neighborDepth = entry.sourceDepth + 1;
      for (const n of entry.result.nodes) {
        if (!nodeMap.has(n.id)) {
          nodeMap.set(n.id, n);
          depthMap.set(n.id, neighborDepth);
          changed = true;
        } else {
          const existing = depthMap.get(n.id)!;
          if (neighborDepth < existing) {
            depthMap.set(n.id, neighborDepth);
          }
        }
      }
      for (const e of entry.result.edges) {
        const k = edgeKey(e);
        if (!edgeSet.has(k)) {
          edgeSet.add(k);
          allEdges.push(e);
          changed = true;
        }
      }
    }
  }

  // Only keep edges where both endpoints are visible
  const edges = allEdges.filter(
    (e) => nodeMap.has(e.source) && nodeMap.has(e.target),
  );

  // Active expansions = those whose source node is still visible
  const activeExpansionIds = new Set<string>();
  for (const nodeId of expansions.keys()) {
    if (nodeMap.has(nodeId)) {
      activeExpansionIds.add(nodeId);
    }
  }

  return {
    nodes: Array.from(nodeMap.values()),
    edges,
    depthMap,
    activeExpansionIds,
  };
}

/**
 * Graph state bundled into a single object so that recomputes — which always
 * touch nodes, edges, and expandedNodeIds together — trigger exactly one
 * React render instead of three. Selection and loading state stay separate
 * because they update independently of the graph structure.
 */
interface GraphState {
  nodes: GraphNode[];
  edges: GraphEdge[];
  expandedNodeIds: string[];
  labelOrder: readonly string[];
  /** What `snapshot` needs beside the order, copied out of the refs on each
   *  change: a later change here must not reach a graph opened from it. */
  source: Omit<ExplorationSnapshot, "labelOrder">;
}

export function useGraphExploration({
  initialNodes,
  initialEdges,
  fetchNeighbors,
  maxDepth,
  resultId,
  restore,
}: UseGraphExplorationOptions): UseGraphExplorationReturn {
  const [mounted] = useState(() => {
    const nodes = restore?.nodes ?? initialNodes;
    const edges = restore?.edges ?? initialEdges;
    const expansions = new Map(restore?.expansions);
    // With nothing expanded the query's arrays are shown as they are.
    const merged = expansions.size
      ? recomputeGraph(nodes, edges, expansions)
      : undefined;
    return {
      base: { nodes, edges },
      expansions,
      depthMap:
        merged?.depthMap ?? new Map(nodes.map((n) => [n.id, 0] as const)),
      state: {
        source: { nodes, edges, expansions: new Map(expansions) },
        nodes: merged?.nodes ?? nodes,
        edges: merged?.edges ?? edges,
        expandedNodeIds: Array.from(expansions.keys()),
        labelOrder: extendLabelOrder(
          restore?.labelOrder ?? [],
          merged?.nodes ?? nodes,
        ),
      },
    };
  });
  const [graphState, setGraphState] = useState<GraphState>(mounted.state);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [expandingNodeId, setExpandingNodeId] = useState<string | null>(null);

  const expansionsRef = useRef(mounted.expansions);
  const depthMapRef = useRef(mounted.depthMap);
  const expandingRef = useRef(false);
  const initialNodesRef = useRef(mounted.base.nodes);
  const initialEdgesRef = useRef(mounted.base.edges);
  const fetchNeighborsRef = useRef(fetchNeighbors);
  fetchNeighborsRef.current = fetchNeighbors;

  // canExpand takes an id, but the synthetic flag lives on the node — mirror
  // the current nodes into a ref so the callback can look it up without taking
  // graphState as a dependency and changing identity on every render.
  const nodesRef = useRef(graphState.nodes);
  nodesRef.current = graphState.nodes;

  /** Recompute visible graph from current expansions and update all state */
  const applyRecompute = useCallback(() => {
    const result = recomputeGraph(
      initialNodesRef.current,
      initialEdgesRef.current,
      expansionsRef.current,
    );

    depthMapRef.current = result.depthMap;
    const source = {
      nodes: initialNodesRef.current,
      edges: initialEdgesRef.current,
    };

    // Clean up orphaned expansions (source node no longer visible)
    for (const nodeId of expansionsRef.current.keys()) {
      if (!result.activeExpansionIds.has(nodeId)) {
        expansionsRef.current.delete(nodeId);
      }
    }

    // Single setState for nodes + edges + expandedNodeIds avoids extra
    // render cycles compared to separate setNodes/setEdges/setExpandedNodeIds
    // calls (React batches updates but bundling them is clearer and removes
    // any chance of a split render under legacy batching modes).
    setGraphState((prev) => ({
      nodes: result.nodes,
      edges: result.edges,
      expandedNodeIds: Array.from(result.activeExpansionIds),
      labelOrder: extendLabelOrder(prev.labelOrder, result.nodes),
      source: { ...source, expansions: new Map(expansionsRef.current) },
    }));

    // Prune selection to surviving nodes
    const surviving = new Set(result.nodes.map((n) => n.id));
    setSelectedNodeIds((prev) => {
      const filtered = prev.filter((id) => surviving.has(id));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, []);

  const onExpandRequest = useCallback(
    async (node: GraphNode) => {
      // A synthetic (APOC virtual) node has no rows behind it, so the neighbour
      // query would return an empty result the user cannot tell apart from
      // "no neighbours". Decline here rather than in the caller: this is the
      // one place every expansion routes through (#1361).
      if (node.synthetic) return;
      if (expansionsRef.current.has(node.id)) return;
      if (expandingRef.current) return;

      const depth = depthMapRef.current.get(node.id) ?? 0;
      if (maxDepth != null && depth >= maxDepth) return;

      expandingRef.current = true;
      setExpandingNodeId(node.id);
      try {
        const result = await fetchNeighborsRef.current(node);
        expansionsRef.current.set(node.id, {
          result,
          sourceDepth: depth,
        });
        applyRecompute();
      } finally {
        expandingRef.current = false;
        setExpandingNodeId(null);
      }
    },
    [maxDepth, applyRecompute],
  );

  const collapse = useCallback(
    (nodeId: string) => {
      if (!expansionsRef.current.has(nodeId)) return;
      expansionsRef.current.delete(nodeId);
      applyRecompute();
    },
    [applyRecompute],
  );

  const reset = useCallback(() => {
    expansionsRef.current.clear();
    depthMapRef.current.clear();
    for (const n of initialNodesRef.current) {
      depthMapRef.current.set(n.id, 0);
    }
    // The label order stays: what Reset leaves on screen keeps its colours.
    const source = {
      nodes: initialNodesRef.current,
      edges: initialEdgesRef.current,
      expansions: new Map<string, ExpansionEntry>(),
    };
    setGraphState((prev) => ({
      nodes: source.nodes,
      edges: source.edges,
      expandedNodeIds: [],
      labelOrder: prev.labelOrder,
      source,
    }));
    setSelectedNodeIds([]);
    setExpandingNodeId(null);
  }, []);

  // Re-seed when a new query result arrives. Without this, the initialNodes/
  // initialEdges captured at mount win forever and every expansion/reset
  // replays the stale first result. Keyed on resultId (a stable id) — not
  // array identity, which the parent recreates on every render and would loop
  // this back into a reset. undefined resultId disables re-seeding.
  const seededResultIdRef = useRef(resultId);
  useEffect(() => {
    if (resultId === undefined || resultId === seededResultIdRef.current) {
      return;
    }
    seededResultIdRef.current = resultId;
    initialNodesRef.current = initialNodes;
    initialEdgesRef.current = initialEdges;
    reset();
    // A new result is coloured as a fresh load of it would be.
    setGraphState((prev) => ({
      ...prev,
      labelOrder: extendLabelOrder([], initialNodes),
    }));
  }, [resultId, initialNodes, initialEdges, reset]);

  const canExpand = useCallback(
    (nodeId: string) => {
      // ponytail: linear scan — this runs once per context-menu open, not per
      // frame. Build an index if it ever runs per node per render.
      if (nodesRef.current.find((n) => n.id === nodeId)?.synthetic)
        return false;
      if (expansionsRef.current.has(nodeId)) return false;
      if (maxDepth == null) return true;
      const depth = depthMapRef.current.get(nodeId) ?? 0;
      return depth < maxDepth;
    },
    [maxDepth],
  );

  const canCollapse = useCallback((nodeId: string) => {
    return expansionsRef.current.has(nodeId);
  }, []);

  const snapshot = useMemo(
    (): ExplorationSnapshot => ({
      ...graphState.source,
      labelOrder: graphState.labelOrder,
    }),
    [graphState.source, graphState.labelOrder],
  );

  return {
    snapshot,
    labelOrder: graphState.labelOrder,
    nodes: graphState.nodes,
    edges: graphState.edges,
    selectedNodeIds,
    expandingNodeId,
    expandedNodeIds: graphState.expandedNodeIds,
    onNodeSelect: setSelectedNodeIds,
    onExpandRequest,
    collapse,
    reset,
    canExpand,
    canCollapse,
  };
}
