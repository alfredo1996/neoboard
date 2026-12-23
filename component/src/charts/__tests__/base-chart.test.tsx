import { render, screen, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { EChartsOption } from "echarts";
import * as echartsCore from "echarts/core";
import { BaseChart } from "../base-chart";
import { INK, SURFACE_COLOR } from "../theme";
import { getPaletteColors } from "../palettes";

// echarts/charts, echarts/components, echarts/renderers are mocked globally
// in vitest.setup.ts. Only echarts/core is mocked here to capture specific fns.
const mockSetOption = vi.fn();
const mockResize = vi.fn();
const mockDispose = vi.fn();
const mockOn = vi.fn();
const mockOff = vi.fn();
const mockShowLoading = vi.fn();
const mockHideLoading = vi.fn();
const mockClear = vi.fn();
const mockDispatch = vi.fn();
const mockGetOption = vi.fn();

vi.mock("../palettes", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../palettes")>();
  return { ...mod, getPaletteColors: vi.fn(mod.getPaletteColors) };
});

vi.mock("echarts/core", () => {
  const use = vi.fn();
  const registerTheme = vi.fn();
  const init = vi.fn(() => ({
    setOption: mockSetOption,
    resize: mockResize,
    dispose: mockDispose,
    on: mockOn,
    off: mockOff,
    showLoading: mockShowLoading,
    hideLoading: mockHideLoading,
    getZr: () => ({ on: vi.fn(), off: vi.fn(), setCursorStyle: vi.fn() }),
    clear: mockClear,
    dispatchAction: mockDispatch,
    getOption: mockGetOption,
  }));
  return { use, init, registerTheme, default: { use, init, registerTheme } };
});

vi.mock("echarts/components", () => ({
  TitleComponent: vi.fn(),
  TooltipComponent: vi.fn(),
  LegendComponent: vi.fn(),
  GridComponent: vi.fn(),
  DataZoomComponent: vi.fn(),
  AriaComponent: vi.fn(),
  RadarComponent: vi.fn(),
  MarkLineComponent: vi.fn(),
  GraphicComponent: vi.fn(),
}));

// Hexes from the issue's "Chart theme" table, not from the code.
const HASTINGS_LIGHT_HEXES = [
  "#C47C08",
  "#5B7290",
  "#5E8C6A",
  "#B4674A",
  "#8A6A8F",
  "#4E8A8C",
  "#A89060",
  "#8A93A3",
];

describe("BaseChart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a chart container", () => {
    render(<BaseChart options={{}} />);
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
  });

  it("applies custom className", () => {
    render(<BaseChart options={{}} className="my-chart" />);
    expect(screen.getByTestId("base-chart")).toHaveClass("my-chart");
  });

  it("calls onChartReady when initialized", () => {
    const onReady = vi.fn();
    render(<BaseChart options={{}} onChartReady={onReady} />);
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("sets ECharts options", () => {
    const options = { title: { text: "Test" } };
    render(<BaseChart options={options} />);
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({ title: { text: "Test" } }),
      { notMerge: true },
    );
  });

  it("disposes chart on unmount", () => {
    const { unmount } = render(<BaseChart options={{}} />);
    unmount();
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });

  it("shows loading state", () => {
    render(<BaseChart options={{}} loading />);
    expect(mockShowLoading).toHaveBeenCalled();
  });

  it("masks loading with the card surface and a neutral spinner (#2704)", () => {
    render(<BaseChart options={{}} loading />);
    const opts = mockShowLoading.mock.calls.at(-1)?.[1] as {
      maskColor: string;
      color: string;
    };
    expect(opts.maskColor.toLowerCase()).toMatch(
      new RegExp(`^${SURFACE_COLOR.light}`, "i"),
    );
    expect(opts.color).toBe(INK.light.ink3);
  });

  it("draws the same 20px, 2px-ring spinner as the graph overlay (#2704)", () => {
    render(<BaseChart options={{}} loading />);
    expect(mockShowLoading.mock.calls.at(-1)?.[1]).toMatchObject({
      spinnerRadius: 10,
      lineWidth: 2,
    });
  });

  it("masks loading with the dark card surface in dark mode (#2704)", () => {
    document.documentElement.classList.add("dark");
    try {
      render(<BaseChart options={{}} loading />);
    } finally {
      document.documentElement.classList.remove("dark");
    }
    const opts = mockShowLoading.mock.calls.at(-1)?.[1] as {
      maskColor: string;
      color: string;
    };
    expect(opts.maskColor.toLowerCase()).toMatch(
      new RegExp(`^${SURFACE_COLOR.dark}`, "i"),
    );
    expect(opts.color).toBe(INK.dark.ink3);
  });

  it("draws the error card on the card colour, not a destructive wash (#2704)", () => {
    render(<BaseChart options={{}} error={new Error("boom")} />);
    expect(screen.getByRole("alert").className).not.toContain("bg-destructive");
  });

  it("hides loading when loading prop is false", () => {
    render(<BaseChart options={{}} loading={false} />);
    expect(mockHideLoading).toHaveBeenCalled();
  });

  it("renders error state instead of chart", () => {
    render(<BaseChart options={{}} error={new Error("Failed to load")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load");
    expect(screen.queryByTestId("base-chart")).not.toBeInTheDocument();
  });

  it("surfaces a render error (setOption throws) instead of crashing the widget", () => {
    // ECharts throws synchronously on malformed data (e.g. a cyclic Sankey).
    mockSetOption.mockImplementationOnce(() => {
      throw new Error("Sankey is a DAG, the original data has cycle");
    });
    render(<BaseChart options={{ series: [{ type: "sankey" }] }} />);
    // Container stays mounted (ECharts instance keeps its DOM binding)...
    expect(screen.getByTestId("base-chart")).toBeInTheDocument();
    // ...and the error is shown, not thrown.
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Chart failed to render");
    expect(alert).toHaveTextContent("data has cycle");
    // The half-drawn chart is cleared.
    expect(mockClear).toHaveBeenCalled();
  });

  it("registers click handler", () => {
    const onClick = vi.fn();
    render(<BaseChart options={{}} onClick={onClick} />);
    expect(mockOn).toHaveBeenCalledWith("click", expect.any(Function));
  });

  it("registers dataZoom handler", () => {
    const onDataZoom = vi.fn();
    render(<BaseChart options={{}} onDataZoom={onDataZoom} />);
    expect(mockOn).toHaveBeenCalledWith("dataZoom", onDataZoom);
  });

  it("cleans up event handlers on unmount", () => {
    const onClick = vi.fn();
    const { unmount } = render(<BaseChart options={{}} onClick={onClick} />);
    unmount();
    expect(mockOff).toHaveBeenCalledWith("click");
    expect(mockOff).toHaveBeenCalledWith("dataZoom");
  });

  it("includes chart colors in default options", () => {
    render(<BaseChart options={{ title: { text: "Test" } }} />);
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        color: HASTINGS_LIGHT_HEXES,
      }),
      { notMerge: true },
    );
  });

  it("enables aria by default", () => {
    render(<BaseChart options={{ title: { text: "Test" } }} />);
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        aria: expect.objectContaining({ enabled: true }),
      }),
      { notMerge: true },
    );
  });

  it("decal patterns are off by default", () => {
    render(<BaseChart options={{ title: { text: "Test" } }} />);
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        aria: expect.objectContaining({ decal: { show: false } }),
      }),
      { notMerge: true },
    );
  });

  it("enables decal patterns in colorblind mode", () => {
    render(<BaseChart options={{ title: { text: "Test" } }} colorblindMode />);
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        aria: expect.objectContaining({ decal: { show: true } }),
      }),
      { notMerge: true },
    );
  });

  it("chart container has aria-label for screen readers", () => {
    render(<BaseChart options={{}} />);
    expect(screen.getByLabelText("Chart visualization")).toBeInTheDocument();
  });

  it("uses default palette colors when no colorPalette is specified", () => {
    render(<BaseChart options={{ title: { text: "Test" } }} />);
    // The default is the hastings palette (#2226), in order
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        color: HASTINGS_LIGHT_HEXES,
      }),
      { notMerge: true },
    );
  });

  it("falls back to the theme colours for a palette id it does not know", () => {
    // No alias layer any more (#1684): a pre-#821 id like "deep-ocean" is
    // simply unknown, and unknown ids land on the default palette.
    render(
      <BaseChart
        options={{ title: { text: "Test" } }}
        colorPalette="deep-ocean"
      />,
    );
    expect(vi.mocked(getPaletteColors)).toHaveBeenCalledWith("deep-ocean");
    expect(vi.mocked(getPaletteColors)).toHaveReturnedWith(undefined);
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        color: HASTINGS_LIGHT_HEXES,
      }),
      { notMerge: true },
    );
  });

  it("takes the theme-aware path for the citrine default", () => {
    // jsdom returns "" for CSS custom properties, so both paths end up on
    // CITRINE_LIGHT here and the colour alone cannot tell them apart. What
    // matters is which branch ran: the static array is light-only, the CSS
    // variables are per-theme (#1295).
    render(<BaseChart options={{}} colorPalette="citrine" />);
    expect(vi.mocked(getPaletteColors)).not.toHaveBeenCalled();
  });

  it("uses the static array for any palette other than the default", () => {
    render(<BaseChart options={{}} colorPalette="tableau" />);
    expect(vi.mocked(getPaletteColors)).toHaveBeenCalledWith("tableau");
  });

  it("overrides colors with tableau palette when colorPalette is set", () => {
    render(
      <BaseChart
        options={{ title: { text: "Test" } }}
        colorPalette="tableau"
      />,
    );
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        color: expect.arrayContaining(["#4e79a7"]),
      }),
      { notMerge: true },
    );
  });

  it("overrides colors with observable palette when colorPalette is set", () => {
    render(<BaseChart options={{}} colorPalette="observable" />);
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        color: expect.arrayContaining(["#4269d0"]),
      }),
      { notMerge: true },
    );
  });

  it("falls back to default colors when an unknown colorPalette is provided", () => {
    render(<BaseChart options={{}} colorPalette="does-not-exist" />);
    // getPaletteColors returns undefined for unknown IDs → falls back to hastings
    expect(mockSetOption).toHaveBeenCalledWith(
      expect.objectContaining({
        color: HASTINGS_LIGHT_HEXES,
      }),
      { notMerge: true },
    );
  });

  // --- The viewer's zoom, legend choice and map view survive an update (#2777) ---

  describe("updating a chart already on screen", () => {
    const bars = (values: number[], extra: object = {}): EChartsOption => ({
      tooltip: { formatter: (v: unknown) => String(v) },
      legend: {},
      xAxis: { type: "category" as const },
      yAxis: { type: "value" as const },
      series: [{ type: "bar" as const, name: "bravo", data: values }],
      ...extra,
    });
    // What ECharts reports after the viewer zoomed, hid a series and panned.
    const viewed = {
      dataZoom: [{ start: 20, end: 60, startValue: 2, endValue: 6 }],
      legend: [{ selected: { alpha: false } }],
      series: [{ type: "map", center: [10, 20], zoom: 3 }],
    };
    const update = (first: EChartsOption, next: EChartsOption, zoom = true) => {
      // ECharts names the axis of each window.
      const axis = "yAxis" in first && !("xAxis" in first) ? "y" : "x";
      mockGetOption.mockReturnValue({
        ...viewed,
        dataZoom: [{ ...viewed.dataZoom[0], [`${axis}AxisIndex`]: 0 }],
      });
      const { rerender } = render(
        <BaseChart options={first} enableDataZoom={zoom} />,
      );
      rerender(<BaseChart options={next} enableDataZoom={zoom} />);
      return mockSetOption.mock.calls.at(-1)!;
    };

    it("merges an option equal in content, so the open tooltip stays", () => {
      const next = bars([1, 2]);
      const [applied, opts] = update(bars([1, 2]), next);
      expect(opts).toEqual({ notMerge: false });
      // The new closures still apply: they may capture a changed setting.
      expect(applied.tooltip.formatter).toBe(
        (next.tooltip as { formatter: unknown }).formatter,
      );
      expect(applied.dataZoom[0]).toMatchObject({ start: 20, end: 60 });
    });

    it("keeps the zoom window and the legend choice over changed rows", () => {
      const [applied, opts] = update(bars([1, 2]), bars([3, 4, 5]));
      expect(opts).toEqual({ notMerge: true });
      expect(applied.dataZoom).toEqual([
        { type: "inside", xAxisIndex: 0, start: 20, end: 60 },
      ]);
      expect(applied.legend.selected).toEqual({ alpha: false });
    });

    // A legend click isolates one entry. If it leaves the rows, carrying the
    // choice over would hide everything.
    it.each([
      [
        "series",
        (names: string[]) =>
          names.map((name) => ({ type: "bar" as const, name })),
      ],
      [
        "pie slices",
        (names: string[]) => [
          {
            type: "pie" as const,
            name: "Share",
            data: names.map((name) => ({ name, value: 1 })),
          },
        ],
      ],
    ])("forgets a legend choice that would hide all %s", (_, series) => {
      const [applied] = update(
        { legend: {}, series: series(["alpha", "bravo"]) },
        { legend: {}, series: series(["alpha"]) },
        false,
      );
      expect(applied.legend).toEqual({});
    });

    it("keeps the legend choice on a list of legends", () => {
      const [applied] = update(
        bars([1], { legend: [{}] }),
        bars([2], { legend: [{ top: 0 }] }),
      );
      expect(applied.legend).toEqual([{ top: 0, selected: { alpha: false } }]);
    });

    it("keeps a map series' centre and zoom over changed values", () => {
      const map = (value: number) => ({
        series: [{ type: "map" as const, data: [{ name: "IT", value }] }],
      });
      const [applied] = update(map(1), map(2), false);
      expect(applied.series[0]).toMatchObject({ center: [10, 20], zoom: 3 });
    });

    // A scroll window set in rows stays in rows, not in percent (Gantt).
    it("keeps a window declared in values as values", () => {
      const list = (names: string[]) => ({
        yAxis: { type: "category" as const, data: names },
        dataZoom: [
          {
            type: "slider" as const,
            yAxisIndex: 0,
            startValue: 0,
            endValue: 14,
          },
          { type: "inside" as const, yAxisIndex: 0 },
        ],
      });
      const [applied] = update(list(["a"]), list(["a", "b"]), false);
      expect(applied.dataZoom[0]).toMatchObject({ startValue: 2, endValue: 6 });
      expect(applied.dataZoom[0]).not.toHaveProperty("start");
    });

    it.each([
      ["series type", { series: [{ type: "line" as const, data: [1] }] }],
      ["axis type", { xAxis: { type: "time" as const } }],
    ])("starts fresh on a different %s", (_, change) => {
      const [applied, opts] = update(bars([1]), bars([1], change));
      expect(opts).toEqual({ notMerge: true });
      expect(applied.dataZoom[0]).not.toHaveProperty("start");
      expect(applied.legend).toEqual({});
    });
  });

  // --- DataZoom ---

  it.each([
    ["category x", "category", "value", { type: "inside", xAxisIndex: 0 }],
    ["time x", "time", "value", { type: "inside", xAxisIndex: 0 }],
    ["horizontal bar", "value", "category", { type: "inside", yAxisIndex: 0 }],
    [
      "listed category y",
      "value",
      ["category"],
      { type: "inside", yAxisIndex: 0 },
    ],
  ] as const)("zooms only the data axis: %s", (_, x, y, expected) => {
    const yAxis = typeof y === "string" ? { type: y } : [{ type: y[0] }];
    render(
      <BaseChart options={{ xAxis: { type: x }, yAxis }} enableDataZoom />,
    );
    expect(mockSetOption.mock.calls[0][0].dataZoom).toEqual([expected]);
  });

  it("does not include dataZoom by default", () => {
    render(<BaseChart options={{ title: { text: "Test" } }} />);
    const call = mockSetOption.mock.calls[0][0];
    expect(call.dataZoom).toBeUndefined();
  });

  it("injects dataZoom config when enableDataZoom is true", () => {
    render(<BaseChart options={{ title: { text: "Test" } }} enableDataZoom />);
    const call = mockSetOption.mock.calls[0][0];
    expect(call.dataZoom).toBeDefined();
    expect(Array.isArray(call.dataZoom)).toBe(true);
    expect(call.dataZoom).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "inside" })]),
    );
  });

  it("does not inject dataZoom when enableDataZoom is false", () => {
    render(
      <BaseChart
        options={{ title: { text: "Test" } }}
        enableDataZoom={false}
      />,
    );
    const call = mockSetOption.mock.calls[0][0];
    expect(call.dataZoom).toBeUndefined();
  });

  // --- Dark mode via events ---

  describe("dark mode reactivity", () => {
    afterEach(() => {
      document.documentElement.classList.remove("dark");
    });

    it("re-renders chart when neoboard-theme-change event fires", () => {
      const onReady = vi.fn();
      render(<BaseChart options={{}} onChartReady={onReady} />);
      const callsBefore = onReady.mock.calls.length;

      // Simulate app theme toggle: add dark class + fire custom event
      act(() => {
        document.documentElement.classList.add("dark");
        globalThis.dispatchEvent(new Event("neoboard-theme-change"));
      });

      // Chart should reinitialize (new onChartReady call)
      expect(onReady.mock.calls.length).toBeGreaterThan(callsBefore);
    });

    it('re-themes on a bare <html class="dark"> change, with no theme event', async () => {
      // The custom event is NeoBoard's own signal. Storybook's theme toolbar,
      // a console toggle and any host app on a different theme library only
      // touch the class — and the hook watched every channel except that one,
      // so the chart stayed on the light theme while the page went dark. The
      // visible symptom is near-black bar value labels (light fg #14161a) on
      // the dark canvas; the axis labels and gridlines are just as stale.
      const init = vi.mocked(echartsCore.init);
      render(<BaseChart options={{}} />);
      const themeOf = (call: unknown[] | undefined) => call?.[1];
      expect(themeOf(init.mock.calls.at(-1))).toBe("neoboard-light");

      await act(async () => {
        document.documentElement.classList.add("dark");
      });

      expect(themeOf(init.mock.calls.at(-1))).toBe("neoboard-dark");
    });
  });

  describe("hastings behaviour (#2226)", () => {
    afterEach(() => {
      Reflect.deleteProperty(document, "fonts");
    });

    it("draws nothing until IBM Plex Sans has loaded, then draws", async () => {
      let loaded!: () => void;
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: {
          load: vi.fn(() => new Promise<void>((r) => (loaded = r))),
        },
      });
      render(<BaseChart options={{ title: { text: "x" } }} />);
      expect(mockSetOption).not.toHaveBeenCalled();

      await act(async () => loaded());
      expect(mockSetOption).toHaveBeenCalledTimes(1);
    });

    it("draws after 1.5s when the face request stalls", async () => {
      vi.useFakeTimers();
      try {
        Object.defineProperty(document, "fonts", {
          configurable: true,
          value: { load: vi.fn(() => new Promise<void>(() => {})) },
        });
        render(<BaseChart options={{}} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1400);
        });
        expect(mockSetOption).not.toHaveBeenCalled();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(200);
        });
        expect(mockSetOption).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("still draws when the face fails to load", async () => {
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: { load: vi.fn(() => Promise.reject(new Error("no face"))) },
      });
      render(<BaseChart options={{}} />);
      await act(async () => {});
      expect(mockSetOption).toHaveBeenCalledTimes(1);
    });

    it("turns ECharts' own animation off so a refresh never animates", () => {
      render(<BaseChart options={{ animation: true }} />);
      expect(mockSetOption.mock.calls[0][0].animation).toBe(false);
    });

    it("fades the container in once, and not under reduced motion", () => {
      render(<BaseChart options={{}} />);
      const cls = screen.getByTestId("base-chart").className;
      expect(cls).toContain("fade-in-0");
      expect(cls).toContain("duration-200");
      expect(cls).toContain("motion-reduce:animate-none");
    });

    it("clicking a legend entry isolates it, and again restores all", () => {
      render(<BaseChart options={{}} />);
      const handler = mockOn.mock.calls.find(
        (c) => c[0] === "legendselectchanged",
      )![1];
      handler({ name: "a", selected: { a: false, b: true, c: true } });
      expect(mockDispatch).toHaveBeenLastCalledWith({
        type: "legendInverseSelect",
      });
      handler({ name: "a", selected: { a: false, b: false, c: false } });
      expect(mockDispatch).toHaveBeenLastCalledWith({
        type: "legendAllSelect",
      });
    });
  });
});
