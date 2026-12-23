import { render, screen, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PieChart } from "../pie-chart";
import { CHART_FONT_FAMILY, INK, LABEL_MUTED } from "../theme";

// echarts/charts, echarts/components, echarts/renderers are mocked globally
// in vitest.setup.ts. Only echarts/core is mocked here to capture setOption.
const mockSetOption = vi.fn();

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

const measured = { width: 0, height: 0 };
vi.mock("@/hooks/useContainerSize", () => ({
  useContainerSize: () => ({ ...measured, containerRef: vi.fn() }),
}));

const sampleData = [
  { name: "Desktop", value: 60 },
  { name: "Mobile", value: 30 },
  { name: "Tablet", value: 10 },
];

describe("PieChart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    measured.width = 0;
    measured.height = 0;
  });

  it("renders without errors", () => {
    render(<PieChart data={sampleData} />);
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
  });

  it("applies custom className", () => {
    render(<PieChart data={sampleData} className="my-pie" />);
    expect(screen.getByTestId("base-chart")).toHaveClass("my-pie");
  });

  it("builds pie series from data", () => {
    render(<PieChart data={sampleData} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series).toHaveLength(1);
    expect(optionsCall.series[0].type).toBe("pie");
    expect(optionsCall.series[0].data).toEqual(sampleData);
  });

  it("supports donut style", () => {
    render(<PieChart data={sampleData} donut />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].radius).toEqual(["48%", "66%"]);
  });

  it("truncates an inside label wider than its slice's arc (#2708)", () => {
    measured.width = 400;
    measured.height = 400;
    render(
      <PieChart
        data={[
          { name: "Large slice", value: 94 },
          { name: "Tiny slice name", value: 6 },
        ]}
        labelPosition="inside"
      />,
    );
    const [big, tiny] = mockSetOption.mock.calls[0][0].series[0].data;
    expect(big.label).toBeUndefined();
    expect(tiny.label.show).not.toBe(false);
    expect(tiny.label.overflow).toBe("truncate");
    expect(tiny.label.width).toBeGreaterThan(0);
    expect(tiny.label.width).toBeLessThan(60);
  });

  it("hides a label with no room for a character (#2708)", () => {
    measured.width = 400;
    measured.height = 400;
    render(
      <PieChart
        data={[
          { name: "Large slice", value: 99.9 },
          { name: "Tiny slice name", value: 0.1 },
        ]}
        labelPosition="inside"
      />,
    );
    const [, tiny] = mockSetOption.mock.calls[0][0].series[0].data;
    expect(tiny.label).toEqual({ show: false });
  });

  it("truncates a donut label wider than the ring it crosses (#2708)", () => {
    // 50/50: both labels sit at 3 and 9 o'clock, where their width runs
    // across the 36px ring; the arc alone (~358px) would keep them.
    measured.width = 400;
    measured.height = 400;
    render(
      <PieChart
        data={[
          { name: "Desktop", value: 50 },
          { name: "Mobile", value: 50 },
        ]}
        donut
        labelPosition="inside"
      />,
    );
    const data = mockSetOption.mock.calls[0][0].series[0].data;
    for (const d of data) {
      expect(d.label.overflow).toBe("truncate");
      expect(d.label.width).toBeLessThanOrEqual(36);
    }
  });

  it("keeps the legend when fitting drops slice labels, and honours showLegend={false} (#2708)", () => {
    measured.width = 400;
    measured.height = 400;
    const two = [
      { name: "Desktop", value: 50 },
      { name: "Mobile", value: 50 },
    ];
    render(<PieChart data={two} donut labelPosition="inside" />);
    expect(mockSetOption.mock.calls[0][0].legend).toBeDefined();
    render(
      <PieChart data={two} donut labelPosition="inside" showLegend={false} />,
    );
    expect(mockSetOption.mock.calls[1][0].legend).toBeUndefined();
  });

  it("measures a rose slice by its own radius (#2708)", () => {
    // "S 20.0%" fits a 20% arc at the full radius (~88px) but not in rose
    // mode, where this slice's radius shrinks to a quarter (~22px).
    measured.width = 400;
    measured.height = 400;
    const data = [
      { name: "Large", value: 80 },
      { name: "S", value: 20 },
    ];
    render(<PieChart data={data} labelPosition="inside" roseMode />);
    const [big, small] = mockSetOption.mock.calls[0][0].series[0].data;
    expect(big.label).toBeUndefined();
    expect(small.label.overflow).toBe("truncate");
    expect(small.label.width).toBeLessThan(22);
  });

  it("hides labels when showLabel is false", () => {
    render(<PieChart data={sampleData} showLabel={false} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].label.show).toBe(false);
  });

  const slices = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ name: `S${i}`, value: i + 1 }));

  it.each([
    { n: 6, shown: false },
    { n: 7, shown: true },
  ])(
    "with labels on, $n slices: legend shown is $shown, and the centre follows (#2227)",
    ({ n, shown }) => {
      Object.assign(measured, { width: 400, height: 400 });
      render(<PieChart data={slices(n)} donut showLegend />);
      const opt = mockSetOption.mock.calls[0][0];
      expect(opt.series[0].labelLayout).toEqual({ hideOverlap: true });
      expect(opt.legend !== undefined).toBe(shown);
      expect(opt.series[0].center[1]).toBe(shown ? "45%" : "50%");
      expect(opt.graphic[0].y).toBe(shown ? 180 : 200);
    },
  );

  it("an author who turned the legend off keeps it off with 40 slices (#2227)", () => {
    render(<PieChart data={slices(40)} showLegend={false} />);
    expect(mockSetOption.mock.calls[0][0].legend).toBeUndefined();
  });

  it("shows the legend when slice labels are off and the author asked for it", () => {
    render(<PieChart data={sampleData} showLabel={false} showLegend />);
    expect(mockSetOption.mock.calls[0][0].legend).toBeDefined();
  });

  it("keeps the legend when labels sit in the centre, since they name one slice only (#2227)", () => {
    render(<PieChart data={sampleData} labelPosition="center" showLegend />);
    expect(mockSetOption.mock.calls[0][0].legend).toBeDefined();
  });

  it("hides legend when showLegend is false", () => {
    render(<PieChart data={sampleData} showLegend={false} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.legend).toBeUndefined();
  });

  it("configures legend with scrollable type and enlarged pagination controls", () => {
    render(<PieChart data={sampleData} showLabel={false} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.legend).toMatchObject({
      type: "scroll",
      bottom: 0,
      orient: "horizontal",
      pageIconSize: 12,
    });
    expect(optionsCall.legend.pageTextStyle.fontSize).toBe(11);
  });

  it("handles empty data", () => {
    render(<PieChart data={[]} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.title.text).toBe("No data");
  });

  it("shows error state", () => {
    render(<PieChart data={sampleData} error={new Error("Broken")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Broken");
  });

  // --- New options ---

  it("enables rose mode", () => {
    render(<PieChart data={sampleData} roseMode />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].roseType).toBe("radius");
  });

  it("does not set roseType when roseMode is false", () => {
    render(<PieChart data={sampleData} roseMode={false} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].roseType).toBeUndefined();
  });

  it("sets label position to inside", () => {
    render(<PieChart data={sampleData} labelPosition="inside" />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].label.position).toBe("inside");
  });

  it("defaults label position to outside", () => {
    render(<PieChart data={sampleData} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.series[0].label.position).toBe("outside");
  });

  // These previously asserted the ECharts template string ("{d}%" / "{c}"),
  // i.e. the implementation rather than the behaviour — so they broke when the
  // formatter became a function even though the output was correct. Now they
  // call the formatter and assert what a user would actually see (#1248).
  const runLabelFormatter = () =>
    mockSetOption.mock.calls[0][0].series[0].label.formatter({
      name: "Desktop",
      value: 60,
      percent: 60,
    });

  it("shows percentage in labels when showPercentage is true (default)", () => {
    render(<PieChart data={sampleData} />);
    expect(runLabelFormatter()).toBe("Desktop 60.0%");
  });

  it("shows value instead of percentage when showPercentage is false", () => {
    render(<PieChart data={sampleData} showPercentage={false} />);
    const label = runLabelFormatter();
    expect(label).toBe("Desktop 60");
    expect(label).not.toContain("%");
  });

  it("sorts slices by value descending when sortSlices is true", () => {
    render(<PieChart data={sampleData} sortSlices />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    const values = (optionsCall.series[0].data as Array<{ value: number }>).map(
      (d) => d.value,
    );
    expect(values).toEqual([60, 30, 10]);
  });

  it("preserves original order when sortSlices is false (default)", () => {
    render(<PieChart data={sampleData} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    const names = (optionsCall.series[0].data as Array<{ name: string }>).map(
      (d) => d.name,
    );
    expect(names).toEqual(["Desktop", "Mobile", "Tablet"]);
  });

  // --- Donut center text ---

  it("shows custom donutCenterText in graphic when donut is enabled", () => {
    render(<PieChart data={sampleData} donut donutCenterText="Total: 100" />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.graphic).toBeDefined();
    expect(optionsCall.graphic[0].style.text).toBe("{a|100}\n{b|Total: 100}");
  });

  it.each(["light", "dark"] as const)(
    "sets the %s donut centre in the ink token at weight 600, unit centred (#2707)",
    (mode) => {
      document.documentElement.classList.toggle("dark", mode === "dark");
      render(<PieChart data={sampleData} donut donutCenterText="Orders" />);
      document.documentElement.classList.remove("dark");
      const style = mockSetOption.mock.calls[0][0].graphic[0].style;
      expect(style.fill).toBe(INK[mode].ink);
      expect(style.fontWeight).toBe(600);
      expect(style.rich.b.align).toBe("center");
      expect(style.rich.a.align).toBe("center");
      for (const f of [
        style.fontFamily,
        style.rich.a.fontFamily,
        style.rich.b.fontFamily,
      ])
        expect(f).toBe(CHART_FONT_FAMILY);
    },
  );

  it("shows auto-total in graphic when donut enabled without donutCenterText", () => {
    render(<PieChart data={sampleData} donut />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.graphic).toBeDefined();
    // 60 + 30 + 10 = 100
    expect(optionsCall.graphic[0].style.text).toBe("100");
  });

  it("puts the author's centre text under the total as its label (#2227)", () => {
    render(<PieChart data={sampleData} donut donutCenterText="orders" />);
    const g = mockSetOption.mock.calls[0][0].graphic[0];
    expect(g.style.text).toBe("{a|100}\n{b|orders}");
    expect(g.style.rich.a).toBeDefined();
  });

  it("an empty donutCenterText (the editor's default) shows the total alone (#2227)", () => {
    render(<PieChart data={sampleData} donut donutCenterText="" />);
    expect(mockSetOption.mock.calls[0][0].graphic[0].style.text).toBe("100");
  });

  it("a row's column name never becomes a centre label (#2227)", () => {
    const rows = [{ name: "a", value: 1, valueLabel: "orders" }];
    render(<PieChart data={rows} donut />);
    expect(mockSetOption.mock.calls[0][0].graphic[0].style.text).toBe("1");
  });

  it("truncates long slice labels with a real ellipsis, and centres the total", () => {
    render(<PieChart data={sampleData} donut showLegend={false} />);
    const o = mockSetOption.mock.calls[0][0];
    expect(o.series[0].label).toMatchObject({
      overflow: "truncate",
      ellipsis: "…",
    });
    expect(o.graphic[0].top).toBe("middle");
  });

  it("colours the donut's noun muted, per theme", () => {
    const noun = () =>
      mockSetOption.mock.calls.at(-1)![0].graphic[0].style.rich.b.fill;
    render(<PieChart data={sampleData} donut donutCenterText="orders" />);
    expect(noun()).toBe(LABEL_MUTED.light);
    act(() => {
      document.documentElement.classList.add("dark");
      globalThis.dispatchEvent(new Event("neoboard-theme-change"));
    });
    expect(noun()).toBe(LABEL_MUTED.dark);
    document.documentElement.classList.remove("dark");
  });

  it("does not show graphic when donut is false", () => {
    render(<PieChart data={sampleData} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    expect(optionsCall.graphic).toBeUndefined();
  });

  // --- Top-N grouping ---

  it("groups slices beyond topN into Other", () => {
    render(<PieChart data={sampleData} topN={2} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    const seriesData = optionsCall.series[0].data as Array<{
      name: string;
      value: number;
    }>;
    expect(seriesData).toHaveLength(3); // 2 top + "Other"
    expect(seriesData[2].name).toBe("Other");
    expect(seriesData[2].value).toBe(10);
  });

  it("keeps the N LARGEST slices, not the first N rows (#1287)", () => {
    // Query order, not value order — which is what a database returns unless
    // the user wrote ORDER BY. "Top 2" must mean Tablet(90) and Desktop(60),
    // not Desktop(60) and Mobile(30) with the biggest slice buried in Other.
    render(
      <PieChart
        data={[
          { name: "Desktop", value: 60 },
          { name: "Mobile", value: 30 },
          { name: "Tablet", value: 90 },
        ]}
        topN={2}
      />,
    );
    const seriesData = mockSetOption.mock.calls[0][0].series[0].data as Array<{
      name: string;
      value: number;
    }>;

    const names = seriesData.map((d) => d.name);
    expect(names).toContain("Tablet");
    expect(names).not.toContain("Mobile");
    expect(seriesData.find((d) => d.name === "Other")?.value).toBe(30);
  });

  it("selects the top N by value even when sortSlices is off (#1287)", () => {
    // sortSlices controls DISPLAY order; it must not decide which slices
    // survive. With it off the survivors keep query order.
    render(
      <PieChart
        data={[
          { name: "A", value: 5 },
          { name: "B", value: 100 },
          { name: "C", value: 50 },
        ]}
        topN={2}
        sortSlices={false}
      />,
    );
    const seriesData = mockSetOption.mock.calls[0][0].series[0].data as Array<{
      name: string;
      value: number;
    }>;

    expect(seriesData.map((d) => d.name)).toEqual(["B", "C", "Other"]);
    expect(seriesData[2].value).toBe(5);
  });

  it("shows all slices when topN is 0", () => {
    render(<PieChart data={sampleData} topN={0} />);
    const optionsCall = mockSetOption.mock.calls[0][0];
    const seriesData = optionsCall.series[0].data as Array<{ name: string }>;
    expect(seriesData).toHaveLength(3);
  });

  describe("theme reactivity (dark not frozen)", () => {
    afterEach(() => {
      document.documentElement.classList.remove("dark");
    });

    it("rebuilds theme-dependent colors on toggle instead of freezing at mount", () => {
      render(<PieChart data={sampleData} />);
      // Light mode: emphasis shadow is the dark-on-light variant.
      expect(JSON.stringify(mockSetOption.mock.calls.at(-1)![0])).toContain(
        "rgba(0, 0, 0, 0.5)",
      );

      act(() => {
        document.documentElement.classList.add("dark");
        globalThis.dispatchEvent(new Event("neoboard-theme-change"));
      });

      // After toggle the option is recomputed with the dark variant (before the
      // fix the memo froze and this stayed the light color).
      expect(JSON.stringify(mockSetOption.mock.calls.at(-1)![0])).toContain(
        "rgba(255, 255, 255, 0.15)",
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Number formatting (#1248)
// ---------------------------------------------------------------------------

describe("PieChart number formatting (#1248)", () => {
  // Values large enough that a missing thousands separator is visible, and
  // percentages that are not round so decimal precision is observable.
  const bigData = [
    { name: "Desktop", value: 1048 },
    { name: "Mobile", value: 735 },
    { name: "Tablet", value: 580 },
    { name: "Smart TV", value: 234 },
    { name: "Other", value: 154 },
  ];
  const total = bigData.reduce((s, d) => s + d.value, 0); // 2751

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const option = () => mockSetOption.mock.calls[0][0];

  it("formats the donut centre total with thousands separators", () => {
    // Was String(total) -> "2751", while KPI cards on the same dashboard
    // rendered "2,350". Mixed formatting in one view reads as untended.
    render(<PieChart data={bigData} donut />);
    const centre = option().graphic[0].style.text;
    expect(centre).toBe("2,751");
    expect(centre).not.toBe(String(total));
  });

  it("keeps an explicit donutCenterText untouched", () => {
    // Formatting the auto-total must not start formatting user-supplied text.
    render(<PieChart data={bigData} donut donutCenterText="All devices" />);
    expect(option().graphic[0].style.text).toBe("{a|2,751}\n{b|All devices}");
  });

  it("renders label percentages to one decimal place", () => {
    // ECharts' {d} template defaults to 2dp ("38.09%"), which is precision
    // the data does not justify.
    render(<PieChart data={bigData} showPercentage />);
    const label = option().series[0].label.formatter({
      name: "Desktop",
      value: 1048,
      percent: 38.0952,
    });
    expect(label).toBe("Desktop 38.1%");
  });

  it("formats label values to three figures when not showing percent (#2226)", () => {
    render(<PieChart data={bigData} showPercentage={false} />);
    const label = option().series[0].label.formatter({
      name: "Desktop",
      value: 1048,
      percent: 38.0952,
    });
    expect(label).toBe("Desktop 1.05K");
  });

  it("formats the tooltip value and percentage consistently with the labels", () => {
    render(<PieChart data={bigData} />);
    const tip = option().tooltip.formatter({
      name: "Desktop",
      value: 1048,
      percent: 38.0952,
    });
    expect(tip).toContain("1,048");
    expect(tip).toContain("38.1%");
    expect(tip).not.toContain("38.09");
  });

  it("does not add trailing decimals to whole numbers", () => {
    // formatNumber defaults to 2dp when nothing is specified; passing
    // numberFormat alone must leave integers clean rather than "2,751.00".
    render(<PieChart data={bigData} donut />);
    expect(option().graphic[0].style.text).not.toMatch(/\.00$/);
  });
});

describe("PieChart tooltip escaping (#1248)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("escapes the slice name, which comes from query results", () => {
    // The tooltip return value is rendered as HTML by ECharts, and slice names
    // are user data. Building the string by hand made escaping our job — the
    // previous "{b}: {c} ({d}%)" template did not escape it either.
    render(
      <PieChart data={[{ name: "<img src=x onerror=alert(1)>", value: 1 }]} />,
    );
    const tip = mockSetOption.mock.calls[0][0].tooltip.formatter({
      name: "<img src=x onerror=alert(1)>",
      value: 1,
      percent: 100,
    });
    expect(tip).not.toContain("<img");
    expect(tip).toContain("&lt;img");
  });

  it("does NOT escape label names — they are canvas/SVG text, not HTML", () => {
    // Deliberate asymmetry with the tooltip above, and the reason is worth
    // pinning down: ECharts renders a TOOLTIP formatter's return as HTML
    // (innerHTML), so it must be escaped. LABELS are drawn as canvas/SVG text
    // by zrender and are never HTML-parsed, so escaping them would be visible
    // corruption — a slice legitimately named "R&D" would read "R&amp;D".
    //
    // Across the codebase escapeHtml appears only in HTML contexts (this
    // tooltip, the Leaflet popup, buildTooltipFormatter) and in no label
    // formatter. A local CodeRabbit review proposed escaping labels "for
    // consistency"; this test records why that was declined.
    render(
      <PieChart data={[{ name: "R&D", value: 1 }]} showPercentage={false} />,
    );
    const label = mockSetOption.mock.calls[0][0].series[0].label.formatter({
      name: "R&D",
      value: 1,
      percent: 100,
    });
    expect(label).toBe("R&D 1");
    expect(label).not.toContain("&amp;");
  });
});

describe("PieChart formatter edge cases (#1248)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const formatters = () => {
    render(
      <PieChart data={[{ name: "A", value: 1 }]} showPercentage={false} />,
    );
    const opt = mockSetOption.mock.calls[0][0];
    return { label: opt.series[0].label.formatter, tip: opt.tooltip.formatter };
  };

  it("renders an empty value rather than 'undefined' for non-numeric data", () => {
    // Query results are arbitrary — a value column can contain a string. The
    // old {c} template would have printed it raw; printing "undefined" or
    // "NaN" in a chart label is worse than printing nothing.
    const { label } = formatters();
    expect(label({ name: "A", value: "not-a-number" })).toBe("A ");
  });

  it("treats a missing percentage as zero rather than NaN%", () => {
    render(<PieChart data={[{ name: "A", value: 1 }]} showPercentage />);
    const label = mockSetOption.mock.calls[0][0].series[0].label.formatter;
    expect(label({ name: "A" })).toBe("A 0.0%");
  });

  it("unwraps an array param, which ECharts passes for axis-trigger charts", () => {
    // This is why the formatter takes `unknown` and narrows: the callback
    // signature admits an array, and a narrower type fails typecheck.
    const { tip } = formatters();
    expect(tip([{ name: "A", value: 1048, percent: 38.0952 }])).toBe(
      "A: 1,048 (38.1%)",
    );
  });

  it("survives a null-ish name without printing 'null'", () => {
    const { tip } = formatters();
    expect(tip({ value: 1, percent: 100 })).toBe(": 1 (100.0%)");
  });

  describe("decimalPlaces (#1581)", () => {
    const row = [{ name: "a", value: 1234.567 }];

    it("rounds the slice label and the tooltip, and leaves percentages at 1dp", () => {
      render(<PieChart data={row} decimalPlaces={1} showPercentage={false} />);
      const option = mockSetOption.mock.calls[0][0];
      expect(
        option.series[0].label.formatter({ name: "a", value: 1234.567 }),
      ).toBe("a 1,234.6");
      expect(
        option.tooltip.formatter({ name: "a", value: 1234.567, percent: 100 }),
      ).toBe("a: 1,234.6 (100.0%)");
    });

    it("treats the automatic sentinel like an unset option", () => {
      render(<PieChart data={row} decimalPlaces={-1} showPercentage={false} />);
      const option = mockSetOption.mock.calls[0][0];
      expect(
        option.series[0].label.formatter({ name: "a", value: 1234.567 }),
      ).toBe("a 1.23K");
    });
  });

  // The app's pie transform keeps the query row under `properties`, and the
  // click payload reads it back off the datum ECharts returns (#1598). A slice
  // rebuilt as { name, value } would silently break every click action.
  describe("keeps the caller's extra keys on each slice (#1598)", () => {
    const rows = [
      { name: "Desktop", value: 60, properties: { status: "d" } },
      { name: "Mobile", value: 30, properties: { status: "m" } },
      { name: "Tablet", value: 10, properties: { status: "t" } },
    ];
    const slices = () =>
      mockSetOption.mock.calls[0][0].series[0].data as Array<{
        name: string;
        properties?: { status: string };
      }>;

    it.each([
      ["plain", {}],
      [
        "styling rules",
        {
          stylingRules: [
            { id: "r1", operator: ">=" as const, value: 0, color: "#f00" },
          ],
        },
      ],
      ["sortSlices", { sortSlices: true }],
      ["topN", { topN: 2 }],
    ])("%s", (_label, props) => {
      render(<PieChart data={rows} {...props} />);
      for (const slice of slices().filter((d) => d.name !== "Other")) {
        const row = rows.find((r) => r.name === slice.name)!;
        expect(slice.properties).toEqual(row.properties);
      }
    });
  });
});

describe("PieChart highlight (#2226)", () => {
  it("greys the slices that are not highlighted", () => {
    mockSetOption.mockClear();
    render(<PieChart data={sampleData} highlighted={["Desktop"]} />);
    const data = mockSetOption.mock.calls[0][0].series[0].data;
    expect(data[0]).toEqual(sampleData[0]);
    expect(data[1].itemStyle.color).toBe("#C3C9D2");
  });
});
