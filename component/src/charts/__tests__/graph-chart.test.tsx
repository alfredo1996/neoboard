/**
 * GraphChart tests — NVL-based implementation.
 *
 * NVL uses WebGL/Canvas which does not work in jsdom.
 * We mock @neo4j-nvl/react and test the wrapper logic:
 *   - Empty state rendering
 *   - Node/edge mapping passed to NVL
 *   - Click callback wiring
 *   - Layout mapping
 */
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GraphChart, type GraphLayout } from "../graph-chart";
import { describeGraphNode } from "../graph-labels";
import { HASTINGS_LIGHT, HASTINGS_DARK } from "../theme";
import type {
  Node as NvlNode,
  Relationship as NvlRelationship,
} from "@neo4j-nvl/base";

/** Capture the last set of props passed to InteractiveNvlWrapper */
let capturedProps: Record<string, unknown> = {};

/** NVL 2 takes the layout in `nvlOptions`, not as a wrapper prop (#2563). */
const passedLayout = () =>
  (capturedProps.nvlOptions as { layout?: string }).layout;

vi.mock("@neo4j-nvl/react", () => ({
  InteractiveNvlWrapper: vi.fn((props: Record<string, unknown>) => {
    capturedProps = props;
    return <div data-testid="nvl-wrapper" />;
  }),
}));

const sampleNodes = [
  { id: "1", label: "Alice", value: 30 },
  { id: "2", label: "Bob", value: 20 },
  { id: "3", label: "Charlie", value: 40 },
];

const sampleEdges = [
  { source: "1", target: "2", label: "knows" },
  { source: "2", target: "3", label: "works_with" },
];

describe("GraphChart", () => {
  beforeEach(() => {
    capturedProps = {};
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  // --- Empty state ---

  it("shows 'No graph data' message when nodes array is empty", () => {
    render(<GraphChart nodes={[]} edges={[]} />);
    expect(screen.getByText("No graph data")).toBeInTheDocument();
    expect(screen.queryByTestId("nvl-wrapper")).not.toBeInTheDocument();
  });

  it("empty state reads like the other charts: regular weight, no tint (#2704)", () => {
    const { container } = render(<GraphChart nodes={[]} edges={[]} />);
    expect(screen.getByText("No graph data")).not.toHaveClass("font-medium");
    expect((container.firstChild as HTMLElement).className).not.toMatch(
      /bg-muted/,
    );
  });

  it("loading overlay is the same mask as the other charts, no blur (#2704)", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    expect(screen.getByTestId("graph-loading-overlay").className).not.toMatch(
      /backdrop-blur/,
    );
  });

  it("empty state tells the user what to return, without naming a connector (#1895)", () => {
    // The exact copy is the assertion: it names a data shape, not a connector.
    const { container } = render(<GraphChart nodes={[]} edges={[]} />);
    expect(container).toHaveTextContent(
      "Query must return nodes and relationships. Return the graph elements themselves, not only their properties.",
    );
  });

  // --- NVL rendering ---

  it("renders NVL wrapper when nodes are present", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    expect(screen.getByTestId("nvl-wrapper")).toBeInTheDocument();
  });

  it("maps GraphNodes to NVL nodes with caption from label", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes).toHaveLength(3);
    expect(nvlNodes[0].id).toBe("1");
    expect(nvlNodes[0].caption).toBe("Alice");
  });

  it("maps GraphEdges to NVL relationships with from/to", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    const nvlRels = capturedProps.rels as NvlRelationship[];
    expect(nvlRels).toHaveLength(2);
    expect(nvlRels[0].from).toBe("1");
    expect(nvlRels[0].to).toBe("2");
  });

  it("generates stable IDs for NVL relationships", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    const nvlRels = capturedProps.rels as NvlRelationship[];
    expect(nvlRels[0].id).toMatch(/rel-1-2/);
    expect(nvlRels[1].id).toMatch(/rel-2-3/);
  });

  it("maps edge label to NVL relationship caption and type", () => {
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        showRelationshipLabels
      />,
    );
    const nvlRels = capturedProps.rels as NvlRelationship[];
    expect(nvlRels[0].caption).toBe("knows");
    expect(nvlRels[0].type).toBe("knows");
  });

  it("gives uncolored edges an explicit mid-grey in dark mode (#1154)", () => {
    document.documentElement.classList.add("dark");
    try {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      const nvlRels = capturedProps.rels as NvlRelationship[];
      // NVL's default relationship grey nearly vanishes on the dark canvas.
      expect(nvlRels[0].color).toBe("#6a7180");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("normalizes explicit edge colors to hex for NVL (#1157)", () => {
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={[
          { source: "1", target: "2", label: "x", color: "hsl(0, 100%, 50%)" },
        ]}
      />,
    );
    const nvlRels = capturedProps.rels as NvlRelationship[];
    expect(nvlRels[0].color).toBe("#ff0000");
  });

  // --- Layout mapping ---

  // "force" is NVL's CPU d3Force, not its WebGL forceDirected: for graphs of
  // up to 100 nodes forceDirected steps its GPU physics in a blocking loop of
  // 256x256 readPixels, which froze the page for ~8 s on software GL (#1777).
  it("uses d3Force layout by default", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    expect(passedLayout()).toBe("d3Force");
  });

  it("maps 'force' layout to 'd3Force' (#1777)", () => {
    render(
      <GraphChart nodes={sampleNodes} edges={sampleEdges} layout="force" />,
    );
    expect(passedLayout()).toBe("d3Force");
  });

  // No size split: above NVL's 100-node blocking-loop gate, d3Force still did
  // less main-thread work than forceDirected on hardware GL (#1777).
  it("keeps d3Force for graphs over 100 nodes (#1777)", () => {
    const many = Array.from({ length: 150 }, (_, i) => ({
      id: String(i),
      label: `N${i}`,
    }));
    render(<GraphChart nodes={many} edges={[]} layout="force" />);
    expect(passedLayout()).toBe("d3Force");
  });

  it("maps 'circular' layout to 'circular'", () => {
    render(
      <GraphChart nodes={sampleNodes} edges={sampleEdges} layout="circular" />,
    );
    expect(passedLayout()).toBe("circular");
  });

  it("seeds layout state from initialLayout prop", () => {
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        layout="force"
        initialLayout="circular"
      />,
    );
    expect(passedLayout()).toBe("circular");
  });

  it("fires onLayoutChange when layout is changed", async () => {
    const onLayoutChange = vi.fn();
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        onLayoutChange={onLayoutChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("Graph layout"), {
      target: { value: "circular" },
    });
    expect(onLayoutChange).toHaveBeenCalledWith("circular");
  });

  // --- Labels ---

  it("includes caption on nodes when showLabels is true (default)", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} showLabels />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].caption).toBe("Alice");
  });

  it("omits caption on nodes when showLabels is false", () => {
    render(
      <GraphChart nodes={sampleNodes} edges={sampleEdges} showLabels={false} />,
    );
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].caption).toBeUndefined();
  });

  // --- Selection ---

  it("marks nodes in selectedNodeIds as selected on the NVL node", () => {
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        selectedNodeIds={["2"]}
      />,
    );
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes.find((n) => n.id === "1")?.selected).toBe(false);
    expect(nvlNodes.find((n) => n.id === "2")?.selected).toBe(true);
    expect(nvlNodes.find((n) => n.id === "3")?.selected).toBe(false);
  });

  it("leaves nodes unselected when selectedNodeIds is omitted", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes.every((n) => n.selected === false)).toBe(true);
  });

  it("reflects an updated selectedNodeIds prop on the NVL nodes", () => {
    const { rerender } = render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        selectedNodeIds={["1"]}
      />,
    );
    expect(
      (capturedProps.nodes as NvlNode[]).find((n) => n.id === "1")?.selected,
    ).toBe(true);
    rerender(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        selectedNodeIds={["3"]}
      />,
    );
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes.find((n) => n.id === "1")?.selected).toBe(false);
    expect(nvlNodes.find((n) => n.id === "3")?.selected).toBe(true);
  });

  // --- Node color ---

  it("passes explicit node color to NVL node", () => {
    const coloredNodes = [{ id: "1", label: "Red", color: "#ff0000" }];
    render(<GraphChart nodes={coloredNodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].color).toBe("#ff0000");
  });

  it("assigns palette colors to nodes based on their labels", () => {
    const mixedNodes = [
      { id: "p1", labels: ["Person"], properties: { name: "Alice" } },
      { id: "m1", labels: ["Movie"], properties: { title: "Inception" } },
    ];
    render(<GraphChart nodes={mixedNodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    const personColor = nvlNodes.find((n) => n.id === "p1")?.color;
    const movieColor = nvlNodes.find((n) => n.id === "m1")?.color;
    // Both should have a color assigned
    expect(personColor).toBeTruthy();
    expect(movieColor).toBeTruthy();
    // Different labels get different colors
    expect(personColor).not.toBe(movieColor);
  });

  it("assigns the same color to nodes sharing the same label", () => {
    const nodes = [
      { id: "p1", labels: ["Person"], properties: { name: "Alice" } },
      { id: "p2", labels: ["Person"], properties: { name: "Bob" } },
    ];
    render(<GraphChart nodes={nodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].color).toBe(nvlNodes[1].color);
  });

  it("uses the last label to determine color when a node has multiple labels", () => {
    const nodes = [
      { id: "a1", labels: ["Actor", "Person"], properties: { name: "Keanu" } },
      { id: "p1", labels: ["Person"], properties: { name: "Bob" } },
    ];
    render(<GraphChart nodes={nodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    const actorPersonColor = nvlNodes.find((n) => n.id === "a1")?.color;
    const personOnlyColor = nvlNodes.find((n) => n.id === "p1")?.color;
    // "Actor|Person" node uses "Person" (last label) — same color as a plain Person
    expect(actorPersonColor).toBe(personOnlyColor);
  });

  it("explicit node.color takes precedence over label-derived color", () => {
    const nodes = [
      {
        id: "p1",
        labels: ["Person"],
        properties: { name: "Alice" },
        color: "#custom",
      },
    ];
    render(<GraphChart nodes={nodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].color).toBe("#custom");
  });

  // --- Node size ---

  it("maps node value to NVL node size within [20, 60] range", () => {
    const smallNodes = [{ id: "1", label: "Tiny", value: 5 }];
    const largeNodes = [{ id: "2", label: "Huge", value: 9999 }];
    render(<GraphChart nodes={smallNodes} edges={[]} />);
    const smallNvlNodes = capturedProps.nodes as NvlNode[];
    expect(smallNvlNodes[0].size).toBe(20);

    cleanup();
    render(<GraphChart nodes={largeNodes} edges={[]} />);
    const largeNvlNodes = capturedProps.nodes as NvlNode[];
    expect(largeNvlNodes[0].size).toBe(60);
  });

  // --- Pinned nodes ---

  it("maps fixed=true to NVL pinned=true", () => {
    const pinnedNodes = [
      { id: "1", label: "Fixed", fixed: true, x: 100, y: 200 },
    ];
    render(<GraphChart nodes={pinnedNodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].pinned).toBe(true);
    expect(nvlNodes[0].x).toBe(100);
    expect(nvlNodes[0].y).toBe(200);
  });

  // --- Click events ---

  it("wires onNodeClick to toggle node selection", () => {
    const onNodeSelect = vi.fn();
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        onNodeSelect={onNodeSelect}
      />,
    );
    const callbacks = capturedProps.mouseEventCallbacks as {
      onNodeClick?: (node: { id: string }) => void;
    };
    callbacks.onNodeClick?.({ id: "1" });
    expect(onNodeSelect).toHaveBeenCalledWith(["1"]);
  });

  it("deselects node if already selected", () => {
    const onNodeSelect = vi.fn();
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        selectedNodeIds={["1"]}
        onNodeSelect={onNodeSelect}
      />,
    );
    const callbacks = capturedProps.mouseEventCallbacks as {
      onNodeClick?: (node: { id: string }) => void;
    };
    callbacks.onNodeClick?.({ id: "1" });
    expect(onNodeSelect).toHaveBeenCalledWith([]);
  });

  it("does not call onNodeSelect when no handler provided", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    const callbacks = capturedProps.mouseEventCallbacks as {
      onNodeClick?: (node: { id: string }) => void;
    };
    // Should not throw when called without handler
    expect(() => callbacks.onNodeClick?.({ id: "1" })).not.toThrow();
  });

  // --- Modifier-aware selection (#1191) ---
  //
  // NVL hands `onNodeClick` three arguments: (node, hitElements, event), where
  // `event` is a DOM MouseEvent (see ClickInteractionCallbacks in
  // @neo4j-nvl/interaction-handlers). A plain click must REPLACE the selection
  // so the single-node property inspector stays reachable; Cmd/Ctrl (and Shift,
  // which has no competing meaning — box/lasso select is not wired up here)
  // toggle into a multi-selection.

  describe("modifier-aware node selection (#1191)", () => {
    type ClickCallback = (
      node: { id: string },
      hitElements: unknown,
      event: Partial<MouseEvent>,
    ) => void;

    /** Render with a controlled selection and return a click driver. */
    function setup(selectedNodeIds: string[]) {
      const onNodeSelect = vi.fn();
      render(
        <GraphChart
          nodes={sampleNodes}
          edges={sampleEdges}
          selectedNodeIds={selectedNodeIds}
          onNodeSelect={onNodeSelect}
        />,
      );
      const onNodeClick = (
        capturedProps.mouseEventCallbacks as { onNodeClick?: ClickCallback }
      ).onNodeClick;
      return {
        onNodeSelect,
        click: (id: string, modifiers: Partial<MouseEvent> = {}) =>
          onNodeClick?.({ id }, undefined, {
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            ...modifiers,
          }),
      };
    }

    it("plain click REPLACES a multi-selection with just the clicked node", () => {
      // The core bug: this used to produce ["1", "3", "2"].
      const { onNodeSelect, click } = setup(["1", "3"]);
      click("2");
      expect(onNodeSelect).toHaveBeenCalledWith(["2"]);
    });

    it("plain click on the sole selected node deselects it", () => {
      const { onNodeSelect, click } = setup(["1"]);
      click("1");
      expect(onNodeSelect).toHaveBeenCalledWith([]);
    });

    it("plain click on a selected node that is not the sole selection narrows to it", () => {
      // Only the *sole* selection round-trips to empty; otherwise the user is
      // narrowing a multi-selection down to the node they clicked.
      const { onNodeSelect, click } = setup(["1", "2"]);
      click("1");
      expect(onNodeSelect).toHaveBeenCalledWith(["1"]);
    });

    it("plain click on an unselected node with nothing selected selects only it", () => {
      const { onNodeSelect, click } = setup([]);
      click("2");
      expect(onNodeSelect).toHaveBeenCalledWith(["2"]);
    });

    it("Cmd+click adds a node to the selection", () => {
      const { onNodeSelect, click } = setup(["1"]);
      click("2", { metaKey: true });
      expect(onNodeSelect).toHaveBeenCalledWith(["1", "2"]);
    });

    it("Ctrl+click adds a node to the selection (Windows/Linux)", () => {
      const { onNodeSelect, click } = setup(["1"]);
      click("2", { ctrlKey: true });
      expect(onNodeSelect).toHaveBeenCalledWith(["1", "2"]);
    });

    it("Cmd+click on a selected node removes it from the selection", () => {
      const { onNodeSelect, click } = setup(["1", "2"]);
      click("1", { metaKey: true });
      expect(onNodeSelect).toHaveBeenCalledWith(["2"]);
    });

    it("Ctrl+click on a selected node removes it from the selection", () => {
      const { onNodeSelect, click } = setup(["1", "2"]);
      click("2", { ctrlKey: true });
      expect(onNodeSelect).toHaveBeenCalledWith(["1"]);
    });

    it("Shift+click also toggles (accepted alongside Cmd/Ctrl)", () => {
      const { onNodeSelect, click } = setup(["1"]);
      click("2", { shiftKey: true });
      expect(onNodeSelect).toHaveBeenCalledWith(["1", "2"]);
    });

    it("Shift+click on a selected node removes it from the selection", () => {
      const { onNodeSelect, click } = setup(["1", "2"]);
      click("1", { shiftKey: true });
      expect(onNodeSelect).toHaveBeenCalledWith(["2"]);
    });

    it("plain click always yields exactly one id, keeping the single-node inspector reachable", () => {
      // The inspector in graph-exploration-wrapper opens only for
      // `ids.length === 1`; walking a graph node by node must never exceed it.
      const { onNodeSelect, click } = setup(["1", "2", "3"]);
      click("3");
      const ids = onNodeSelect.mock.calls[0][0] as string[];
      expect(ids).toEqual(["3"]);
    });
  });

  // --- className ---

  it("applies custom className to wrapper when data is present", () => {
    const { container } = render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        className="my-graph"
      />,
    );
    expect(container.firstChild).toHaveClass("my-graph");
  });

  it("applies custom className to wrapper when showing empty state", () => {
    const { container } = render(
      <GraphChart nodes={[]} edges={[]} className="my-empty-graph" />,
    );
    expect(container.firstChild).toHaveClass("my-empty-graph");
  });

  // --- Label property selector ---

  const labeledNodes = [
    {
      id: "p1",
      label: "Tom Hanks",
      labels: ["Person"],
      properties: { name: "Tom Hanks", born: 1956 },
    },
    {
      id: "p2",
      label: "Keanu Reeves",
      labels: ["Person"],
      properties: { name: "Keanu Reeves", born: 1964 },
    },
    {
      id: "m1",
      label: "The Matrix",
      labels: ["Movie"],
      properties: {
        title: "The Matrix",
        released: 1999,
        tagline: "Welcome to the Real World",
      },
    },
  ];
  const labeledEdges = [{ source: "p2", target: "m1", label: "ACTED_IN" }];

  it("shows label settings button when nodes have labels", () => {
    render(<GraphChart nodes={labeledNodes} edges={labeledEdges} />);
    expect(screen.getByTestId("label-settings-button")).toBeInTheDocument();
  });

  it("does not show label settings button when nodes have no labels", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    expect(
      screen.queryByTestId("label-settings-button"),
    ).not.toBeInTheDocument();
  });

  it("opens label settings panel when button is clicked", async () => {
    render(<GraphChart nodes={labeledNodes} edges={labeledEdges} />);
    fireEvent.click(screen.getByTestId("label-settings-button"));
    await waitFor(() => {
      expect(screen.getByTestId("label-settings-panel")).toBeInTheDocument();
    });
  });

  it("shows a caption selector for each Neo4j label", async () => {
    render(<GraphChart nodes={labeledNodes} edges={labeledEdges} />);
    fireEvent.click(screen.getByTestId("label-settings-button"));
    await waitFor(() => {
      expect(screen.getByTestId("caption-select-Person")).toBeInTheDocument();
      expect(screen.getByTestId("caption-select-Movie")).toBeInTheDocument();
    });
  });

  it("gives the caption selector the field fill (#2383)", async () => {
    render(<GraphChart nodes={labeledNodes} edges={labeledEdges} />);
    fireEvent.click(screen.getByTestId("label-settings-button"));
    await waitFor(() => {
      expect(screen.getByTestId("caption-select-Person")).toHaveClass(
        "bg-field",
        "border-input",
      );
    });
  });

  it("lists property keys as options in the caption selector", async () => {
    render(<GraphChart nodes={labeledNodes} edges={labeledEdges} />);
    fireEvent.click(screen.getByTestId("label-settings-button"));
    await waitFor(() => {
      const personSelect = screen.getByTestId(
        "caption-select-Person",
      ) as HTMLSelectElement;
      const options = Array.from(personSelect.options).map((o) => o.value);
      expect(options).toContain("name");
      expect(options).toContain("born");
    });
  });

  it("defaults caption to 'name' for Person and 'title' for Movie", () => {
    render(<GraphChart nodes={labeledNodes} edges={labeledEdges} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    const personNode = nvlNodes.find((n) => n.id === "p1");
    const movieNode = nvlNodes.find((n) => n.id === "m1");
    expect(personNode?.caption).toBe("Tom Hanks");
    expect(movieNode?.caption).toBe("The Matrix");
  });

  it("updates node captions when caption property is changed", async () => {
    render(<GraphChart nodes={labeledNodes} edges={labeledEdges} />);
    fireEvent.click(screen.getByTestId("label-settings-button"));
    await waitFor(() => {
      expect(screen.getByTestId("caption-select-Person")).toBeInTheDocument();
    });
    // Change Person caption to 'born'
    fireEvent.change(screen.getByTestId("caption-select-Person"), {
      target: { value: "born" },
    });
    // Check that NVL nodes now show born year for Person nodes
    const nvlNodes = capturedProps.nodes as NvlNode[];
    const personNode = nvlNodes.find((n) => n.id === "p1");
    expect(personNode?.caption).toBe("1956");
  });

  it("reports the default captions it picked, so a parent can match the canvas (#2515)", async () => {
    const onCaptionMapChange = vi.fn();
    render(
      <GraphChart
        nodes={labeledNodes}
        edges={labeledEdges}
        onCaptionMapChange={onCaptionMapChange}
      />,
    );
    await waitFor(() =>
      expect(onCaptionMapChange).toHaveBeenCalledWith(
        expect.objectContaining({ Person: "name", Movie: "title" }),
      ),
    );
  });

  it("fires onCaptionMapChange when caption property is changed", async () => {
    const onCaptionMapChange = vi.fn();
    render(
      <GraphChart
        nodes={labeledNodes}
        edges={labeledEdges}
        onCaptionMapChange={onCaptionMapChange}
      />,
    );
    fireEvent.click(screen.getByTestId("label-settings-button"));
    await waitFor(() => {
      expect(screen.getByTestId("caption-select-Person")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByTestId("caption-select-Person"), {
      target: { value: "born" },
    });
    expect(onCaptionMapChange).toHaveBeenCalledWith(
      expect.objectContaining({ Person: "born" }),
    );
  });

  it("seeds captionMap from initialCaptionMap prop", () => {
    render(
      <GraphChart
        nodes={labeledNodes}
        edges={labeledEdges}
        initialCaptionMap={{ Person: "born", Movie: "title" }}
      />,
    );
    const nvlNodes = capturedProps.nodes as NvlNode[];
    const personNode = nvlNodes.find((n) => n.id === "p1");
    // Should use 'born' (1956) instead of default 'name'
    expect(personNode?.caption).toBe("1956");
  });

  it("resolves caption from properties even without label settings interaction", () => {
    // Nodes with labels + properties should auto-resolve via default captionMap
    const nodesWithProps = [
      {
        id: "x1",
        labels: ["City"],
        properties: { name: "Berlin", population: 3600000 },
      },
    ];
    render(<GraphChart nodes={nodesWithProps} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].caption).toBe("Berlin");
  });

  it("falls back to node.label when no captionMap match", () => {
    // Nodes without labels array use the fallback label field
    const fallbackNodes = [{ id: "z1", label: "Fallback Label" }];
    render(<GraphChart nodes={fallbackNodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].caption).toBe("Fallback Label");
  });

  // --- New options ---

  it("scales node size down when nodeSize is small", () => {
    const sizedNodes = [{ id: "1", label: "A", value: 40 }];
    render(<GraphChart nodes={sizedNodes} edges={[]} nodeSize="small" />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    // small scale = 0.6 → 40 * 0.6 = 24
    expect(nvlNodes[0].size).toBe(24);
  });

  it("keeps default scale when nodeSize is medium", () => {
    const sizedNodes = [{ id: "1", label: "A", value: 40 }];
    render(<GraphChart nodes={sizedNodes} edges={[]} nodeSize="medium" />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    // medium scale = 1.0 → 40 * 1.0 = 40
    expect(nvlNodes[0].size).toBe(40);
  });

  it("scales node size up when nodeSize is large", () => {
    const sizedNodes = [{ id: "1", label: "A", value: 40 }];
    render(<GraphChart nodes={sizedNodes} edges={[]} nodeSize="large" />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    // large scale = 1.6 → 40 * 1.6 = 64
    expect(nvlNodes[0].size).toBe(64);
  });

  it("includes relationship caption when showRelationshipLabels is true (default)", () => {
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        showRelationshipLabels
      />,
    );
    const nvlRels = capturedProps.rels as NvlRelationship[];
    expect(nvlRels[0].caption).toBe("knows");
  });

  it("omits relationship caption when showRelationshipLabels is false", () => {
    render(
      <GraphChart
        nodes={sampleNodes}
        edges={sampleEdges}
        showRelationshipLabels={false}
      />,
    );
    const nvlRels = capturedProps.rels as NvlRelationship[];
    expect(nvlRels[0].caption).toBeUndefined();
  });

  it("sends NVL no useStaticLayout option (#1472)", () => {
    // The old `physics` prop mapped to `useStaticLayout`, which does not exist
    // anywhere in @neo4j-nvl — the toggle it backed never changed a frame, so
    // both the option and the prop were removed. This guards the plumbing from
    // coming back.
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    const opts = capturedProps.nvlOptions as Record<string, unknown>;
    expect("useStaticLayout" in opts).toBe(false);
  });

  // --- Caption rendering for normalized values ---
  // Since PR #92, Neo4j temporal types are normalized at the parser boundary.
  // The component receives plain JS numbers and Date objects.

  it("renders a number property as a numeric string in node caption", () => {
    const nodes = [
      {
        id: "i1",
        labels: ["Item"],
        properties: { count: 42 },
      },
    ];
    render(<GraphChart nodes={nodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].caption).toBe("42");
  });

  it("renders a large number property correctly", () => {
    const nodes = [
      {
        id: "i2",
        labels: ["Item"],
        properties: { bigNum: 4294967296 },
      },
    ];
    render(<GraphChart nodes={nodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].caption).toBe("4294967296");
  });

  // #1925: these two used to build a `Date` and assert the branch that
  // formatted one. A `Date` cannot reach a chart — rows cross JSON — so what
  // a temporal property actually is, is the ISO-8601 string the contract
  // defines (#1904), and it is shown as it came.
  it.each([
    ["a date", "2024-03-15"],
    ["an instant", "2023-11-07T14:30:00.000Z"],
    ["a zone-less date-time", "2026-03-15T10:30:00"],
    ["a duration", "P1M2DT3S"],
  ])("renders %s in a node caption as it arrived", (_label, value) => {
    render(
      <GraphChart
        nodes={[{ id: "d1", labels: ["Event"], properties: { date: value } }]}
        edges={[]}
      />,
    );
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].caption).toBe(value);
  });

  it("falls back to JSON.stringify for unknown object values", () => {
    const nodes = [
      {
        id: "p1",
        labels: ["Point"],
        properties: { location: { x: 1.5, y: 2.5, srid: 4326 } },
      },
    ];
    render(<GraphChart nodes={nodes} edges={[]} />);
    const nvlNodes = capturedProps.nodes as NvlNode[];
    expect(nvlNodes[0].caption).toContain("x");
    expect(nvlNodes[0].caption).not.toBe("[object Object]");
  });

  // --- Loading overlay / layoutReady ---

  describe("loading overlay", () => {
    it("shows loading overlay on initial render when nodes are present", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();
      expect(screen.getByTestId("graph-loading-overlay").className).toContain(
        "bg-card/60",
      );
    });

    it("does not show loading overlay when there are no nodes", () => {
      render(<GraphChart nodes={[]} edges={[]} />);
      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();
    });

    // #1509: a copy opened from the tile's settled layout must not replay it.
    const settled = {
      "1": { x: 10, y: 20 },
      "2": { x: 30, y: 40 },
      "3": { x: 50, y: 60 },
    };

    it("opens without the overlay, on the given positions, when every node has one (#1509)", () => {
      render(
        <GraphChart
          nodes={sampleNodes}
          edges={sampleEdges}
          initialPositions={settled}
        />,
      );
      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();
      const nvlNodes = capturedProps.nodes as NvlNode[];
      expect(nvlNodes.map((n) => [n.x, n.y])).toEqual([
        [10, 20],
        [30, 40],
        [50, 60],
      ]);
    });

    it("saved positions win over the node's own coordinates, and a saved 0 is kept (#1509)", () => {
      render(
        <GraphChart
          nodes={[
            { id: "1", label: "A", x: 0, y: 0 },
            { id: "2", label: "B", x: 5, y: 5 },
          ]}
          edges={[]}
          initialPositions={{ "1": { x: 100, y: 200 }, "2": { x: 0, y: 7 } }}
        />,
      );
      const nvlNodes = capturedProps.nodes as NvlNode[];
      expect(nvlNodes.map((n) => [n.x, n.y])).toEqual([
        [100, 200],
        [0, 7],
      ]);
    });

    it("still shows the overlay when a node has no stored position (#1509)", () => {
      render(
        <GraphChart
          nodes={sampleNodes}
          edges={sampleEdges}
          initialPositions={{ "1": settled["1"] }}
        />,
      );
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();
    });

    it("reports NVL's node positions when the layout is done (#1509)", () => {
      const onPositionsChange = vi.fn();
      render(
        <GraphChart
          nodes={sampleNodes}
          edges={sampleEdges}
          onPositionsChange={onPositionsChange}
        />,
      );
      (capturedProps.ref as { current: unknown }).current = {
        fit: vi.fn(),
        getNodePositions: () => [
          { id: "1", x: 1, y: 2 },
          { id: "2", x: 3, y: 4 },
        ],
      };
      const callbacks = capturedProps.nvlCallbacks as {
        onLayoutDone?: () => void;
      };
      act(() => {
        callbacks.onLayoutDone?.();
      });
      expect(onPositionsChange).toHaveBeenCalledWith({
        "1": { x: 1, y: 2 },
        "2": { x: 3, y: 4 },
      });
    });

    it("fits on the first settle only, not on every later layout settle (#2517)", () => {
      const onPositionsChange = vi.fn();
      const { rerender } = render(
        <GraphChart
          nodes={sampleNodes}
          edges={sampleEdges}
          onPositionsChange={onPositionsChange}
        />,
      );
      const fit = vi.fn();
      (capturedProps.ref as { current: unknown }).current = {
        fit,
        getNodePositions: () => [{ id: "1", x: 1, y: 2 }],
      };
      const settle = () =>
        act(() => {
          (
            capturedProps.nvlCallbacks as { onLayoutDone: () => void }
          ).onLayoutDone();
        });
      settle();
      expect(fit).toHaveBeenCalledTimes(1);
      // A drag or a selection settles the layout again: the camera stays,
      // but positions are still reported.
      settle();
      settle();
      expect(fit).toHaveBeenCalledTimes(1);
      expect(onPositionsChange).toHaveBeenCalledTimes(3);
      // New data re-arms the fit.
      rerender(
        <GraphChart
          nodes={[...sampleNodes]}
          edges={sampleEdges}
          onPositionsChange={onPositionsChange}
        />,
      );
      settle();
      expect(fit).toHaveBeenCalledTimes(2);
    });

    it("fits again after the layout is switched (#2517)", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      const fit = vi.fn();
      (capturedProps.ref as { current: unknown }).current = {
        fit,
        getNodePositions: () => [],
      };
      const settle = () =>
        act(() => {
          (
            capturedProps.nvlCallbacks as { onLayoutDone: () => void }
          ).onLayoutDone();
        });
      settle();
      fireEvent.change(screen.getByLabelText("Graph layout"), {
        target: { value: "circular" },
      });
      settle();
      expect(fit).toHaveBeenCalledTimes(2);
    });

    // NVL 2 says nothing when it returns to a layout it had already settled:
    // the camera would keep the zoom of the layout just left.
    it.each([
      { moving: false, fits: 1 },
      // Still moving: its own onLayoutDone is on the way.
      { moving: true, fits: 0 },
    ])(
      "a layout switch with no layout-done fits $fits time(s) when moving=$moving (#2563)",
      ({ moving, fits }) => {
        vi.useFakeTimers();
        render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
        const fit = vi.fn();
        (capturedProps.ref as { current: unknown }).current = {
          fit,
          getNodePositions: () => [],
          isLayoutMoving: () => moving,
        };
        const settle = () =>
          act(() => {
            (
              capturedProps.nvlCallbacks as { onLayoutDone: () => void }
            ).onLayoutDone();
          });
        settle();
        fit.mockClear();
        fireEvent.change(screen.getByLabelText("Graph layout"), {
          target: { value: "circular" },
        });
        act(() => void vi.advanceTimersByTime(800));
        expect(fit).toHaveBeenCalledTimes(fits);
        // A later settle (a drag) leaves the camera alone once it has fitted.
        settle();
        expect(fit).toHaveBeenCalledTimes(1);
        vi.useRealTimers();
      },
    );

    it.each(["onZoomAndPan", "onPan"])(
      "%s before the first settle keeps the user's view (#2517)",
      (name) => {
        render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
        const fit = vi.fn();
        (capturedProps.ref as { current: unknown }).current = {
          fit,
          getNodePositions: () => [],
        };
        const mouse = capturedProps.mouseEventCallbacks as Record<
          string,
          () => void
        >;
        act(() => mouse[name]());
        act(() => {
          (
            capturedProps.nvlCallbacks as { onLayoutDone: () => void }
          ).onLayoutDone();
        });
        expect(fit).not.toHaveBeenCalled();
      },
    );

    it("removes loading overlay after onLayoutDone fires", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();

      // Simulate NVL calling onLayoutDone
      const callbacks = capturedProps.nvlCallbacks as {
        onLayoutDone?: () => void;
      };
      act(() => {
        callbacks.onLayoutDone?.();
      });

      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();
    });

    it("resets loading overlay when nodes change", () => {
      const { rerender } = render(
        <GraphChart nodes={sampleNodes} edges={sampleEdges} />,
      );

      // Fire onLayoutDone to clear overlay
      const callbacks = capturedProps.nvlCallbacks as {
        onLayoutDone?: () => void;
      };
      act(() => {
        callbacks.onLayoutDone?.();
      });
      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();

      // Change nodes — overlay should reappear
      const newNodes = [
        { id: "4", label: "Diana", value: 10 },
        { id: "5", label: "Eve", value: 15 },
      ];
      rerender(<GraphChart nodes={newNodes} edges={[]} />);
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();
    });
  });

  // --- nvlOptions ---

  it("disables web workers in nvlOptions (Next.js bundler compatibility)", () => {
    render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
    const opts = capturedProps.nvlOptions as Record<string, unknown>;
    expect(opts.disableWebWorkers).toBe(true);
  });

  // --- autoFit ---

  describe("autoFit", () => {
    it("does not call fitGraph before onLayoutDone fires", () => {
      // We can't directly spy on fitGraph, but we can verify through the nvlRef.
      // The NVL wrapper is mocked, so we check that autoFit alone doesn't
      // cause immediate side effects — the overlay should still be visible.
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} autoFit />);
      // Overlay is still present — layout hasn't completed
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();
    });

    it("calls fitGraph (via onLayoutDone) when autoFit and layout completes", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} autoFit />);
      // Fire onLayoutDone
      const callbacks = capturedProps.nvlCallbacks as {
        onLayoutDone?: () => void;
      };
      act(() => {
        callbacks.onLayoutDone?.();
      });
      // Overlay should be gone — fitGraph was called
      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();
    });
  });

  describe("rule-based styling", () => {
    const styledNodes = [
      { id: "1", label: "Alice", value: 10, labels: ["Person"] },
      { id: "2", label: "Bob", value: 50, labels: ["Person"] },
      { id: "3", label: "Charlie", value: 90, labels: ["Person"] },
    ];

    it("applies styling rule color to nodes matching the rule", () => {
      const rules = [
        { id: "r1", operator: ">=" as const, value: 50, color: "#ff0000" },
      ];
      render(
        <GraphChart nodes={styledNodes} edges={[]} stylingRules={rules} />,
      );
      const nvlNodes = capturedProps.nodes as Array<{
        id: string;
        color?: string;
      }>;
      // Node "2" (value=50) and "3" (value=90) match >= 50
      expect(nvlNodes.find((n) => n.id === "2")?.color).toBe("#ff0000");
      expect(nvlNodes.find((n) => n.id === "3")?.color).toBe("#ff0000");
      // Node "1" (value=10) does NOT match — falls back to palette
      expect(nvlNodes.find((n) => n.id === "1")?.color).not.toBe("#ff0000");
    });

    it("styling rule takes priority over explicit node.color", () => {
      const nodesWithColor = [
        { id: "1", label: "X", value: 100, color: "#00ff00" },
      ];
      const rules = [
        { id: "r1", operator: ">=" as const, value: 50, color: "#ff0000" },
      ];
      render(
        <GraphChart nodes={nodesWithColor} edges={[]} stylingRules={rules} />,
      );
      const nvlNodes = capturedProps.nodes as Array<{
        id: string;
        color?: string;
      }>;
      expect(nvlNodes[0].color).toBe("#ff0000");
    });

    it("does not apply styling when node has no value", () => {
      const noValueNodes = [{ id: "1", label: "NoVal", labels: ["Thing"] }];
      const rules = [
        { id: "r1", operator: ">=" as const, value: 0, color: "#ff0000" },
      ];
      render(
        <GraphChart nodes={noValueNodes} edges={[]} stylingRules={rules} />,
      );
      const nvlNodes = capturedProps.nodes as Array<{
        id: string;
        color?: string;
      }>;
      // No value → rule not evaluated → palette color
      expect(nvlNodes[0].color).not.toBe("#ff0000");
    });
  });

  // --- Safety timeout for layout ---

  describe("layout safety timeout", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("forces layoutReady after 800ms when onLayoutDone never fires", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      // Loading overlay is shown initially
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();

      // Advance time by 800ms — the safety timeout should fire
      act(() => {
        vi.advanceTimersByTime(800);
      });

      // Overlay should be removed
      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();
    });

    it("does not force layoutReady before 800ms", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();

      // Advance to just before the timeout
      act(() => {
        vi.advanceTimersByTime(799);
      });

      // Overlay should still be visible
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();
    });

    it("safety timeout is a no-op when onLayoutDone fires first", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      expect(screen.getByTestId("graph-loading-overlay")).toBeInTheDocument();

      // Simulate NVL calling onLayoutDone before the timeout
      const callbacks = capturedProps.nvlCallbacks as {
        onLayoutDone?: () => void;
      };
      act(() => {
        callbacks.onLayoutDone?.();
      });

      // Overlay is already gone
      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();

      // Advancing past 800ms should not cause errors or re-show overlay
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();
    });

    it("does not start safety timeout when nodes are empty", () => {
      render(<GraphChart nodes={[]} edges={[]} />);

      // No overlay at all for empty nodes
      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();

      // Advancing time should not cause any issues
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(
        screen.queryByTestId("graph-loading-overlay"),
      ).not.toBeInTheDocument();
    });

    it("cleans up timeout on unmount to prevent state update on unmounted component", () => {
      const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
      const { unmount } = render(
        <GraphChart nodes={sampleNodes} edges={sampleEdges} />,
      );

      // Unmount before timeout fires
      unmount();

      // clearTimeout should have been called (cleanup function ran)
      expect(clearTimeoutSpy).toHaveBeenCalled();
      clearTimeoutSpy.mockRestore();
    });
  });

  // --- Zoom controls + node count ---

  describe("zoom controls and node count", () => {
    it("renders zoom-in, zoom-out, and fit buttons in the toolbar", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      expect(screen.getByLabelText("Zoom in")).toBeInTheDocument();
      expect(screen.getByLabelText("Zoom out")).toBeInTheDocument();
      expect(screen.getByLabelText("Fit graph")).toBeInTheDocument();
    });

    it("renders the node count display with pluralized labels", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      // 3 nodes, 2 edges from sample data
      const count = screen.getByTestId("graph-node-count");
      expect(count).toHaveTextContent("3 nodes, 2 edges");
    });

    it("uses singular labels when there is exactly one node and one edge", () => {
      const oneNode = [{ id: "1", label: "Only" }];
      const oneEdge = [{ source: "1", target: "1", label: "self" }];
      render(<GraphChart nodes={oneNode} edges={oneEdge} />);
      const count = screen.getByTestId("graph-node-count");
      expect(count).toHaveTextContent("1 node, 1 edge");
    });

    // #1521 — the wrapper renders its own status bar, so the chart's overlay
    // pill has to be suppressible or the same counts show up twice.
    it("hides the node count when showNodeCount is false", () => {
      render(
        <GraphChart
          nodes={sampleNodes}
          edges={sampleEdges}
          showNodeCount={false}
        />,
      );
      expect(screen.queryByTestId("graph-node-count")).not.toBeInTheDocument();
    });

    it("still shows the node count when showNodeCount is omitted", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      expect(screen.getByTestId("graph-node-count")).toBeInTheDocument();
    });

    it("keeps the zoom toolbar when the count is hidden", () => {
      render(
        <GraphChart
          nodes={sampleNodes}
          edges={sampleEdges}
          showNodeCount={false}
        />,
      );
      expect(screen.getByLabelText("Zoom in")).toBeInTheDocument();
      expect(screen.getByLabelText("Fit graph")).toBeInTheDocument();
    });

    it("updates the node count when nodes and edges change", () => {
      const { rerender } = render(
        <GraphChart nodes={sampleNodes} edges={sampleEdges} />,
      );
      expect(screen.getByTestId("graph-node-count")).toHaveTextContent(
        "3 nodes, 2 edges",
      );
      const moreNodes = [
        ...sampleNodes,
        { id: "4", label: "Dan" },
        { id: "5", label: "Eve" },
      ];
      rerender(<GraphChart nodes={moreNodes} edges={sampleEdges} />);
      expect(screen.getByTestId("graph-node-count")).toHaveTextContent(
        "5 nodes, 2 edges",
      );
    });

    it("clicking zoom-in does not throw when NVL ref has not yet been attached", () => {
      render(<GraphChart nodes={sampleNodes} edges={sampleEdges} />);
      // The NVL wrapper is mocked so nvlRef.current is null.
      // Zoom buttons must safely no-op instead of throwing.
      expect(() =>
        fireEvent.click(screen.getByTestId("graph-zoom-in")),
      ).not.toThrow();
      expect(() =>
        fireEvent.click(screen.getByTestId("graph-zoom-out")),
      ).not.toThrow();
    });
  });

  // --- Synthetic (APOC virtual) nodes (#1361) ---

  describe("synthetic nodes", () => {
    const mixedNodes = [
      { id: "4:1a7aa765-ebcb-4a7b-9859-ca21d0d78e50:0", label: "Document" },
      { id: "-289", label: "Totals", synthetic: true },
    ];

    function captionValues(node: NvlNode): (string | undefined)[] {
      return (node.captions ?? []).map((c) => c.value);
    }

    it("gives a synthetic node a distinct italic 'virtual' caption line", () => {
      render(<GraphChart nodes={mixedNodes} edges={[]} />);
      const nvlNodes = capturedProps.nodes as NvlNode[];
      const synthetic = nvlNodes.find((n) => n.id === "-289")!;

      expect(captionValues(synthetic)).toContain("virtual");
      expect(
        synthetic.captions?.find((c) => c.value === "virtual")?.styles,
      ).toContain("italic");
    });

    it("keeps the node's own caption alongside the marker", () => {
      render(<GraphChart nodes={mixedNodes} edges={[]} />);
      const nvlNodes = capturedProps.nodes as NvlNode[];
      const synthetic = nvlNodes.find((n) => n.id === "-289")!;
      expect(captionValues(synthetic)).toEqual(["Totals", "virtual"]);
    });

    it("does not mark a real node", () => {
      render(<GraphChart nodes={mixedNodes} edges={[]} />);
      const nvlNodes = capturedProps.nodes as NvlNode[];
      const real = nvlNodes.find((n) => n.id !== "-289")!;
      expect(real.captions).toBeUndefined();
      expect(real.caption).toBe("Document");
    });

    it("still marks a synthetic node when captions are turned off", () => {
      // showLabels=false hides every caption, but "this is not a real node"
      // is not a label — it must survive.
      render(<GraphChart nodes={mixedNodes} edges={[]} showLabels={false} />);
      const nvlNodes = capturedProps.nodes as NvlNode[];
      const synthetic = nvlNodes.find((n) => n.id === "-289")!;
      expect(captionValues(synthetic)).toEqual(["virtual"]);
    });
  });
});

describe("GraphChart look (#2229)", () => {
  const movies = [
    { id: "m1", labels: ["Movie"], properties: { title: "Heat" } },
    { id: "p1", labels: ["Person"], properties: { name: "Al" } },
    { id: "p2", labels: ["Person"], properties: { name: "Bob" } },
  ];
  const rels = [{ source: "p1", target: "m1", label: "ACTED_IN" }];
  const colorOf = (id: string) =>
    (capturedProps.nodes as NvlNode[]).find((n) => n.id === id)?.color;

  afterEach(() => {
    cleanup();
    document.documentElement.classList.remove("dark");
  });

  it.each([
    ["light", false, HASTINGS_LIGHT],
    ["dark", true, HASTINGS_DARK],
  ])("colours labels from the Hastings %s palette", (_n, dark, pal) => {
    if (dark) document.documentElement.classList.add("dark");
    render(<GraphChart nodes={movies} edges={rels} />);
    // labels are sorted: Movie first, Person second
    expect(colorOf("m1")).toBe(pal[0]);
    expect(colorOf("p1")).toBe(pal[1]);
  });

  it.each([
    ["light", false, "#9AA3B0"],
    ["dark", true, "#6B7480"],
  ])(
    "paints a node with no label, colour or rule in a neutral %s grey (#2711)",
    (_n, dark, grey) => {
      if (dark) document.documentElement.classList.add("dark");
      render(<GraphChart nodes={[{ id: "n1", properties: {} }]} edges={[]} />);
      expect(colorOf("n1")).toBe(grey);
    },
  );

  it("legend names each label with its node count and follows the theme", async () => {
    render(<GraphChart nodes={movies} edges={rels} />);
    const legend = screen.getByTestId("graph-legend");
    expect(legend.textContent).toContain("Movie");
    expect(legend.textContent).toContain("Person");
    expect(screen.getByTestId("graph-legend-count-Movie").textContent).toBe(
      "1",
    );
    expect(screen.getByTestId("graph-legend-count-Person").textContent).toBe(
      "2",
    );
    const swatch = screen.getByTestId("graph-legend-swatch-Movie");
    expect(swatch.style.backgroundColor).toBe("rgb(196, 124, 8)");
    act(() => document.documentElement.classList.add("dark"));
    await waitFor(() =>
      expect(
        screen.getByTestId("graph-legend-swatch-Movie").style.backgroundColor,
      ).toBe("rgb(242, 169, 59)"),
    );
  });

  it("adds no enlarged title: uneven label counts leave every node default-sized, caption size 1, no alignment (NVL defaults)", () => {
    const nodes = [
      ...Array.from({ length: 2 }, (_, i) => ({
        id: `m${i}`,
        labels: ["Movie"],
        properties: { name: `M${i}` },
      })),
      ...Array.from({ length: 9 }, (_, i) => ({
        id: `p${i}`,
        labels: ["Person"],
        properties: { name: `P${i}` },
      })),
    ];
    render(<GraphChart nodes={nodes} edges={[]} />);
    const nvl = capturedProps.nodes as NvlNode[];
    expect(nvl).toHaveLength(11);
    for (const n of nvl) {
      expect(n.size).toBeUndefined();
      expect(n.captionSize ?? 1).toBe(1);
      expect(n.captionAlign).toBeUndefined();
    }
    expect(nvl.find((n) => n.id === "m0")?.caption).toBe("M0");
  });

  it("refits once, after a burst of resizes settles", () => {
    vi.useFakeTimers();
    let fire: () => void = () => {};
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        fire = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    try {
      render(<GraphChart nodes={movies} edges={rels} />);
      const fit = vi.fn();
      (capturedProps.ref as { current: unknown }).current = { fit };
      for (let i = 0; i < 10; i++) {
        fire();
        vi.advanceTimersByTime(10);
      }
      expect(fit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(150);
      expect(fit).toHaveBeenCalledTimes(1);
      expect(fit).toHaveBeenCalledWith(["m1", "p1", "p2"]);
    } finally {
      globalThis.ResizeObserver = original;
      vi.useRealTimers();
    }
  });

  describe("relationship click (#2518)", () => {
    const parallel = [
      { source: "1", target: "2", label: "R", properties: { n: 1 } },
      { source: "1", target: "2", label: "R", properties: { n: 2 } },
    ];
    const click = (rel: object) =>
      (
        capturedProps.mouseEventCallbacks as {
          onRelationshipClick: (r: object, h: unknown, e: object) => void;
        }
      ).onRelationshipClick(rel, null, { clientX: 1, clientY: 2 });

    it("passes the clicked relationship, not the first one between the same nodes", () => {
      const onRelationshipClick = vi.fn();
      render(
        <GraphChart
          nodes={sampleNodes}
          edges={parallel}
          onRelationshipClick={onRelationshipClick}
        />,
      );
      const rels = capturedProps.rels as { id: string }[];
      click({ ...rels[1], from: "1", to: "2", type: "R" });
      expect(onRelationshipClick.mock.calls[0][0].edge).toBe(parallel[1]);
    });

    it("falls back to the end nodes and type for an id it does not know", () => {
      const onRelationshipClick = vi.fn();
      render(
        <GraphChart
          nodes={sampleNodes}
          edges={parallel}
          onRelationshipClick={onRelationshipClick}
        />,
      );
      click({ id: "gone", from: "1", to: "2", type: "R" });
      expect(onRelationshipClick.mock.calls[0][0].edge).toEqual({
        source: "1",
        target: "2",
        label: "R",
      });
    });
  });

  it("puts the consumer's footer in the same row as the legend, not over it", () => {
    render(
      <GraphChart
        nodes={movies}
        edges={rels}
        footer={<button data-testid="the-footer">Reset</button>}
      />,
    );
    const footer = screen.getByTestId("the-footer");
    const legend = screen.getByTestId("graph-legend");
    expect(footer.closest("div.absolute")).toBe(legend.closest("div.absolute"));
  });

  it("clears the hover tooltip when the pointer leaves the graph", () => {
    const { container } = render(<GraphChart nodes={movies} edges={rels} />);
    const cb = capturedProps.mouseEventCallbacks as {
      onHover: (el: unknown, hit: unknown, e: MouseEvent) => void;
    };
    act(() =>
      cb.onHover({ id: "p2" }, [], { clientX: 5, clientY: 5 } as MouseEvent),
    );
    expect(screen.getByTestId("graph-hover")).toBeTruthy();
    fireEvent.mouseLeave(container.firstElementChild as Element);
    expect(screen.queryByTestId("graph-hover")).toBeNull();
  });

  it("keeps each tooltip line to one row so the 48px clamp estimate holds", () => {
    render(<GraphChart nodes={movies} edges={rels} />);
    const cb = capturedProps.mouseEventCallbacks as {
      onHover: (el: unknown, hit: unknown, e: MouseEvent) => void;
    };
    act(() =>
      cb.onHover({ id: "p2" }, [], { clientX: 5, clientY: 5 } as MouseEvent),
    );
    const tip = screen.getByTestId("graph-hover");
    expect(tip.children.length).toBeGreaterThan(1);
    for (const line of Array.from(tip.children))
      expect(line.classList.contains("truncate")).toBe(true);
  });

  describe("legend swatch follows the rendered colour", () => {
    const swatchBg = (l: string) => {
      const el = screen.getByTestId(`graph-legend-swatch-${l}`);
      return [el.style.backgroundColor, el.dataset.mixed] as const;
    };

    it("shows the explicit node colour", () => {
      render(
        <GraphChart
          nodes={[{ id: "a", labels: ["X"], color: "#ff0000" }]}
          edges={[]}
        />,
      );
      expect(swatchBg("X")).toEqual(["rgb(255, 0, 0)", undefined]);
    });

    it("shows the styling-rule colour", () => {
      render(
        <GraphChart
          nodes={[{ id: "a", labels: ["X"], value: 60 }]}
          edges={[]}
          stylingRules={[
            { id: "r", operator: ">=" as const, value: 50, color: "#00ff00" },
          ]}
        />,
      );
      expect(swatchBg("X")).toEqual(["rgb(0, 255, 0)", undefined]);
    });

    it("marks a label whose nodes disagree as mixed instead of one colour", () => {
      render(
        <GraphChart
          nodes={[
            { id: "a", labels: ["X"], color: "#ff0000" },
            { id: "b", labels: ["X"] },
          ]}
          edges={[]}
        />,
      );
      const el = screen.getByTestId("graph-legend-swatch-X");
      expect(el.dataset.mixed).toBe("true");
      expect(el.style.backgroundColor).toBe("");
    });
  });

  it("keeps the hover tooltip inside the container", () => {
    const { container } = render(<GraphChart nodes={movies} edges={rels} />);
    const box = container.firstElementChild as HTMLElement;
    Object.defineProperty(box, "clientWidth", { value: 300 });
    Object.defineProperty(box, "clientHeight", { value: 200 });
    const cb = capturedProps.mouseEventCallbacks as {
      onHover: (el: unknown, hit: unknown, e: MouseEvent) => void;
    };
    act(() =>
      cb.onHover({ id: "p2" }, [], {
        clientX: 290,
        clientY: 195,
      } as MouseEvent),
    );
    const tip = screen.getByTestId("graph-hover");
    expect(parseInt(tip.style.left, 10)).toBeLessThanOrEqual(300 - 224);
    expect(parseInt(tip.style.top, 10)).toBeLessThanOrEqual(200 - 48);
  });

  describe("selectedRelationshipId and overlayInset (#2515)", () => {
    const twoRels = [
      { id: "r-a", source: "p1", target: "m1", label: "REVIEWED" },
      { id: "r-b", source: "p1", target: "m1", label: "REVIEWED" },
    ];

    it("selects only the relationship it names, by the edge's own id", () => {
      render(
        <GraphChart
          nodes={movies}
          edges={twoRels}
          selectedRelationshipId="r-b"
        />,
      );
      const sent = capturedProps.rels as { selected?: boolean }[];
      expect(sent.map((r) => r.selected)).toEqual([false, true]);
    });

    it("selects every relationship a list names (#2664)", () => {
      render(
        <GraphChart
          nodes={movies}
          edges={twoRels}
          selectedRelationshipIds={["r-a", "r-b"]}
        />,
      );
      const sent = capturedProps.rels as { selected?: boolean }[];
      expect(sent.map((r) => r.selected)).toEqual([true, true]);
    });

    it("sizes relationship captions by relationshipCaptionSize (#2664)", () => {
      render(
        <GraphChart
          nodes={movies}
          edges={twoRels}
          showRelationshipLabels
          relationshipCaptionSize={2}
        />,
      );
      const sent = capturedProps.rels as { captionSize?: number }[];
      expect(sent.map((r) => r.captionSize)).toEqual([2, 2]);
    });

    it("keeps the given positions and offers no layout menu when fixedPositions is set (#2664)", () => {
      const placed = movies.map((n, i) => ({ ...n, x: i * 500, y: 0 }));
      render(<GraphChart nodes={placed} edges={twoRels} fixedPositions />);
      expect(passedLayout()).toBe("free");
      const sent = capturedProps.nodes as { x?: number }[];
      expect(sent.map((n) => n.x)).toEqual(placed.map((n) => n.x));
      expect(screen.queryByLabelText("Graph layout")).not.toBeInTheDocument();
    });

    // A 580x560 pane holding two entities 520 apart and 450 high, as the Build
    // map does. NVL 1 padded a fit by 50 units a side whatever the node size,
    // so the width decides: 580 / (520 + 200), and 0.8 of that for the room.
    const FITTED = (580 / 720) * 0.8;
    const sizedPane = () => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(580);
      vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(560);
      return () => [
        { id: "p1", x: 0, y: 0 },
        { id: "m1", x: 520, y: -450 },
      ];
    };

    it("fits fixed positions with room round them, for what draws outside the nodes (#2664)", () => {
      const placed = movies.map((n, i) => ({ ...n, x: i * 500, y: 0 }));
      render(<GraphChart nodes={placed} edges={twoRels} fixedPositions />);
      const fit = vi.fn();
      const setZoom = vi.fn();
      (capturedProps.ref as { current: unknown }).current = {
        fit,
        setZoom,
        getNodePositions: sizedPane(),
      };
      const frame = vi
        .spyOn(globalThis, "requestAnimationFrame")
        .mockImplementation((cb) => {
          cb(0);
          return 0;
        });
      fireEvent.click(screen.getByLabelText("Fit graph"));
      frame.mockRestore();
      // NVL's default zoom floor (0.075) cuts a ring of fifty in a short pane.
      expect(fit).toHaveBeenCalledWith(expect.any(Array), {
        animated: false,
        minZoom: 0.001,
      });
      // Not NVL's own fitted zoom: NVL 2 pads that by the node size (#2563).
      expect(setZoom).toHaveBeenCalledWith(FITTED);
      vi.restoreAllMocks();
    });

    it("steps back only after NVL's own next frame has applied the fit (#2664)", () => {
      const placed = movies.map((n, i) => ({ ...n, x: i * 500, y: 0 }));
      render(<GraphChart nodes={placed} edges={twoRels} fixedPositions />);
      const setZoom = vi.fn();
      (capturedProps.ref as { current: unknown }).current = {
        fit: vi.fn(),
        setZoom,
        getNodePositions: sizedPane(),
      };
      const queue: FrameRequestCallback[] = [];
      const frame = vi
        .spyOn(globalThis, "requestAnimationFrame")
        .mockImplementation((cb) => queue.push(cb));
      fireEvent.click(screen.getByLabelText("Fit graph"));
      // setZoom drops a fit NVL has not applied yet: one frame is too soon.
      queue.splice(0).forEach((cb) => cb(0));
      expect(setZoom).not.toHaveBeenCalled();
      queue.splice(0).forEach((cb) => cb(0));
      frame.mockRestore();
      expect(setZoom).toHaveBeenCalledWith(FITTED);
      vi.restoreAllMocks();
    });

    // Several fits arrive at once (layout done, autoFit, a resize). A step left
    // over from an earlier one drops the later fit, and its centring with it.
    it("steps back once when fits come back to back (#2563)", () => {
      const placed = movies.map((n, i) => ({ ...n, x: i * 500, y: 0 }));
      render(<GraphChart nodes={placed} edges={twoRels} fixedPositions />);
      const setZoom = vi.fn();
      (capturedProps.ref as { current: unknown }).current = {
        fit: vi.fn(),
        setZoom,
        getNodePositions: sizedPane(),
      };
      const queue = new Map<number, FrameRequestCallback>();
      let ids = 0;
      vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(
        (cb) => (queue.set(++ids, cb), ids),
      );
      vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(
        (id) => void queue.delete(id),
      );
      const fitButton = screen.getByLabelText("Fit graph");
      fireEvent.click(fitButton);
      fireEvent.click(fitButton);
      while (queue.size > 0) {
        const [id, cb] = queue.entries().next().value!;
        queue.delete(id);
        cb(0);
      }
      vi.restoreAllMocks();
      expect(setZoom.mock.calls).toEqual([[FITTED]]);
    });

    // The NVL wrapper answers null while it has no instance (its constructor
    // threw); an empty graph has nothing to measure either (#2563).
    it.each([[null], [[]]])(
      "leaves the zoom alone when NVL gives positions %j (#2563)",
      (positions) => {
        const placed = movies.map((n, i) => ({ ...n, x: i * 500, y: 0 }));
        render(<GraphChart nodes={placed} edges={twoRels} fixedPositions />);
        sizedPane();
        const setZoom = vi.fn();
        (capturedProps.ref as { current: unknown }).current = {
          fit: vi.fn(),
          setZoom,
          getNodePositions: () => positions,
        };
        const frame = vi
          .spyOn(globalThis, "requestAnimationFrame")
          .mockImplementation((cb) => {
            cb(0);
            return 0;
          });
        const fitButton = screen.getByLabelText("Fit graph");
        // Thrown inside an event handler, an error reaches window, not here.
        const errors: unknown[] = [];
        const onError = (e: ErrorEvent) => {
          e.preventDefault();
          errors.push(e.error);
        };
        window.addEventListener("error", onError);
        fireEvent.click(fitButton);
        window.removeEventListener("error", onError);
        frame.mockRestore();
        vi.restoreAllMocks();
        expect(errors).toEqual([]);
        expect(setZoom).not.toHaveBeenCalled();
      },
    );

    it("draws no colour legend when showLegend is false (#2664)", () => {
      const { rerender } = render(
        <GraphChart nodes={movies} edges={twoRels} />,
      );
      expect(screen.getByTestId("graph-legend")).toBeInTheDocument();
      rerender(
        <GraphChart nodes={movies} edges={twoRels} showLegend={false} />,
      );
      expect(screen.queryByTestId("graph-legend")).not.toBeInTheDocument();
    });

    it("selects nothing when no relationship is named", () => {
      render(<GraphChart nodes={movies} edges={twoRels} />);
      const sent = capturedProps.rels as { selected?: boolean }[];
      expect(sent.map((r) => r.selected)).toEqual([false, false]);
    });

    it("keeps the toolbar and the bottom row clear of a panel on the right", () => {
      render(
        <GraphChart
          nodes={movies}
          edges={rels}
          overlayInset={{ side: "right", width: 300 }}
        />,
      );
      expect(screen.getByRole("toolbar").style.right).toBe("308px");
      const row = screen.getByTestId("graph-legend").parentElement!;
      expect(row.style.right).toBe("308px");
      expect(row.style.left).toBe("");
    });

    it("keeps the bottom row clear of a panel on the left", () => {
      render(
        <GraphChart
          nodes={movies}
          edges={rels}
          overlayInset={{ side: "left", width: 300 }}
        />,
      );
      const row = screen.getByTestId("graph-legend").parentElement!;
      expect(row.style.left).toBe("308px");
      expect(screen.getByRole("toolbar").style.right).toBe("");
    });

    it("wraps the toolbar inside the space beside the panel instead of clipping it", () => {
      render(
        <GraphChart
          nodes={movies}
          edges={rels}
          overlayInset={{ side: "right", width: 300 }}
        />,
      );
      const bar = screen.getByRole("toolbar");
      expect(bar.style.maxWidth).toBe("calc(100% - 316px)");
      expect(bar).toHaveClass("flex-wrap");
    });

    it("narrows the hover tooltip to the space beside the panel", () => {
      const hoverAt = (side: "left" | "right") => {
        const { container } = render(
          <GraphChart
            nodes={movies}
            edges={rels}
            overlayInset={{ side, width: 200 }}
          />,
        );
        const box = container.firstElementChild as HTMLElement;
        Object.defineProperty(box, "clientWidth", { value: 400 });
        Object.defineProperty(box, "clientHeight", { value: 200 });
        const cb = capturedProps.mouseEventCallbacks as {
          onHover: (el: unknown, hit: unknown, e: MouseEvent) => void;
        };
        act(() =>
          cb.onHover({ id: "p2" }, [], {
            clientX: 390,
            clientY: 5,
          } as MouseEvent),
        );
        const tip = screen.getByTestId("graph-hover");
        return {
          left: parseInt(tip.style.left, 10),
          width: parseInt(tip.style.maxWidth, 10),
        };
      };
      const right = hoverAt("right");
      expect(right.left).toBeGreaterThanOrEqual(0);
      expect(right.left + right.width).toBeLessThanOrEqual(200);
      cleanup();
      const left = hoverAt("left");
      expect(left.left).toBeGreaterThanOrEqual(200);
      expect(left.left + left.width).toBeLessThanOrEqual(400);
    });

    it.each([
      ["left", 200, 600, 40],
      ["left", 200, 600, 590],
      ["right", 200, 600, 590],
      ["right", 500, 600, 10],
    ] as const)(
      "keeps the whole tooltip box in the free region (%s inset %i, box %i, pointer %i)",
      (side, inset, boxW, px) => {
        const { container } = render(
          <GraphChart
            nodes={movies}
            edges={rels}
            overlayInset={{ side, width: inset }}
          />,
        );
        const box = container.firstElementChild as HTMLElement;
        Object.defineProperty(box, "clientWidth", { value: boxW });
        Object.defineProperty(box, "clientHeight", { value: 200 });
        const cb = capturedProps.mouseEventCallbacks as {
          onHover: (el: unknown, hit: unknown, e: MouseEvent) => void;
        };
        act(() =>
          cb.onHover({ id: "p2" }, [], {
            clientX: px,
            clientY: 5,
          } as MouseEvent),
        );
        const tip = screen.getByTestId("graph-hover");
        const left = parseFloat(tip.style.left);
        const w = parseFloat(tip.style.maxWidth);
        const lo = side === "left" ? inset : 0;
        const hi = side === "left" ? boxW : boxW - inset;
        expect(left).toBeGreaterThanOrEqual(lo);
        expect(left + w).toBeLessThanOrEqual(hi);
      },
    );

    it("moves a standing tooltip off a panel that opens under it", () => {
      const props = { nodes: movies, edges: rels };
      const { container, rerender } = render(<GraphChart {...props} />);
      const box = container.firstElementChild as HTMLElement;
      Object.defineProperty(box, "clientWidth", { value: 600 });
      Object.defineProperty(box, "clientHeight", { value: 200 });
      const cb = capturedProps.mouseEventCallbacks as {
        onHover: (el: unknown, hit: unknown, e: MouseEvent) => void;
      };
      act(() =>
        cb.onHover({ id: "p2" }, [], {
          clientX: 500,
          clientY: 5,
        } as MouseEvent),
      );
      rerender(
        <GraphChart {...props} overlayInset={{ side: "right", width: 300 }} />,
      );
      const tip = screen.getByTestId("graph-hover");
      expect(
        parseFloat(tip.style.left) + parseFloat(tip.style.maxWidth),
      ).toBeLessThanOrEqual(300);
    });

    it("keeps the hover tooltip out of the panel", () => {
      const { container } = render(
        <GraphChart
          nodes={movies}
          edges={rels}
          overlayInset={{ side: "right", width: 300 }}
        />,
      );
      const box = container.firstElementChild as HTMLElement;
      Object.defineProperty(box, "clientWidth", { value: 600 });
      Object.defineProperty(box, "clientHeight", { value: 200 });
      const cb = capturedProps.mouseEventCallbacks as {
        onHover: (el: unknown, hit: unknown, e: MouseEvent) => void;
      };
      act(() =>
        cb.onHover({ id: "p2" }, [], {
          clientX: 500,
          clientY: 5,
        } as MouseEvent),
      );
      expect(parseInt(screen.getByTestId("graph-hover").style.left, 10)).toBe(
        600 - 300 - 224,
      );
    });
  });

  it("leaves relationship types off the canvas at rest (they show on hover)", () => {
    render(<GraphChart nodes={movies} edges={rels} />);
    const rel = (capturedProps.rels as NvlRelationship[])[0];
    expect(rel.caption).toBeUndefined();
    expect(rel.type).toBe("ACTED_IN");
  });

  it("draws relationships as hairlines", () => {
    render(<GraphChart nodes={movies} edges={rels} />);
    expect((capturedProps.rels as NvlRelationship[])[0].width).toBe(1);
  });

  it("turns NVL telemetry off", () => {
    render(<GraphChart nodes={movies} edges={rels} />);
    expect(
      (capturedProps.nvlOptions as Record<string, unknown>).disableTelemetry,
    ).toBe(true);
  });

  it("names a node and a relationship on hover", () => {
    render(<GraphChart nodes={movies} edges={rels} />);
    const cb = capturedProps.mouseEventCallbacks as {
      onHover: (el: unknown, hit: unknown, e: MouseEvent) => void;
    };
    const ev = { clientX: 5, clientY: 5 } as MouseEvent;
    act(() => cb.onHover({ id: "p2" }, [], ev));
    expect(screen.getByTestId("graph-hover").textContent).toContain("Bob");
    expect(screen.getByTestId("graph-hover").textContent).toContain("Person");
    act(() =>
      cb.onHover({ id: "r", from: "p1", to: "m1", type: "ACTED_IN" }, [], ev),
    );
    expect(screen.getByTestId("graph-hover").textContent).toContain("ACTED_IN");
    act(() => cb.onHover(undefined, [], ev));
    expect(screen.queryByTestId("graph-hover")).toBeNull();
  });

  it("shows the controls on hover, focus and touch, as real named buttons", () => {
    render(<GraphChart nodes={movies} edges={rels} />);
    const bar = screen.getByRole("toolbar", { name: "Graph controls" });
    expect(bar.className).toContain("opacity-0");
    expect(bar.className).toContain("group-hover/graph:opacity-100");
    expect(bar.className).toContain("group-focus-within/graph:opacity-100");
    expect(bar.className).toContain("[@media(hover:none)]:opacity-100");
    for (const name of ["Zoom in", "Zoom out", "Fit graph"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("reaches the first control with the keyboard", async () => {
    render(<GraphChart nodes={movies} edges={rels} />);
    await userEvent.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Zoom in" }),
    );
  });
});

describe("GraphChart — colours, layout setting and relationship names (#2788)", () => {
  afterEach(cleanup);

  const movie = { id: "m", labels: ["Movie"] };
  const person = { id: "p", labels: ["Person"] };
  const city = { id: "c", labels: ["City"] };
  const nvlColors = () =>
    Object.fromEntries(
      (capturedProps.nodes as NvlNode[]).map((n) => [n.id, n.color]),
    );

  it("keeps the colours already drawn when a label that sorts first arrives", () => {
    const { rerender } = render(
      <GraphChart nodes={[movie, person]} edges={[]} />,
    );
    const before = nvlColors();
    rerender(
      <GraphChart
        nodes={[movie, person, city]}
        edges={[]}
        labelOrder={["Movie", "Person"]}
      />,
    );
    expect(nvlColors()).toMatchObject(before);
    expect(Object.values(before)).not.toContain(nvlColors().c);
    const swatch = screen.getByTestId("graph-legend-swatch-Movie");
    expect(swatch).toHaveStyle({ backgroundColor: before.m });
    expect(
      describeGraphNode(movie, [city, movie, person], {}, false, [
        "Movie",
        "Person",
      ]).color,
    ).toBe(before.m);
  });

  it("applies a changed layout setting without a remount, and keeps a toolbar choice until then", () => {
    const chart = (layout: GraphLayout, nodes = [movie]) => (
      <GraphChart nodes={nodes} edges={[]} layout={layout} />
    );
    const { rerender } = render(chart("force"));
    rerender(chart("circular"));
    expect(passedLayout()).toBe("circular");
    fireEvent.change(screen.getByLabelText("Graph layout"), {
      target: { value: "hierarchical" },
    });
    rerender(chart("circular", [movie, person]));
    expect(passedLayout()).toBe("hierarchical");
    rerender(chart("force"));
    expect(passedLayout()).toBe("d3Force");
  });

  const parallel = ["a", "b", "c", "d", "e"].map((id) => ({
    id,
    source: "p",
    target: "m",
    label: `REL_${id}`,
  }));

  it("a click on each relationship's name follows that relationship, and NVL never sees it", () => {
    const followed = vi.fn();
    render(
      <GraphChart
        nodes={[person, movie]}
        edges={parallel}
        fixedPositions
        showRelationshipLabels
        onRelationshipClick={followed}
      />,
    );
    // NVL's click handler listens in the capture phase on an ancestor of the
    // name, and counts a neighbouring line within 10 units as a hit.
    const nvl = screen.getByTestId("nvl-wrapper");
    const nvlClick = vi.fn();
    nvl.addEventListener("click", nvlClick, true);
    for (const [i, rel] of (
      capturedProps.rels as { captionHtml: HTMLElement }[]
    ).entries()) {
      nvl.appendChild(rel.captionHtml);
      const name = rel.captionHtml.firstElementChild as HTMLElement;
      expect(name.textContent).toBe(parallel[i].label);
      fireEvent.click(name);
      expect(followed.mock.lastCall?.[0].edge).toBe(parallel[i]);
    }
    expect(followed).toHaveBeenCalledTimes(5);
    expect(nvlClick).not.toHaveBeenCalled();
  });

  it("does not follow a name the pointer was dragged over, and lays none where NVL lays the graph out", () => {
    const followed = vi.fn();
    const chart = (fixed: boolean) => (
      <GraphChart
        nodes={[person, movie]}
        edges={parallel}
        fixedPositions={fixed}
        showRelationshipLabels
        onRelationshipClick={followed}
      />
    );
    const { rerender } = render(chart(true));
    const html = (capturedProps.rels as { captionHtml: HTMLElement }[])[0]
      .captionHtml;
    screen.getByTestId("nvl-wrapper").appendChild(html);
    const name = html.firstElementChild as HTMLElement;
    fireEvent.pointerDown(name, { clientX: 0, clientY: 0 });
    fireEvent.click(name, { clientX: 40, clientY: 0 });
    expect(followed).not.toHaveBeenCalled();
    // A pan that comes back to where it started is still a pan.
    fireEvent.pointerDown(name, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(name, { clientX: 40, clientY: 0 });
    fireEvent.pointerMove(name, { clientX: 0, clientY: 0 });
    fireEvent.click(name, { clientX: 0, clientY: 0 });
    expect(followed).not.toHaveBeenCalled();
    // The next press is a click again, jitter included.
    fireEvent.pointerDown(name, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(name, { clientX: 3, clientY: 0 });
    fireEvent.click(name, { clientX: 3, clientY: 0 });
    expect(followed).toHaveBeenCalledTimes(1);
    rerender(chart(false));
    expect((capturedProps.rels as object[])[0]).not.toHaveProperty(
      "captionHtml",
    );
  });
});
