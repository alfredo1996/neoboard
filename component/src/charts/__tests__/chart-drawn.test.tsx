import type { ReactElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { BarChart } from "../bar-chart";
import { LineChart } from "../line-chart";
import { registerNeoboardThemes } from "../theme";
import type { StylingRule } from "../styling-rule";

/**
 * #2778 — what ECharts really draws, not only the option: the option the chart
 * builds is rendered again through real ECharts (SSR SVG) and measured.
 */
// vitest.setup.ts stubs these modules for every test; this one needs the real ones.
vi.unmock("echarts/charts");
vi.unmock("echarts/components");
vi.unmock("echarts/renderers");

const setOption = vi.hoisted(() => vi.fn());
vi.mock("echarts/core", () => {
  const chart = () => ({
    setOption,
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
    getZr: () => ({ on: vi.fn(), off: vi.fn(), setCursorStyle: vi.fn() }),
  });
  return { use: vi.fn(), init: vi.fn(chart), registerTheme: vi.fn() };
});

const size = vi.hoisted(() => ({ width: 600, height: 300 }));
vi.mock("@/hooks/useContainerSize", () => ({
  useContainerSize: () => ({ ...size, containerRef: { current: null } }),
}));

const echarts =
  await vi.importActual<typeof import("echarts/core")>("echarts/core");
const charts = await import("echarts/charts");
const components = await import("echarts/components");
const { SVGRenderer } = await import("echarts/renderers");
const { LabelLayout } = await import("echarts/features");
echarts.use([
  SVGRenderer,
  LabelLayout,
  charts.BarChart,
  charts.LineChart,
  components.GridComponent,
  components.LegendComponent,
  components.MarkLineComponent,
  components.VisualMapComponent,
]);
registerNeoboardThemes(echarts.registerTheme);

interface Box {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

// ECharts keeps every instance until it is disposed.
const drawnCharts: { dispose(): void }[] = [];
afterEach(() => {
  for (const chart of drawnCharts.splice(0)) chart.dispose();
});

/** Render the element, then draw its option for real. */
function draw(element: ReactElement, theme = "neoboard-light") {
  cleanup();
  setOption.mockClear();
  render(element);
  const chart = echarts.init(null as never, theme, {
    renderer: "svg",
    ssr: true,
    ...size,
  });
  drawnCharts.push(chart);
  chart.setOption({ ...setOption.mock.calls.at(-1)![0], animation: false });
  chart.renderToSVGString();
  const shown = chart
    .getZr()
    .storage.getDisplayList(true)
    .filter((el) => !el.ignore && !el.invisible);
  const texts: Box[] = shown
    .filter((el) => el.type === "tspan")
    .map((el) => {
      const rect = el.getBoundingRect().clone();
      if (el.transform) rect.applyTransform(el.transform);
      const { text, fontSize, font } = el.style as {
        text: string;
        fontSize?: number;
        font?: string;
      };
      const size0 = fontSize === 0 || /(^| )0px/.test(font ?? "");
      return { text: size0 ? "" : String(text), ...rect };
    })
    .filter((b) => b.text);
  const find = (text: string) => texts.find((b) => b.text === text);
  return { chart, shown, texts, find };
}

const inside = (b: Box) =>
  b.x >= -0.5 &&
  b.y >= -0.5 &&
  b.x + b.width <= size.width + 0.5 &&
  b.y + b.height <= size.height + 0.5;

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

beforeEach(() => {
  size.width = 600;
  size.height = 300;
});

describe("a line coloured by one threshold, as drawn (#2778)", () => {
  const RED = "#ff0000";
  const BLUE = "#0000ff";
  const rule = (operator: string, value: number, color: string) =>
    ({ id: operator, operator, value, color }) as StylingRule;

  /** The stroke colour the line's gradient has at a value's pixel. */
  function strokeAt(chart: ReturnType<typeof draw>, value: number) {
    const line = chart.shown.find((el) => el.type === "ec-polyline")!;
    const g = (
      line as unknown as {
        style: {
          stroke: {
            y: number;
            y2: number;
            colorStops: { offset: number; color: string }[];
          };
        };
      }
    ).style.stroke;
    const py = chart.chart.convertToPixel({ yAxisIndex: 0 }, value) as number;
    const t = (py - g.y) / (g.y2 - g.y);
    const after = g.colorStops.findIndex((s) => s.offset >= t);
    const stop = g.colorStops.at(after)!;
    return stop.color;
  }

  const cases: Array<
    [string, StylingRule[], number[], number, string, string]
  > = [
    // name, rules, values, threshold, colour below, colour above
    [
      "both rules",
      [rule(">=", 100, RED), rule("<", 100, BLUE)],
      [0, 50, 150, 200],
      100,
      BLUE,
      RED,
    ],
    [
      "large values",
      [rule(">=", 1e9, RED), rule("<", 1e9, BLUE)],
      [0, 5e8, 3e9, 4e9],
      1e9,
      BLUE,
      RED,
    ],
    [
      "a threshold tiny beside the data",
      [rule(">=", 1, RED), rule("<", 1, BLUE)],
      [-1e9, 0, 5e8, 1e9],
      1,
      BLUE,
      RED,
    ],
  ];

  for (const x of [
    ["Jan", "Feb", "Mar", "Apr"],
    ["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04"],
  ]) {
    it.each(cases)(
      `%s on the x axis starting ${x[0]}`,
      (_name, rules, values, threshold, below, above) => {
        const data = x.map((label, i) => ({ x: label, y: values[i] }));
        const drawn = draw(<LineChart data={data} stylingRules={rules} />);
        const span = Math.max(...values) - Math.min(...values);
        expect(strokeAt(drawn, threshold - span / 20)).toBe(below);
        expect(strokeAt(drawn, threshold + span / 20)).toBe(above);
      },
    );
  }

  it("keeps a lone >= rule's colour above the threshold only", () => {
    const data = [0, 50, 150, 200].map((y, i) => ({ x: `p${i}`, y }));
    const drawn = draw(
      <LineChart data={data} stylingRules={[rule(">=", 100, RED)]} />,
    );
    expect(strokeAt(drawn, 160)).toBe(RED);
    expect(strokeAt(drawn, 40)).not.toBe(RED);
  });
});

const revenue = [
  { label: "North America", value: 1200 },
  { label: "Europe", value: 800 },
];

describe("axis titles lie inside the card (#2778)", () => {
  it.each([
    ["wide", 600, 300, undefined],
    ["small", 320, 220, undefined],
    ["rotated labels", 320, 220, 45],
  ])("vertical bar, %s", (_name, width, height, rotation) => {
    Object.assign(size, { width, height });
    const { texts, find } = draw(
      <BarChart
        data={revenue}
        xAxisLabel="Region"
        yAxisLabel="Revenue ($)"
        axisLabelRotation={rotation}
      />,
    );
    for (const title of ["Revenue ($)", "Region"]) {
      const box = find(title)!;
      expect(inside(box), title).toBe(true);
      expect(texts.filter((t) => t !== box && overlap(t, box))).toEqual([]);
    }
  });
});

describe("reference lines, as drawn (#2778)", () => {
  const ref = (value: number, label: string) =>
    JSON.stringify([{ value, label }]);

  it.each([
    [1000, 600, 300],
    [1200, 320, 180],
  ])(
    "horizontal bar: the label of a line at %i is clear of the ticks",
    (value, width, height) => {
      Object.assign(size, { width, height });
      const { texts, find } = draw(
        <BarChart
          data={revenue}
          orientation="horizontal"
          referenceLines={ref(value, "Target 1k")}
        />,
      );
      const label = find("Target 1k")!;
      expect(inside(label)).toBe(true);
      expect(label.y).toBeLessThan(size.height / 4);
      expect(texts.filter((t) => t !== label && overlap(t, label))).toEqual([]);
    },
  );

  const long = "Annual sustainability target agreed with the board for 2026";
  const three = [
    { label: "North America", value: 1200 },
    { label: "Europe", value: 800 },
    { label: "Asia", value: 300 },
  ];

  it.each([
    [50, 380, 250],
    [500, 380, 250],
    [1150, 380, 250],
    [500, 600, 300],
    [500, 320, 220],
  ])(
    "horizontal bar: a long label at %i on %ix%i leaves the plot alone",
    (value, width, height) => {
      Object.assign(size, { width, height });
      const bar = (referenceLines?: string) =>
        draw(
          <BarChart
            data={three}
            orientation="horizontal"
            referenceLines={referenceLines}
          />,
        );
      const plotWidth = ({ chart }: ReturnType<typeof draw>) =>
        (chart.convertToPixel({ xAxisIndex: 0 }, 1200) as number) -
        (chart.convertToPixel({ xAxisIndex: 0 }, 0) as number);
      const plain = plotWidth(bar());
      const drawn = bar(ref(value, long));
      expect(plotWidth(drawn)).toBeGreaterThan(plain - 8);
      const label = drawn.texts.find((t) => t.text.startsWith("Annual"))!;
      expect(inside(label)).toBe(true);
      expect(
        drawn.texts.filter((a) =>
          drawn.texts.some((b) => a !== b && overlap(a, b)),
        ),
      ).toEqual([]);
    },
  );

  const low = [
    { x: "a", y: 3500 },
    { x: "b", y: 100 },
  ];
  const bars = low.map((d) => ({ label: d.x, value: d.y }));

  it.each([
    ["line", <LineChart data={low} referenceLines={ref(9500, "T")} />],
    ["bar", <BarChart data={bars} referenceLines={ref(9500, "T")} />],
    [
      "horizontal bar",
      <BarChart
        data={bars}
        orientation="horizontal"
        referenceLines={ref(9500, "T")}
      />,
    ],
    [
      "line, first series on the right axis",
      <LineChart
        data={low}
        rightAxisSeries={["y"]}
        referenceLines={ref(9500, "T")}
      />,
    ],
  ])("%s: the value axis reaches a target above the data", (name, el) => {
    const { texts, find } = draw(el);
    expect(find("T")).toBeDefined();
    // Still a round last tick, not the 9500 itself.
    expect(texts.map((t) => t.text)).toContain("10K");
    expect(inside(find("T")!), name).toBe(true);
  });

  it("reaches a target below the data too", () => {
    const { find } = draw(
      <BarChart data={bars} referenceLines={ref(-500, "T")} />,
    );
    expect(find("T")).toBeDefined();
  });

  it("leaves percent mode ending at 100", () => {
    const { texts } = draw(
      <BarChart
        data={bars}
        stackMode="percent"
        referenceLines={ref(500, "T")}
      />,
    );
    const ticks = texts.filter((t) => t.text.endsWith("%"));
    expect(ticks.at(-1)!.text).toBe("100%");
  });
});

describe("several reference labels, as drawn (#2778)", () => {
  const categories = [
    { label: "North America", value: 1200 },
    { label: "Europe", value: 800 },
    { label: "Asia", value: 300 },
  ];
  const points = categories.map((d) => ({ x: d.label, y: d.value }));
  const charts = {
    "vertical bar": (refs: string) => (
      <BarChart data={categories} referenceLines={refs} />
    ),
    "horizontal bar": (refs: string) => (
      <BarChart
        data={categories}
        orientation="horizontal"
        referenceLines={refs}
      />
    ),
    line: (refs: string) => <LineChart data={points} referenceLines={refs} />,
  };
  const spreads = {
    close: [500, 520, 540],
    "either side of the middle": [300, 900, 600],
    "far apart": [50, 1150, 600],
    "near zero": [0, 10, 20],
    "near the top": [1200, 1190, 1180],
  };
  const names = {
    short: ["Min", "Goal", "Max"],
    long: [
      "Minimum accepted by the board",
      "Target agreed with the board",
      "Stretch goal for the year 2026",
    ],
  };
  const cases = Object.keys(charts).flatMap((chart) =>
    Object.keys(spreads).flatMap((spread) =>
      [1, 2, 3].flatMap((count) =>
        Object.keys(names).flatMap((length) =>
          [
            [320, 220],
            [600, 300],
          ].map(
            ([width, height]) =>
              [chart, count, spread, length, width, height] as const,
          ),
        ),
      ),
    ),
  );

  it.each(cases)(
    "%s: %i lines %s, %s labels on %ix%i",
    (chart, count, spread, length, width, height) => {
      Object.assign(size, { width, height });
      const labels = names[length as keyof typeof names].slice(0, count);
      const refs = labels.map((label, i) => ({
        value: spreads[spread as keyof typeof spreads][i],
        label,
      }));
      const { texts } = draw(
        charts[chart as keyof typeof charts](JSON.stringify(refs)),
      );
      // A truncated label keeps its first letters.
      const drawn = texts.filter((t) => /^(Mi|Go|Ma|Ta|St)/.test(t.text));
      expect(drawn).toHaveLength(count);
      for (const box of drawn) {
        expect(inside(box), box.text).toBe(true);
        expect(
          texts.filter((t) => t !== box && overlap(t, box)),
          box.text,
        ).toEqual([]);
      }
    },
  );
});

describe("line end labels, as drawn (#2778)", () => {
  const data = ["a", "b", "c"].map((x, i) => ({
    x,
    revenue: 100 + i,
    "operating cost of the whole region": 101 + i,
  }));

  it.each([
    ["one axis", 600, 300, undefined],
    ["a small card", 320, 220, undefined],
    ["a second axis", 600, 300, ["operating cost of the whole region"]],
  ])("prints each name inside the canvas: %s", (_n, width, height, right) => {
    Object.assign(size, { width, height });
    const { texts } = draw(
      <LineChart
        data={data}
        endLabel
        showLegend={false}
        rightAxisSeries={right}
      />,
    );
    const names = texts.filter((t) => /^(revenue|operating)/.test(t.text));
    expect(names).toHaveLength(2);
    // Room for the names must not eat the plot: they start past the middle.
    expect(Math.min(...names.map((b) => b.x))).toBeGreaterThan(width / 2);
    for (const box of names) {
      expect(inside(box), box.text).toBe(true);
      expect(texts.filter((t) => t !== box && overlap(t, box))).toEqual([]);
    }
  });
});

describe("line end labels against the ticks, as drawn (#2778)", () => {
  const days = ["2024-01-01", "2024-01-02", "2024-01-03"];
  const letters = ["a", "b", "c"];
  const at = (value: number) => [100, value];

  // [name, x values, each series' [earlier, last] values, ref line, width,
  //  height, end names expected]
  const cases: Array<
    [string, string[], (number | null)[][], number?, number?, number?, number?]
  > = [
    ["falling to zero, time axis", days, [at(0), at(1)]],
    [
      "falling to zero over the legend",
      letters,
      [at(0), at(1), at(2), at(3), at(4)],
      undefined,
      380,
      250,
    ],
    ["far below a target", days, [at(90), at(91), at(92)], 1000],
    [
      "far below a target, five series",
      days,
      [at(90), at(91), at(92), at(93), at(94)],
      1000,
    ],
    ["near the top", letters, [at(93), at(94), at(95)], undefined, 600, 300, 3],
    [
      "near the top on a small card",
      days,
      [at(99), at(100)],
      undefined,
      320,
      220,
      2,
    ],
    [
      "one series ends in a null",
      letters,
      [at(93), at(94), [50, null]],
      undefined,
      600,
      300,
      3,
    ],
    [
      "one series ends in a null on a small card",
      days,
      [at(95), [60, null]],
      undefined,
      320,
      220,
      2,
    ],
  ];

  it.each(cases)("%s", (_n, xs, series, target, w = 600, h = 300, shown) => {
    Object.assign(size, { width: w, height: h });
    const data = xs.map((x, row) => ({
      x,
      ...Object.fromEntries(
        series.map(([earlier, last], i) => [
          `Series ${i}`,
          row === xs.length - 1 ? last : earlier,
        ]),
      ),
    }));
    const { texts } = draw(
      <LineChart
        data={data}
        endLabel
        referenceLines={
          target ? JSON.stringify([{ value: target }]) : undefined
        }
      />,
    );
    const names = texts.filter((t) => t.text.startsWith("Series"));
    // The legend prints each name once; the rest are end names.
    const ends = names.length - series.length;
    expect(ends).toBeGreaterThanOrEqual(shown ?? 1);
    for (const box of names) {
      expect(inside(box), box.text).toBe(true);
      expect(
        texts.filter((t) => t !== box && overlap(t, box)),
        box.text,
      ).toEqual([]);
    }
  });
});

describe("stacked bar values, as drawn (#2778)", () => {
  const data = [
    { label: "B", sales: 50, cost: 50 },
    { label: "C", sales: 1, cost: 99 },
  ];

  it.each([
    ["stacked", "vertical"],
    ["stacked", "horizontal"],
    ["percent", "vertical"],
  ] as const)(
    "sits inside its own segment: %s %s",
    (stackMode, orientation) => {
      const { texts, chart } = draw(
        <BarChart
          data={data}
          showValues
          showLegend={false}
          stackMode={stackMode}
          orientation={orientation}
        />,
      );
      const [sales, cost] = ["sales", "cost"].map((_, seriesIndex) => {
        const value = seriesIndex === 0 ? 25 : 75;
        const point = orientation === "vertical" ? [0, value] : [value, "B"];
        return chart.convertToPixel({ gridIndex: 0 }, point) as number[];
      });
      const percent = stackMode === "percent";
      const fifties = texts.filter((t) => t.text === (percent ? "50.0" : "50"));
      expect(fifties).toHaveLength(2);
      const axis = orientation === "vertical" ? "y" : "x";
      const i = orientation === "vertical" ? 1 : 0;
      const centres = fifties
        .map((b) => (axis === "y" ? b.y + b.height / 2 : b.x + b.width / 2))
        .sort((a, b) => a - b);
      const middles = [sales[i], cost[i]].sort((a, b) => a - b);
      centres.forEach((c, n) =>
        expect(Math.abs(c - middles[n])).toBeLessThan(4),
      );
      // The segment of 1 is too thin to hold its number, so it prints none.
      const one = percent ? "1.0" : "1";
      expect(texts.map((t) => t.text)).not.toContain(one);
    },
  );

  it("colours the number for the fill of a rule-coloured segment", () => {
    const stylingRules = [
      { id: "a", operator: ">", value: 0, color: "#111111" },
    ] as StylingRule[];
    draw(
      <BarChart
        data={data}
        showValues
        stackMode="stacked"
        stylingRules={stylingRules}
      />,
    );
    const [first] = setOption.mock.calls.at(-1)![0].series[0].data;
    expect(first.label.color).toBe("#FFFFFF");
  });

  it("leaves an unstacked value on top of its bar", () => {
    draw(<BarChart data={data} showValues />);
    const series = setOption.mock.calls.at(-1)![0].series;
    expect(series[0].label.position).toBe("top");
    expect(series[0].labelLayout).toBeUndefined();
  });
});
