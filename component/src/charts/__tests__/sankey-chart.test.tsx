import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SankeyChart } from "../sankey-chart";
import { measureTextWidth } from "../chart-utils";
import { resolveSeriesPalette } from "../base-chart";
import { HASTINGS_DARK, HASTINGS_LIGHT } from "../theme";

// echarts/charts, echarts/components, echarts/renderers are mocked globally
// in vitest.setup.ts. Only echarts/core is mocked here to capture setOption.
const mockSetOption = vi.fn();
const measured = { width: 800, height: 400 };

// The drawn tests render the captured option with the real ECharts.
vi.unmock("echarts/charts");
vi.unmock("echarts/renderers");

// Spied, not replaced: a test counts the measurements a label costs.
vi.mock("../chart-utils", async (importOriginal) => {
  const real = await importOriginal<typeof import("../chart-utils")>();
  return { ...real, measureTextWidth: vi.fn(real.measureTextWidth) };
});

vi.mock("@/hooks/useContainerSize", () => ({
  useContainerSize: () => ({
    width: measured.width,
    height: measured.height,
    containerRef: vi.fn(),
  }),
}));

vi.mock("echarts/core", () => {
  const use = vi.fn();
  const init = vi.fn(() => ({
    setOption: mockSetOption,
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
    getZr: () => ({ on: vi.fn(), off: vi.fn(), setCursorStyle: vi.fn() }),
  }));
  const registerTheme = vi.fn();
  return { use, init, registerTheme, default: { use, init, registerTheme } };
});

const sampleData = {
  nodes: [{ name: "A" }, { name: "B" }, { name: "C" }],
  links: [
    { source: "A", target: "B", value: 10 },
    { source: "B", target: "C", value: 5 },
  ],
};

describe("SankeyChart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    measured.width = 800;
  });

  it("renders without errors", () => {
    render(<SankeyChart data={sampleData} />);
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
  });

  it("handles empty nodes/links with a No data title", () => {
    render(<SankeyChart data={{ nodes: [], links: [] }} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.title.text).toBe("No data");
  });

  it("sets sankey type on series", () => {
    render(<SankeyChart data={sampleData} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].type).toBe("sankey");
  });

  it("passes nodes and links to series", () => {
    render(<SankeyChart data={sampleData} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(
      optionsCall.series[0].data.map((n: { name: string }) => n.name),
    ).toEqual(sampleData.nodes.map((n) => n.name));
  });

  it("shows loading state", () => {
    render(<SankeyChart data={sampleData} loading />);
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
  });

  it("shows error state", () => {
    render(<SankeyChart data={sampleData} error={new Error("Fail")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Fail");
  });

  // --- styling rules ---

  it("applies styling rule color to link lineStyle when value matches rule", () => {
    const stylingRules = [
      { id: "r1", operator: ">=" as const, value: 10, color: "#ff0000" },
    ];
    render(<SankeyChart data={sampleData} stylingRules={stylingRules} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    const links = optionsCall.series[0].links;
    // First link has value 10 which matches >= 10
    expect(links[0].lineStyle?.color).toBe("#ff0000");
  });

  it("does not apply color to link when value does not match styling rule", () => {
    const stylingRules = [
      { id: "r1", operator: ">" as const, value: 10, color: "#ff0000" },
    ];
    render(<SankeyChart data={sampleData} stylingRules={stylingRules} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    const links = optionsCall.series[0].links;
    // First link has value 10, rule is > 10 (strict), so no match
    expect(links[0].lineStyle?.color).toBeUndefined();
  });

  it("passes raw links through when no stylingRules provided", () => {
    render(<SankeyChart data={sampleData} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].links).toEqual(sampleData.links);
  });

  it("accepts paramValues prop without error", () => {
    const stylingRules = [
      { id: "r1", operator: ">=" as const, value: 5, color: "#00ff00" },
    ];
    const paramValues = { threshold: 5 };
    render(
      <SankeyChart
        data={sampleData}
        stylingRules={stylingRules}
        paramValues={paramValues}
      />,
    );
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
  });

  describe("duplicate node names (#1667)", () => {
    // ECharts keys sankey nodes by name and throws from its layout on a
    // duplicate ("Cannot set properties of undefined (setting 'dataIndex')").
    // The app's transform already dedupes; the component must too, for
    // direct callers and the external chart-plugin seam.
    const mine = () =>
      mockSetOption.mock.calls
        .map((c) => c[0])
        .find((o) => o?.series?.[0]?.type === "sankey");

    it("collapses duplicate node names to one node each", () => {
      mockSetOption.mockClear();
      render(
        <SankeyChart
          data={{
            nodes: [{ name: "A" }, { name: "A" }, { name: "B" }],
            links: [{ source: "A", target: "B", value: 5 }],
          }}
        />,
      );
      expect(
        mine()?.series[0].data.map((n: { name: string }) => n.name),
      ).toEqual(["A", "B"]);
      expect(mine()?.series[0].links).toEqual([
        { source: "A", target: "B", value: 5 },
      ]);
    });

    it("still tolerates a link to a node that was not declared", () => {
      mockSetOption.mockClear();
      render(
        <SankeyChart
          data={{
            nodes: [{ name: "A" }],
            links: [{ source: "A", target: "Nope", value: 1 }],
          }}
        />,
      );
      expect(mine()?.series[0].links).toHaveLength(1);
    });
  });

  // The app's sankey transform keeps the query row under `properties` on each
  // link, and the click payload reads it off the clicked link (#1598).
  describe("keeps the caller's extra keys on each link (#1598)", () => {
    const withRows = {
      nodes: sampleData.nodes,
      links: sampleData.links.map((l) => ({
        ...l,
        properties: { dst: l.target },
      })),
    };

    it.each([
      ["plain", undefined],
      [
        "styling rules",
        [{ id: "r1", operator: ">=" as const, value: 0, color: "#f00" }],
      ],
    ])("%s", (_label, stylingRules) => {
      render(<SankeyChart data={withRows} stylingRules={stylingRules} />);
      const links = mockSetOption.mock.calls[0][0].series[0].links as Array<{
        properties?: { dst: string };
      }>;
      expect(links.map((l) => l.properties)).toEqual(
        withRows.links.map((l) => l.properties),
      );
    });
  });

  // The Hastings look (#2231)
  describe("flows, emphasis and labels", () => {
    type Series = {
      lineStyle: { color: string; opacity: number };
      itemStyle: { color: string };
      emphasis: {
        focus: string;
        lineStyle: { color: string };
      };
      label: {
        position: string;
        textBorderColor: string;
        textBorderWidth: number;
        formatter: (p: { name: string; value: number }) => string;
      };
      levels: { depth: number; label: { position: string } }[];
      left: number;
      right: number;
    };
    const series = (): Series => mockSetOption.mock.calls[0][0].series[0];

    const nodeColors = () =>
      (
        series() as unknown as { data: { itemStyle: { color: string } }[] }
      ).data.map((n) => n.itemStyle.color);

    it("gives each node the next Hastings colour, in palette order", () => {
      render(<SankeyChart data={sampleData} />);
      expect(nodeColors()).toEqual(HASTINGS_LIGHT.slice(0, 3));
    });

    it("gives the nodes the Hastings dark colours in dark mode", () => {
      document.documentElement.classList.add("dark");
      try {
        render(<SankeyChart data={sampleData} />);
        expect(nodeColors()).toEqual(HASTINGS_DARK.slice(0, 3));
      } finally {
        document.documentElement.classList.remove("dark");
      }
    });

    it("takes the node colours from the widget's chosen palette", () => {
      render(<SankeyChart data={sampleData} colorPalette="tableau" />);
      expect(nodeColors()).toEqual(resolveSeriesPalette("tableau").slice(0, 3));
      expect(nodeColors()).not.toEqual(HASTINGS_LIGHT.slice(0, 3));
    });

    it("draws each flow in its source node's colour at 50%", () => {
      render(<SankeyChart data={sampleData} />);
      expect(series().lineStyle.color).toBe("source");
      expect(series().lineStyle.opacity).toBe(0.5);
    });

    it("traces the whole path on hover without recolouring it", () => {
      render(<SankeyChart data={sampleData} />);
      expect(series().emphasis.focus).toBe("trajectory");
      expect(series().emphasis.lineStyle.color).toBeUndefined();
    });

    it("puts depth 0 labels on the left and every other depth on the right", () => {
      render(<SankeyChart data={sampleData} />);
      expect(series().label.position).toBe("right");
      expect(series().levels).toEqual([
        { depth: 0, label: { position: "left" } },
      ]);
    });

    it("haloes labels in the card colour and prints the value beside the name", () => {
      render(<SankeyChart data={sampleData} />);
      expect(series().label.textBorderColor).toBe("#ffffff");
      expect(series().label.textBorderWidth).toBe(3);
      expect(series().label.formatter({ name: "A", value: 12345 })).toBe(
        "A {v|12.3K}",
      );
    });

    it("cuts a long edge name to the 30% cap, keeping its value", () => {
      measured.width = 400;
      const long = "An extraordinarily long source name for an edge";
      render(
        <SankeyChart
          data={{
            nodes: [{ name: long }, { name: "B" }],
            links: [{ source: long, target: "B", value: 12345 }],
          }}
        />,
      );
      const label = series().label.formatter({ name: long, value: 12345 });
      expect(label).toMatch(/^.+… \{v\|12\.3K\}$/);
      expect(label.length).toBeLessThan(long.length);
      expect(series().left).toBeLessThanOrEqual(Math.ceil(400 * 0.3) + 16);
      // A name that fits is left whole.
      expect(series().label.formatter({ name: "B", value: 1 })).toBe("B {v|1}");
    });

    it("cuts a middle-column label to the gap between columns (#2708)", () => {
      // Five columns on 800px: the gap (~150px) is under the 30% cap (240px).
      measured.width = 800;
      const mid = "A fairly long middle column name";
      render(
        <SankeyChart
          data={{
            nodes: ["A", mid, "C", "D", "E"].map((name) => ({ name })),
            links: [
              { source: "A", target: mid, value: 5 },
              { source: mid, target: "C", value: 5 },
              { source: "C", target: "D", value: 5 },
              { source: "D", target: "E", value: 5 },
            ],
          }}
        />,
      );
      const label: string = series().label.formatter({ name: mid, value: 5 });
      // The name part, with its value, fits the gap between columns:
      // (plot - nodeWidth) / 4 - nodeWidth - 8.
      const { left, right } = series();
      const gap = (800 - left - right - 20) / 4 - 28;
      const text = label.split(" {v|")[0];
      expect(text).toMatch(/…$/);
      expect(measureTextWidth(`${text} 5`, 12)).toBeLessThanOrEqual(gap);
    });

    it("drops a middle-column label when the gap cannot hold one character (#2708)", () => {
      // Seven columns on 400px leave ~22px between them.
      measured.width = 400;
      const names = ["A", "Bb", "Cc", "Dd", "Ee", "Ff", "G"];
      render(
        <SankeyChart
          data={{
            nodes: names.map((name) => ({ name })),
            links: names
              .slice(1)
              .map((target, i) => ({ source: names[i], target, value: 5 })),
          }}
        />,
      );
      const formatter = series().label.formatter;
      expect(formatter({ name: "Cc", value: 5 })).toBe("");
      // The first and last columns keep theirs.
      expect(formatter({ name: "A", value: 5 })).toBe("A {v|5}");
      expect(formatter({ name: "G", value: 5 })).toBe("G {v|5}");
    });

    it("rejects a label with no room before measuring its name (#2708)", () => {
      // Fifteen columns on 300px leave a negative gap; a 2,000-character
      // name must not be cut one character at a time to find that out.
      measured.width = 300;
      const long = "C".repeat(2000);
      const names = Array.from({ length: 15 }, (_, i) =>
        i === 2 ? long : `N${i}`,
      );
      render(
        <SankeyChart
          data={{
            nodes: names.map((name) => ({ name })),
            links: names
              .slice(1)
              .map((target, i) => ({ source: names[i], target, value: 5 })),
          }}
        />,
      );
      const formatter = series().label.formatter;
      vi.mocked(measureTextWidth).mockClear();
      expect(formatter({ name: long, value: 5 })).toBe("");
      expect(vi.mocked(measureTextWidth).mock.calls.length).toBeLessThan(5);
    });

    it("keeps a short middle label that fits the gap whole (#2708)", () => {
      // The same ~22px gap holds "C 5" uncut, though not "C… 5": the check
      // measures the label as drawn, not a one-character-plus-ellipsis guess.
      measured.width = 400;
      const names = ["A", "B", "C", "D", "E", "F", "G"];
      render(
        <SankeyChart
          data={{
            nodes: names.map((name) => ({ name })),
            links: names
              .slice(1)
              .map((target, i) => ({ source: names[i], target, value: 5 })),
          }}
        />,
      );
      expect(series().label.formatter({ name: "C", value: 5 })).toBe("C {v|5}");
    });

    it("leaves room for the labels that stick out of the plot", () => {
      // sampleData: source "A" sits on the left, sink "C" on the right.
      render(<SankeyChart data={sampleData} />);
      expect(series().left).toBeGreaterThan(0);
      expect(series().right).toBeGreaterThan(0);
    });
  });
});

// What ECharts draws, not what the option says (#2786).
describe("SankeyChart vertical, drawn (#2786)", () => {
  type Box = { x: number; y: number; width: number; height: number };
  type Drawn = {
    type: string;
    cursor: string;
    style: { text?: string };
    transform: number[] | null;
    parent: unknown;
    getBoundingRect(): {
      clone(): Box & { applyTransform(m: number[] | null): void };
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  type Link = { source: string; target: string; value: number };

  /** Each value flows from its name into the last name: a row over a sink. */
  const intoLast = (names: string[], values: number[]): Link[] =>
    values.map((value, i) => ({
      source: names[i],
      target: names[names.length - 1],
      value,
    }));

  async function draw(names: string[], links: Link[], width: number) {
    measured.width = width;
    render(
      <SankeyChart
        orient="vertical"
        data={{ nodes: names.map((name) => ({ name })), links }}
      />,
    );
    const option = mockSetOption.mock.calls[0][0];
    const echarts =
      await vi.importActual<typeof import("echarts/core")>("echarts/core");
    const { SankeyChart: Sankey } = await import("echarts/charts");
    const { SVGRenderer } = await import("echarts/renderers");
    echarts.use([Sankey, SVGRenderer]);
    // ECharts measures as the component does, as in a browser with one face.
    echarts.setPlatformAPI({
      measureText: (text) => ({ width: measureTextWidth(text ?? "", 12) }),
    });
    const chart = echarts.init(null, undefined, {
      renderer: "svg",
      ssr: true,
      width,
      height: 400,
    });
    chart.setOption({ ...option, animation: false });
    const list = chart
      .getZr()
      .storage.getDisplayList(true) as unknown as Drawn[];
    // A label's name and value are two spans: one box per label.
    const byLabel = new Map<unknown, { text: string; box: Box }>();
    for (const e of list) {
      if (e.type !== "tspan" || !e.style.text?.trim()) continue;
      const box = e.getBoundingRect().clone();
      box.applyTransform(e.transform);
      const seen = byLabel.get(e.parent);
      if (!seen) {
        byLabel.set(e.parent, { text: e.style.text, box });
        continue;
      }
      const x = Math.min(seen.box.x, box.x);
      const y = Math.min(seen.box.y, box.y);
      byLabel.set(e.parent, {
        text: seen.text + e.style.text,
        box: {
          x,
          y,
          width: Math.max(seen.box.x + seen.box.width, box.x + box.width) - x,
          height:
            Math.max(seen.box.y + seen.box.height, box.y + box.height) - y,
        },
      });
    }
    const labels = [...byLabel.values()];
    const rects = list.filter((e) => e.type === "rect");
    const nodes = rects.map((e) => {
      const box = e.getBoundingRect().clone();
      box.applyTransform(e.transform);
      return box;
    });
    chart.dispose();
    return {
      labels,
      text: labels.map((l) => l.text).join("|"),
      nodes,
      nodeGap: (option.series[0] as { nodeGap: number }).nodeGap,
      nodeCursors: rects.map((e) => e.cursor),
    };
  }

  const overlap = (a: Box, b: Box) =>
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height;

  const regions = [
    "West Coast US",
    "East Coast US",
    "Northern Europe",
    "Southern Europe",
    "South East Asia",
    "Latin America",
    "Everything sold",
  ];
  const sold = [60, 50, 40, 30, 20, 10];
  const cases: [string, string[], number[]][] = [
    ["short names", ["a", "b", "c", "d", "e", "All"], [9, 8, 7, 6, 5]],
    ["long names", regions, sold],
    // The third source is thinner than one character of its label.
    ["a sliver", ["Alpha", "Beta", "Sliver", "Total"], [500, 400, 1]],
  ];

  describe.each([1000, 360])("on a %ipx card", (width) => {
    it.each(cases)(
      "keeps %s apart and on the card",
      async (_name, names, values) => {
        const { labels } = await draw(names, intoLast(names, values), width);
        expect(labels.length).toBeGreaterThan(0);
        const outside = labels.filter(
          ({ box }) => box.x < 0 || box.y < 0 || box.x + box.width > width,
        );
        expect(outside.map((l) => l.text)).toEqual([]);
        const clashes = labels.flatMap((a, i) =>
          labels
            .slice(i + 1)
            .filter((b) => overlap(a.box, b.box))
            .map((b) => `${a.text} / ${b.text}`),
        );
        expect(clashes).toEqual([]);
      },
    );
  });

  // Three rows: the labels are only as wide as the drawn node allows if the
  // component puts every node in the row ECharts puts it in.
  const [from, mid, end, early] = ["from ", "mid ", "end ", "early "].map(
    (start) => start + "x".repeat(80),
  );
  const link = (source: string, target: string, value: number): Link => ({
    source,
    target,
    value,
  });

  it.each([
    [
      "a middle row and a link to no node",
      [
        link(from, mid, 60),
        link(mid, end, 60),
        link(from, early, 40),
        link(mid, "undeclared", 500),
      ],
    ],
    // The sink that stops early counts in the last row, the fullest.
    [
      "an early sink",
      [
        link(from, mid, 10),
        link(mid, end, 200),
        link(from, end, 100),
        link(from, early, 190),
      ],
    ],
  ])("fits each label to its drawn node, with %s", async (_name, links) => {
    const names = [from, mid, end, early];
    const { labels, nodes, nodeGap } = await draw(names, links, 360);
    expect(labels).toHaveLength(names.length);
    const centre = (b: Box) => b.x + b.width / 2;
    for (const { text, box } of labels) {
      // A label sits centred over its node.
      const node = nodes.find((n) => Math.abs(centre(n) - centre(box)) < 1)!;
      const room = node.width + nodeGap - 4;
      const used = measureTextWidth(text, 12);
      expect(used).toBeLessThanOrEqual(room + 0.5);
      // Cut by no more than the node asks: under two characters to spare.
      expect(used).toBeGreaterThan(room - 16);
    }
  });

  it("cuts a long name with an ellipsis and keeps its value", async () => {
    const { text } = await draw(regions, intoLast(regions, sold), 800);
    expect(text).toContain("…");
    expect(text).toContain(" 60");
  });

  it("drops the label of a node too thin for one character", async () => {
    const names = ["Alpha", "Sliver", "Total"];
    const { text } = await draw(names, intoLast(names, [500, 1]), 800);
    expect(text).toContain("Alpha");
    expect(text).not.toContain("Sli");
  });

  // ECharts drags sankey nodes by default, under a "move" cursor.
  it("leaves its nodes in place, under the click cursor", async () => {
    const names = ["A", "B"];
    const { nodeCursors } = await draw(names, intoLast(names, [1]), 800);
    expect(nodeCursors).toEqual(["pointer", "pointer"]);
  });
});
