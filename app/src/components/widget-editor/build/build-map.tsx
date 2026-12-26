"use client";

import { Fragment, useMemo, useState } from "react";
import type { BuilderPath, PathStep } from "@neoboard/connection";
import { Button } from "@neoboard/components";
import { GraphChart } from "@/components/lazy-graph-chart";
import {
  MAX_FOLLOWED,
  entitiesOf,
  follow,
  pathHighlight,
  startPath,
  stepForEdge,
  type ModelEdge,
  type OptionsAnswer,
} from "@/lib/query-builder/build-state";
import { Choice } from "./choice";

export interface MapGraph {
  nodes: Array<{
    id: string;
    label: string;
    labels: string[];
    x?: number;
    y?: number;
  }>;
  edges: ModelEdge[];
}

export interface BuildMapProps {
  readonly graph: MapGraph;
  readonly path: BuilderPath | null;
  /** What the connector offers from the end of the path; absent while it loads. */
  readonly options: OptionsAnswer | undefined;
  readonly onPath: (path: BuilderPath | null) => void;
  /** What an empty map says: loading and failing are not an empty Model. */
  readonly emptyNote?: string;
}

const offerKey = (o: PathStep) =>
  JSON.stringify([o.relationship, o.direction, o.entity]);

const arrow = (s: PathStep) => (s.direction === "in" ? "←" : "→");

/**
 * The Model drawn as a graph to click (#2664): an entity starts the path, a
 * relationship follows it, up to three in a row. The same path is a row of
 * chips and two labelled lists, so it can be picked without the canvas.
 */
export function BuildMap({
  graph,
  path,
  options,
  onPath: setPath,
  emptyNote = "This connection's Model has no entities to build from.",
}: BuildMapProps) {
  // The offer picked in "Then follow", by what it follows; "" for none.
  const [pending, setPending] = useState("");
  const labelOfNode = useMemo(
    () => new Map(graph.nodes.map((n) => [n.id, n.labels[0]])),
    [graph.nodes],
  );
  const labelOfRel = useMemo(
    () => new Map(graph.edges.map((e) => [e.relationship, e.label])),
    [graph.edges],
  );
  // A new path has other offers: a half-made pick does not carry over.
  const onPath = (next: BuilderPath | null) => {
    setPending("");
    setPath(next);
  };
  const entity = (id: string) => labelOfNode.get(id) ?? id;
  const rel = (key: string) => labelOfRel.get(key) ?? key;

  const highlight = useMemo(() => pathHighlight(path), [path]);
  const last = path ? entitiesOf(path).at(-1) : undefined;
  const offers = options?.follow ?? [];
  const canFollow = !!path && path.steps.length < MAX_FOLLOWED;
  const starts = (
    options?.entities ??
    graph.nodes.map((n) => ({ entity: n.id, displayName: n.labels[0] }))
  ).map((e) => ({ value: e.entity, label: e.displayName || e.entity }));

  const onNodeSelect = (ids: string[]) => {
    // An empty list is a click on the one ringed entity again: nothing to do.
    if (ids.length === 1) onPath(startPath(ids[0]));
  };
  const onRelationshipClick = ({ edge }: { edge: { id?: string } }) => {
    if (!path || !last || !canFollow) return;
    const found = graph.edges.find((e) => e.id === edge.id);
    const step = found && stepForEdge(found, last, offers);
    if (step) onPath(follow(path, step));
  };

  const followNow = () => {
    const offer = offers.find((o) => offerKey(o) === pending);
    if (!path || !offer) return;
    onPath(
      follow(path, {
        relationship: offer.relationship,
        direction: offer.direction,
        entity: offer.entity,
      }),
    );
  };

  const hint = path
    ? "Click a relationship to follow it, or another entity to start over. Up to three in a row."
    : "Click what the chart is about, then the relationship to follow. Up to three in a row.";

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-lg border bg-card">
      <p className="px-4 pt-3 text-sm text-muted-foreground">{hint}</p>
      <div className="relative min-h-[260px] flex-1" data-testid="build-map">
        {graph.nodes.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{emptyNote}</p>
        ) : (
          <GraphChart
            nodes={graph.nodes}
            edges={graph.edges}
            fixedPositions
            autoFit
            showNodeCount={false}
            nodeSize="large"
            showLegend={false}
            // Several relationships can join the same two entities: their
            // names are the thing to read, so they are drawn large.
            relationshipCaptionSize={3.5}
            showRelationshipLabels
            selectedNodeIds={highlight.nodeIds}
            selectedRelationshipIds={highlight.edgeIds}
            onNodeSelect={onNodeSelect}
            onRelationshipClick={onRelationshipClick}
          />
        )}
      </div>
      <div className="space-y-2 border-t px-4 py-3">
        {path && (
          <ol
            aria-label="Path"
            className="flex flex-wrap items-center gap-1.5 text-sm"
          >
            <li className="font-medium">Path</li>
            <Chip>{entity(path.start)}</Chip>
            {path.steps.map((s, i) => (
              <Fragment key={`${s.relationship}-${i}`}>
                <li aria-hidden>{arrow(s)}</li>
                <Chip>{rel(s.relationship)}</Chip>
                <li aria-hidden>{arrow(s)}</li>
                <Chip>{entity(s.entity)}</Chip>
              </Fragment>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">Start</span>
          <Choice
            label="Start entity"
            className="w-44"
            value={path?.start ?? ""}
            placeholder="Choose an entity"
            options={starts}
            onChange={(v) => onPath(startPath(v))}
          />
          {canFollow && offers.length > 0 && (
            <>
              <span>then</span>
              <Choice
                label="Then follow"
                className="w-64"
                value={pending}
                placeholder="A relationship"
                options={offers.map((o) => ({
                  value: offerKey(o),
                  label: `${arrow(o)} ${o.displayName || rel(o.relationship)} ${arrow(o)} ${o.entityDisplayName || entity(o.entity)}`,
                }))}
                onChange={setPending}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!offers.some((o) => offerKey(o) === pending)}
                onClick={followNow}
              >
                + Follow
              </Button>
            </>
          )}
          {path && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto text-muted-foreground"
              onClick={() => onPath(null)}
            >
              Clear
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Chip({ children }: Readonly<{ children: string }>) {
  return (
    <li className="rounded-md border bg-background px-2 py-0.5">{children}</li>
  );
}
