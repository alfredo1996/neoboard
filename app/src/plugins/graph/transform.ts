/**
 * Graph chart data transform and validator.
 */

import {
  isGraphNode,
  isGraphPath,
  isGraphRelationship,
  type GraphNodeValue,
  type GraphPathValue,
  type GraphRelationshipValue,
} from "@neoboard/components/row-shapes";
import { toRecords, normalizeValue } from "../transforms/shared-utils";
import { randomId } from "@/lib/random-id";

/**
 * Matches an id that is a negative integer, in the stringified form ids reach
 * `addNode` in. Used to flag virtual nodes — nodes a query fabricated, which
 * exist only inside its result and therefore have no neighbours to expand
 * into (#1361).
 *
 * This is a HEURISTIC and there is no better signal available. Measured over
 * the wire against a live graph database and its procedure library (#1361 has
 * the versions): a fabricated node is indistinguishable from a stored one —
 * same class, same fields, same brand. The sign of the id is that library's
 * own collision-avoidance convention and the only thing that separates the two
 * at ANY layer, so detecting it in the connector would be no more certain.
 * `addNode` is the one funnel every node routes through, which is why the
 * check belongs here rather than per-shape.
 *
 * What it would misfire on: a connector that allocates genuinely negative node
 * ids. Nothing shipped does.
 *
 * `-0` is excluded on purpose: node id 0 is a real node, JS stringifies `-0`
 * as `"0"` anyway, and the virtual counter starts at -1.
 */
const SYNTHETIC_ID_PATTERN = /^-[1-9]\d*$/;

/**
 * The graph values of every cell, in document order, lists walked to any depth
 * (`collect()`, `nodes(p)`). An explicit stack, not recursion: a deeply nested
 * result must not overflow the call stack (#2788).
 */
export function* graphValues(
  records: Record<string, unknown>[],
): Generator<GraphNodeValue | GraphRelationshipValue | GraphPathValue> {
  for (const record of records) {
    const stack = Object.values(record).reverse();
    while (stack.length) {
      const value = stack.pop();
      if (Array.isArray(value)) {
        // One by one: spreading a long list into push() overflows too.
        for (let i = value.length - 1; i >= 0; i--) stack.push(value[i]);
      } else if (
        isGraphNode(value) ||
        isGraphRelationship(value) ||
        isGraphPath(value)
      ) {
        yield value;
      }
    }
  }
}

/**
 * Transform to graph format: `{ nodes, edges }`.
 *
 * Reads the SDK's `$type` tag and nothing else (#1925). A cell that merely
 * looks like a node — a JSON column holding `{labels, properties}` — is data,
 * and stays data.
 */
export function transformToGraphData(data: unknown): unknown {
  const records = toRecords(data);
  const nodesMap = new Map<string, Record<string, unknown>>();
  const edgesMap = new Map<string, Record<string, unknown>>();

  // Both take anything: a path's tag says nothing about its parts.
  function addNode(v: unknown) {
    if (!isGraphNode(v)) return;
    const id = String(v.elementId ?? v.identity ?? randomId());
    if (!nodesMap.has(id)) {
      const labels = v.labels ?? [];
      const rawProps = v.properties ?? {};
      // Properties keep their structure (#2349): the inspector renders a list
      // as items. Only the caption is flattened to text.
      const caption = (key: string) =>
        normalizeValue(rawProps[key]) ?? undefined;
      nodesMap.set(id, {
        id,
        label: caption("name") ?? caption("title") ?? labels[0] ?? id,
        labels,
        category: labels[0],
        properties: rawProps,
        synthetic: SYNTHETIC_ID_PATTERN.test(id),
      });
    }
  }

  function addEdge(v: unknown) {
    if (!isGraphRelationship(v)) return;
    // An unbound relationship carries none of the four endpoint keys (#1904).
    // There is nothing to draw it between, so it is skipped rather than
    // pointed at a node called "undefined".
    const source = v.startNodeElementId ?? v.start;
    const target = v.endNodeElementId ?? v.end;
    if (source === undefined || target === undefined) return;
    const edgeId = String(
      v.elementId ?? v.identity ?? `${source}-${v.type}-${target}`,
    );
    if (!edgesMap.has(edgeId)) {
      const rawProps = v.properties ?? {};
      edgesMap.set(edgeId, {
        id: edgeId,
        source: String(source),
        target: String(target),
        label: String(v.type),
        properties: rawProps,
      });
    }
  }

  function addPath(value: GraphPathValue) {
    for (const seg of value.segments ?? []) {
      addNode(seg.start);
      addEdge(seg.relationship);
      addNode(seg.end);
    }
    addNode(value.start);
    addNode(value.end);
  }

  for (const value of graphValues(records)) {
    if (isGraphNode(value)) addNode(value);
    else if (isGraphRelationship(value)) addEdge(value);
    else addPath(value);
  }

  return {
    nodes: Array.from(nodesMap.values()),
    edges: Array.from(edgesMap.values()),
  };
}

/**
 * Validates raw data shape for graph charts.
 * Returns null if valid or empty, error string if rows exist but contain no graph structures.
 */
export function validateGraphData(data: unknown): string | null {
  const records = toRecords(data);
  if (!records.length) return null;
  if (!graphValues(records).next().done) return null;
  return "Graph chart requires graph data. Your query returned rows, but none of their values is a node, a relationship or a path.";
}
