import { act, render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import * as echarts from "echarts/core";
import { SunburstChart } from "../sunburst-chart";
import { contrastRatio } from "../chart-utils";

// echarts/charts, echarts/components, echarts/renderers are mocked globally
// in vitest.setup.ts. Only echarts/core is mocked here to capture setOption.
const mockSetOption = vi.fn();
const mockOn = vi.fn();

vi.mock("echarts/core", () => {
  const use = vi.fn();
  const init = vi.fn(() => ({
    setOption: mockSetOption,
    getOption: () => ({}),
    resize: vi.fn(),
    dispose: vi.fn(),
    on: mockOn,
    off: vi.fn(),
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
    getZr: () => ({ on: vi.fn(), off: vi.fn(), setCursorStyle: vi.fn() }),
  }));
  const registerTheme = vi.fn();
  return { use, init, registerTheme, default: { use, init, registerTheme } };
});

const measured = { width: 0, height: 0 };
vi.mock("@/hooks/useContainerSize", () => ({
  useContainerSize: () => ({ ...measured, containerRef: vi.fn() }),
}));

const sampleData = [
  {
    name: "Root",
    value: 100,
    children: [
      { name: "A", value: 40 },
      { name: "B", value: 60 },
    ],
  },
];

const flatData = [
  { name: "X", value: 30 },
  { name: "Y", value: 70 },
];

const catalogue = [
  {
    name: "Home",
    children: [
      {
        name: "Furniture",
        children: [
          { name: "Desk", value: 5 },
          { name: "Chair", value: 3 },
        ],
      },
      { name: "Decor", children: [{ name: "Rug", value: 2 }] },
    ],
  },
  { name: "Audio", children: [{ name: "Headphones", value: 4 }] },
];

type Node = { name: string; children?: Node[] };
const depthOf = (nodes: Node[]): number =>
  nodes.length
    ? 1 + Math.max(0, ...nodes.map((n) => depthOf(n.children ?? [])))
    : 0;
const lastOption = () => mockSetOption.mock.calls.at(-1)![0];
const clickHandler = () =>
  mockOn.mock.calls.filter((c) => c[0] === "click").at(-1)![1] as (
    e: unknown,
  ) => void;
const click = (...path: string[]) =>
  act(() =>
    clickHandler()({
      componentType: "series",
      treePathInfo: [{ name: "" }, ...path.map((name) => ({ name }))],
    }),
  );

describe("SunburstChart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    measured.width = 0;
    measured.height = 0;
  });

  it("renders without errors", () => {
    render(<SunburstChart data={sampleData} />);
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
  });

  it("handles empty data with a No data title", () => {
    render(<SunburstChart data={[]} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.title.text).toBe("No data");
  });

  it("sets sunburst type on series", () => {
    render(<SunburstChart data={sampleData} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].type).toBe("sunburst");
  });

  it("omits the emphasis block when highlightOnHover is disabled", () => {
    render(<SunburstChart data={sampleData} highlightOnHover={false} />);
    const series = mockSetOption.mock.calls[0][0].series[0];
    expect(series.emphasis).toEqual({});
  });

  it("shows loading state", () => {
    render(<SunburstChart data={sampleData} loading />);
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
  });

  it("shows error state", () => {
    render(<SunburstChart data={sampleData} error={new Error("Fail")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Fail");
  });

  // --- styling rules ---

  it("applies styling rule color to flat items that match rule", () => {
    const stylingRules = [
      { id: "r1", operator: ">=" as const, value: 50, color: "#ff0000" },
    ];
    render(<SunburstChart data={flatData} stylingRules={stylingRules} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    const seriesData = optionsCall.series[0].data;
    // Y has value 70 which is >= 50
    const itemY = seriesData.find((d: { name: string }) => d.name === "Y");
    // Nudged until its label reads, hue kept (red stays red).
    expect(itemY?.itemStyle?.color).not.toBe("#ff0000");
    expect(
      contrastRatio(itemY?.itemStyle?.color, itemY?.label?.color),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("does not apply color when value does not match styling rule", () => {
    const stylingRules = [
      { id: "r1", operator: ">=" as const, value: 50, color: "#ff0000" },
    ];
    render(<SunburstChart data={flatData} stylingRules={stylingRules} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    const seriesData = optionsCall.series[0].data;
    // X has value 30 which is < 50
    const itemX = seriesData.find((d: { name: string }) => d.name === "X");
    expect(itemX?.itemStyle?.color).toBe("#C47C08"); // the palette, not the rule
  });

  it("keeps each item's name and value when it paints them", () => {
    render(<SunburstChart data={flatData} />);
    const data = mockSetOption.mock.calls[0][0].series[0].data;
    expect(
      data.map((d: { name: string; value: number }) => [d.name, d.value]),
    ).toEqual([
      ["X", 30],
      ["Y", 70],
    ]);
  });

  it("accepts paramValues prop without error", () => {
    const stylingRules = [
      { id: "r1", operator: ">=" as const, value: 30, color: "#00ff00" },
    ];
    const paramValues = { threshold: 30 };
    render(
      <SunburstChart
        data={flatData}
        stylingRules={stylingRules}
        paramValues={paramValues}
      />,
    );
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
  });

  describe("native drill vs a configured click action (#1596)", () => {
    it("drills by its own state, not ECharts' root-to-node, with no click action", () => {
      render(<SunburstChart data={sampleData} />);
      const option = mockSetOption.mock.calls[0][0];
      expect(option.series[0].nodeClick).toBe(false);
    });

    it("suppresses native drill when a click action is configured", () => {
      // Otherwise one click both fires the action and moves the view.
      render(<SunburstChart data={sampleData} onClick={() => {}} />);
      const option = mockSetOption.mock.calls[0][0];
      expect(option.series[0].nodeClick).toBe(false);
    });
  });

  describe("lone root and thin slices (#1592-adjacent, W2-02)", () => {
    it("draws a lone root's children as the rings, not the root itself", () => {
      // The transform keeps the wrapper because circle packing needs its name
      // as a breadcrumb; showing it here would paint every arc as tints of one
      // hue.
      render(
        <SunburstChart
          data={[
            {
              name: "All",
              children: [
                { name: "Drama", value: 3 },
                { name: "Comedy", value: 2 },
              ],
            },
          ]}
        />,
      );
      const option = mockSetOption.mock.calls[0][0];
      expect(
        option.series[0].data.map((d: { name: string }) => d.name),
      ).toEqual(["Drama", "Comedy"]);
    });

    it("counts the drawn rings in the screen-reader description", () => {
      render(
        <SunburstChart
          data={[
            {
              name: "All",
              children: [
                { name: "Drama", value: 3 },
                { name: "Comedy", value: 2 },
              ],
            },
          ]}
        />,
      );
      expect(
        screen.getByLabelText(/2 top-level segments/i),
      ).toBeInTheDocument();
    });

    it("no longer inflates thin slices to a 5-degree minimum", () => {
      // minAngle: 5 made anything under ~1.4% of the total look larger than it
      // is, and enough of them wrapped the ring past 360 degrees.
      render(<SunburstChart data={sampleData} />);
      const option = mockSetOption.mock.calls[0][0];
      expect(option.series[0].minAngle).toBeUndefined();
    });
  });

  describe("rings and drill (#2231)", () => {
    it("draws two rings first when there is no click action", () => {
      render(<SunburstChart data={catalogue} />);
      expect(depthOf(lastOption().series[0].data)).toBe(2);
    });

    it("sizes the two-ring overview's arcs from leaf values", () => {
      render(<SunburstChart data={catalogue} />);
      const home = lastOption().series[0].data[0];
      expect(home.children.map((c: { value: number }) => c.value)).toEqual([
        8, 2,
      ]);
    });

    it("drills after a refresh dropped the node it was drilled into", () => {
      const toys = { name: "Toys", children: [{ name: "Lego", value: 1 }] };
      const { rerender } = render(
        <SunburstChart data={[...catalogue, toys]} />,
      );
      click("Home");
      rerender(<SunburstChart data={[catalogue[1], toys]} />);
      click("Audio");
      expect(lastOption().series[0].data.map((d: Node) => d.name)).toEqual([
        "Headphones",
      ]);
    });

    it("draws every ring when a click action is configured", () => {
      render(<SunburstChart data={catalogue} onClick={() => {}} />);
      expect(depthOf(lastOption().series[0].data)).toBe(3);
    });

    it("hands the click to the action and never drills when one is configured", () => {
      const onClick = vi.fn();
      render(<SunburstChart data={catalogue} onClick={onClick} />);
      click("Home");
      expect(onClick).toHaveBeenCalledTimes(1);
      expect(lastOption().series[0].data.map((d: Node) => d.name)).toEqual([
        "Home",
        "Audio",
      ]);
    });

    it("a click goes one level down, and the centre one level up", () => {
      render(<SunburstChart data={catalogue} />);
      const names = () => lastOption().series[0].data.map((d: Node) => d.name);

      click("Home");
      expect(names()).toEqual(["Furniture", "Decor"]);
      expect(depthOf(lastOption().series[0].data)).toBe(2);

      click("Furniture");
      expect(names()).toEqual(["Desk", "Chair"]);

      // A product has nowhere to go.
      click("Desk");
      expect(names()).toEqual(["Desk", "Chair"]);

      const [, centre] = lastOption().graphic;
      expect(centre.onclick).toBeTypeOf("function");
      act(() => centre.onclick());
      expect(names()).toEqual(["Furniture", "Decor"]);
      act(() => lastOption().graphic[1].onclick());
      expect(names()).toEqual(["Home", "Audio"]);
    });

    it("starts a fresh chart instance per view, so no blur outlives a drill", () => {
      render(<SunburstChart data={catalogue} />);
      const inits = () => (vi.mocked(echarts.init) as Mock).mock.calls.length;
      const before = inits();
      click("Home");
      expect(inits()).toBe(before + 1);
    });

    it("the centre shows the total alone, with no automatic label, and goes inert at the top", () => {
      render(<SunburstChart data={catalogue} />);
      const [text, hit] = lastOption().graphic;
      expect(text.style.text).toBe("{a|14}");
      expect(text.style.text).not.toContain("Total");
      expect(hit.silent).toBe(true);
      click("Home");
      expect(lastOption().graphic[0].style.text).toBe(
        "{n|Home}\n{a|10}\n{c|← back}",
      );
      expect(lastOption().graphic[1].silent).toBe(false);
    });

    it("shows the author's centre text under the total", () => {
      render(<SunburstChart data={catalogue} sunburstCenterText="revenue" />);
      expect(lastOption().graphic[0].style.text).toBe("{a|14}\n{b|revenue}");
    });

    it("keeps a click-action chart's centre as a plain total", () => {
      render(<SunburstChart data={catalogue} onClick={() => {}} />);
      expect(lastOption().graphic[1].silent).toBe(true);
    });
  });

  describe("labels and colours (#2231)", () => {
    it("lays labels level and hides them where they do not fit", () => {
      render(<SunburstChart data={catalogue} />);
      const levels = lastOption().series[0].levels;
      expect(levels[1].label.rotate).toBe(0);
      expect(levels[2].label.rotate).toBe(0);
      expect(levels[2].label.minAngle).toBeGreaterThan(0);
    });

    it("drops first-ring labels on arcs shorter than a line of text (#2708)", () => {
      // 400px, hole 20%, two rings: ring 1 spans 20-52% of 200px, mid radius
      // 72px. A 12px line needs ~17px of arc there: 14 degrees, not the outer
      // rings' 12 (and not 8, which is ~10px).
      measured.width = 400;
      measured.height = 400;
      render(<SunburstChart data={catalogue} />);
      const levels = lastOption().series[0].levels;
      expect(levels[1].label.minAngle).toBe(14);
      expect(levels[2].label.minAngle).toBe(12);
    });

    it("truncates a first-ring label to the ring's thickness (#2708)", () => {
      // 400px, hole 20%, two rings: ring 1 spans 20-52% of 200px = 64px.
      measured.width = 400;
      measured.height = 400;
      render(<SunburstChart data={catalogue} />);
      const { label } = lastOption().series[0].levels[1];
      expect(label.overflow).toBe("truncate");
      expect(label.ellipsis).toBe("…");
      expect(label.width).toBeGreaterThan(0);
      expect(label.width).toBeLessThanOrEqual(64);
    });

    it("cuts a label to its own arc where the text runs along it, at 6 o'clock (#2708)", () => {
      // 10 equal first-ring segments at 400px: the arc at ring 1's mid radius
      // (72px) is 2*PI*72/10 = 45px, under the 64px ring thickness.
      measured.width = 400;
      measured.height = 400;
      const ten = Array.from({ length: 10 }, (_, i) => ({
        name: `Segment ${i}`,
        value: 10,
        children: [{ name: `Leaf ${i}`, value: 10 }],
      }));
      render(<SunburstChart data={ten} />);
      const { data } = lastOption().series[0];
      // Segments 4 and 5 straddle 6 o'clock; 2 sits near 3 o'clock.
      expect(data[4].label.width).toBeLessThanOrEqual(45);
      expect(data[5].label.width).toBeLessThanOrEqual(45);
      expect(data[4].label.width).toBeGreaterThan(0);
    });

    it("keeps a label inside the ring where the arc is long but the ring is off-axis (#2708)", () => {
      // 400px: ring 1 spans 40-104px. A 90% segment centred at 162 degrees
      // has a 407px arc, but only ~112px of horizontal run inside the ring.
      measured.width = 400;
      measured.height = 400;
      render(
        <SunburstChart
          data={[
            { name: "A", value: 90, children: [{ name: "a", value: 90 }] },
            { name: "B", value: 10, children: [{ name: "b", value: 10 }] },
          ]}
        />,
      );
      expect(lastOption().series[0].data[0].label.width).toBeLessThanOrEqual(
        112,
      );
    });

    it("sizes a child by its share of the whole, not of its parent's value (#2708)", () => {
      // Parent 90 holds one child of 9: 9% of the circle. At ring 2's mid
      // radius (152px) that arc is 86px, not the 344px a 90% share gives.
      measured.width = 400;
      measured.height = 400;
      render(
        <SunburstChart
          data={[
            { name: "A", value: 90, children: [{ name: "a", value: 9 }] },
            { name: "B", value: 10 },
          ]}
        />,
      );
      const child = lastOption().series[0].data[0].children[0];
      expect(child.label.width).toBeLessThanOrEqual(86);
    });

    it("orders equal values as ECharts does: later data first when ascending (#2708)", () => {
      // asc: C, B, A (ties reversed), then D. C opens at 12 o'clock where its
      // child has room; A sits third, further round, with less.
      measured.width = 400;
      measured.height = 400;
      const kid = (n: string, v: number) => ({
        name: n,
        value: v,
        children: [{ name: `${n}1`, value: v }],
      });
      render(
        <SunburstChart
          sort="asc"
          data={[kid("A", 1), kid("B", 1), kid("C", 1), kid("D", 4)]}
        />,
      );
      const { data } = lastOption().series[0];
      const wide = (i: number) => data[i].children[0].label.width;
      expect(wide(0)).toBeLessThan(wide(2));
    });

    it("gives each segment ink or white by contrast, never the shared white", () => {
      render(<SunburstChart data={catalogue} />);
      const [home] = lastOption().series[0].data;
      // Light-theme citrine takes ink.
      expect(home.itemStyle.color).toBe("#C47C08");
      expect(home.label.color).toBe("#16181D");
    });

    it("hides the labels of rings beyond maxLabelDepth", () => {
      render(
        <SunburstChart data={catalogue} onClick={() => {}} maxLabelDepth={1} />,
      );
      const levels = lastOption().series[0].levels;
      expect(levels[1].label.show).not.toBe(false);
      expect(levels[2].label.show).toBe(false);
      expect(levels[3].label.show).toBe(false);
    });
  });
});
