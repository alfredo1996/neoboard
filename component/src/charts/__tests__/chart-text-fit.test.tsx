import { render } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as core from "echarts/core";
import {
  GaugeChart,
  PieChart as EPie,
  RadarChart as ERadar,
} from "echarts/charts";
import {
  GraphicComponent,
  LegendComponent,
  RadarComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { GaugeChart as Gauge } from "../gauge-chart";
import { PieChart } from "../pie-chart";
import { RadarChart } from "../radar-chart";

// The components' options, drawn by real ECharts to SVG (#2792): what is
// asserted is where the text lands, not what was asked for.
vi.unmock("echarts/charts");
vi.unmock("echarts/components");
vi.unmock("echarts/renderers");

const mockSetOption = vi.fn();
const size = { width: 0, height: 0 };
vi.mock("@/hooks/useContainerSize", () => ({
  useContainerSize: () => ({ ...size, containerRef: vi.fn() }),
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
  return { use, init, registerTheme: vi.fn() };
});

const real = await vi.importActual<typeof core>("echarts/core");
real.use([
  GaugeChart,
  EPie,
  ERadar,
  GraphicComponent,
  LegendComponent,
  RadarComponent,
  TooltipComponent,
  SVGRenderer,
]);

interface Drawn {
  text: string;
  left: number;
  right: number;
  x: number;
  y: number;
  size: number;
}

/** Every text ECharts draws, with its extent at 0.55em a character. */
function drawSvg(element: React.ReactElement, width: number, height: number) {
  Object.assign(size, { width, height });
  render(element);
  const option = mockSetOption.mock.calls.at(-1)![0];
  const chart = real.init(null as never, null as never, {
    renderer: "svg",
    ssr: true,
    width,
    height,
  });
  chart.setOption({ ...option, animation: false });
  return chart.renderToSVGString();
}

function draw(element: React.ReactElement, width: number, height: number) {
  const svg = drawSvg(element, width, height);
  // Not parsed as XML: the font names in `style` are quoted inside quotes.
  return [...svg.matchAll(/<text ([^]*?)>([^<]*)<\/text>/g)].map(
    ([, attrs, text]): Drawn => {
      const num = (re: RegExp) => Number(re.exec(attrs)?.[1] ?? 0);
      const move =
        /(?:translate\(|matrix\((?:[^ ,]+[ ,]){4})([^ ,)]+)[ ,]([^ ,)]+)/.exec(
          attrs,
        );
      const x = Number(move?.[1] ?? 0) + num(/ x="([^"]+)"/);
      const y = Number(move?.[2] ?? 0) + num(/ y="([^"]+)"/);
      const fontSize = num(/font-size:([\d.]+)px/);
      const w = text.length * fontSize * 0.55;
      const anchor = /text-anchor="(\w+)"/.exec(attrs)?.[1];
      let left = x;
      if (anchor === "middle") left = x - w / 2;
      else if (anchor === "end") left = x - w;
      return { text, left, right: left + w, x, y, size: fontSize };
    },
  );
}

beforeEach(() => mockSetOption.mockClear());

describe("gauge value (#2792)", () => {
  const value = "$1,234,567.891 USD";
  it.each([
    [280, 240],
    [390, 300],
    [190, 190],
  ])("stays inside the arc in a %ix%i card", (width, height) => {
    const texts = draw(
      <Gauge
        data={[{ name: "Revenue", value: 1234567.891 }]}
        max={2000000}
        prefix="$"
        suffix=" USD"
      />,
      width,
      height,
    );
    const figure = texts.find((t) => t.text.startsWith("$1,2"))!;
    expect(figure.text === value || figure.text.endsWith("…")).toBe(true);
    const inner = Math.min(width, height) / 2 - 12;
    expect(figure.right - figure.left).toBeLessThanOrEqual(2 * inner);
  });

  // So flat that the arc holds no text: the figure is drawn over it.
  it.each([
    [150, 60],
    [150, 50],
    [150, 40],
  ])("shows a short value in a %ix%i card", (width, height) => {
    const texts = draw(<Gauge data={[{ value: 42 }]} />, width, height);
    expect(texts.map((t) => t.text)).toContain("42");
  });

  // A one-row card draws the figure over the arc, a short one has room inside
  // it at a smaller size: neither is a reason to cut it.
  it.each([
    [150, 50, 87, "", "%", "87%"],
    [238, 50, 100, "", "%", "100%"],
    [460, 50, 1250, "", "", "1,250"],
    [266, 86, 1234.5, "$", "", "$1,234.5"],
  ])(
    "draws the value whole in a %ix%i card",
    (width, height, v, prefix, suffix, shown) => {
      const texts = draw(
        <Gauge
          data={[{ value: v }]}
          max={2000}
          prefix={prefix}
          suffix={suffix}
        />,
        width,
        height,
      );
      expect(texts.map((t) => t.text)).toContain(shown);
    },
  );

  // ECharts paints in document order: a path after the figure lies over it,
  // and on a flat card the arc ate its digits.
  it("paints the value over the arc and the threshold ticks", () => {
    const svg = drawSvg(
      <Gauge
        data={[{ value: 48250 }]}
        max={50000}
        prefix="$"
        thresholdZones={JSON.stringify([
          { value: 25000, color: "#112233" },
          { value: 50000, color: "#445566" },
        ])}
      />,
      150,
      50,
    );
    const figure = svg.indexOf(">$48,250</text>");
    expect(figure).toBeGreaterThan(-1);
    expect(svg.lastIndexOf("<path")).toBeLessThan(figure);
  });

  it("keeps the full size for a short value", () => {
    const texts = draw(<Gauge data={[{ value: 42 }]} />, 390, 300);
    expect(texts.find((t) => t.text === "42")!.size).toBe(32);
  });
});

const slices = [
  { name: "A", value: 40 },
  { name: "D", value: 38 },
];
const caption = "Total items across every category we sell";

describe("donut centre (#2792)", () => {
  it.each([
    [300, 220],
    [370, 300],
  ])("keeps the caption in the hole of a %ix%i card", (width, height) => {
    const texts = draw(
      <PieChart
        data={slices}
        donut
        showLabel={false}
        showLegend={false}
        donutCenterText={caption}
      />,
      width,
      height,
    );
    const lines = texts.filter((t) => t.size === 12);
    expect(lines).toHaveLength(2);
    expect(lines[1].text.endsWith("…")).toBe(true);
    const hole = 0.48 * (Math.min(width, height) / 2);
    for (const line of lines) {
      const reach = Math.max(
        Math.abs(line.left - width / 2),
        Math.abs(line.right - width / 2),
      );
      expect(Math.hypot(reach, line.y - height / 2)).toBeLessThan(hole);
    }
  });

  // The legend lifts the ring to 45% of the height; the text goes with it.
  it.each([
    [
      "eight slices",
      "abcdefgh".split("").map((name) => ({ name, value: 9 })),
      true,
    ],
    ["labels off", slices, false],
  ])(
    "keeps the caption in the hole under a legend, %s",
    (_, data, showLabel) => {
      const texts = draw(
        <PieChart
          data={data}
          donut
          showLabel={showLabel}
          donutCenterText={caption}
        />,
        300,
        200,
      );
      const cy = 0.45 * 200;
      const total = texts.find((t) => t.size > 12)!;
      const lines = texts.filter((t) => t.size === 12 && t.x === 150);
      expect(lines).toHaveLength(2);
      // Centred on the ring: as far above its centre as below it.
      expect((total.y + lines[1].y) / 2).toBeCloseTo(cy, -1);
      const hole = 0.48 * 100;
      for (const line of lines) {
        const reach = Math.max(
          Math.abs(line.left - 150),
          Math.abs(line.right - 150),
        );
        expect(Math.hypot(reach, line.y - cy), line.text).toBeLessThan(hole);
      }
    },
  );

  it("draws only the total in the hole when the labels are centred", () => {
    const texts = draw(
      <PieChart data={slices} donut labelPosition="center" />,
      370,
      300,
    );
    expect(texts.map((t) => t.text).filter((t) => /%/.test(t))).toEqual([]);
    expect(texts.some((t) => t.text === "78")).toBe(true);
    expect(
      mockSetOption.mock.calls.at(-1)![0].series[0].emphasis.label.show,
    ).toBe(false);
  });
});

const axes = [
  "Average delivery time",
  "On-time delivery percentage",
  "Monthly newsletter signups",
  "Warehouse stock turnover",
  "Returns",
];

describe("radar axis names (#2792)", () => {
  it.each([
    [300, 260, false],
    [360, 300, true],
    [620, 300, false],
  ])("lie inside a %ix%i card", (width, height, twoSeries) => {
    const series = [{ name: "now", values: [1, 2, 3, 4, 5] }];
    if (twoSeries) series.push({ name: "before", values: [5, 4, 3, 2, 1] });
    const texts = draw(
      <RadarChart
        data={{ indicators: axes.map((name) => ({ name, max: 10 })), series }}
      />,
      width,
      height,
    );
    expect(texts.length).toBeGreaterThanOrEqual(axes.length);
    for (const t of texts) {
      expect(t.left, t.text).toBeGreaterThanOrEqual(0);
      expect(t.right, t.text).toBeLessThanOrEqual(width);
      expect(t.y - t.size / 2, t.text).toBeGreaterThanOrEqual(0);
      expect(t.y + t.size / 2, t.text).toBeLessThanOrEqual(height);
    }
  });
});
