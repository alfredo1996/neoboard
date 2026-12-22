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
