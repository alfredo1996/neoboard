/**
 * GraphChart against the real `@neo4j-nvl/react` wrapper, with only the NVL
 * canvas class replaced (jsdom has no canvas): the layout NVL is built with,
 * and that switching it never builds a second instance (#2563).
 */
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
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
