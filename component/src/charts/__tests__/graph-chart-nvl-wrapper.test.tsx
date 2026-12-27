/**
 * GraphChart against the real `@neo4j-nvl/react` wrapper, with only the NVL
 * canvas class replaced (jsdom has no canvas): the layout NVL is built with,
 * and that switching it never builds a second instance (#2563).
 */
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { layout } from "@neo4j-nvl/layout-workers/lib/hierarchical-layout/dagre-layout-impl.js";
import { GraphChart } from "../graph-chart";

const nvl = vi.hoisted(() => ({
  built: [] as Array<Record<string, unknown>>,
  setLayout: vi.fn(),
}));

vi.mock("@neo4j-nvl/base", () => {
  class NVL {
    constructor(...args: unknown[]) {
      nvl.built.push(args[3] as Record<string, unknown>);
    }
    setLayout(layout: string) {
      nvl.setLayout(layout);
    }
    // No container: the wrapper then attaches no interaction handlers.
    getContainer() {
      return null;
    }
    addAndUpdateElementsInGraph() {}
    removeRelationshipsWithIds() {}
    removeNodesWithIds() {}
    destroy() {}
  }
  return { default: NVL, NVL };
});

const nodes = [{ id: "1" }, { id: "2" }];
const edges = [{ source: "1", target: "2" }];

describe("GraphChart on NVL's React wrapper", () => {
  afterEach(cleanup);

  it("builds NVL once with its layout, and switches layouts on that instance", () => {
    const { rerender } = render(<GraphChart nodes={nodes} edges={edges} />);
    expect(nvl.built).toHaveLength(1);
    expect(nvl.built[0]).toMatchObject({ layout: "d3Force" });

    // A render that changes something else leaves the layout alone.
    nvl.setLayout.mockClear();
    rerender(<GraphChart nodes={nodes} edges={edges} showLabels={false} />);
    expect(nvl.setLayout).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Graph layout"), {
      target: { value: "circular" },
    });
    expect(nvl.setLayout.mock.calls).toEqual([["circular"]]);
    expect(nvl.built).toHaveLength(1);
  });
});

// The root package.json overrides `@dagrejs/dagre` to 1.1.8: the 3.x that NVL 2
// asks for keeps the last of equally good orders, so siblings came out reversed
// (#2563). Drop the override once these pass without it. Not below 1.1.4 either:
// 1.1.0 throws on the empty graph NVL lays out as it starts, and draws nothing.
describe("NVL's hierarchical layout", () => {
  const place = (ids: string[], rels: { from: string; to: string }[]) => {
    const byId = Object.fromEntries(ids.map((id) => [id, { id }]));
    return layout(
      ids.map((id) => ({ id, size: 25 })),
      byId,
      byId,
      rels.map((rel) => ({ id: rel.to, ...rel })),
      "down",
      "bin",
      1,
      undefined,
    ).positions as Record<string, { x: number }>;
  };

  it("lays out an empty graph", () => {
    expect(place([], [])).toEqual({});
  });

  it("keeps the siblings of a tree in the query's order", () => {
    const children = ["a", "b", "c"];
    const at = place(
      ["ceo", ...children],
      children.map((to) => ({ from: "ceo", to })),
    );
    expect([...children].sort((l, r) => at[l].x - at[r].x)).toEqual(children);
  });
});
