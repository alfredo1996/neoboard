import type { EChartsOption } from "echarts";
import { render } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as echartsCore from "echarts/core";
import { BaseChart } from "../base-chart";
import { LineChart } from "../line-chart";
import { FormatLocaleProvider } from "../../lib/format-locale";

const mockSetOption = vi.fn();

vi.mock("echarts/core", () => {
  const use = vi.fn();
  const registerTheme = vi.fn();
  const registerLocale = vi.fn();
  const init = vi.fn(() => ({
    setOption: mockSetOption,
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
    getZr: () => ({ on: vi.fn(), off: vi.fn(), setCursorStyle: vi.fn() }),
    clear: vi.fn(),
  }));
  return {
    use,
    init,
    registerTheme,
    registerLocale,
    default: { use, init, registerTheme, registerLocale },
  };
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
  VisualMapComponent: vi.fn(),
}));

const IT = "it-IT";
const valueOption: EChartsOption = {
  xAxis: { type: "category", data: ["a"] },
  yAxis: { type: "value" },
  series: [{ type: "bar", data: [1] }],
};

function lastOption() {
  return mockSetOption.mock.calls.at(-1)![0] as {
    yAxis: { axisLabel?: { formatter?: (v: number) => string } };
    xAxis: { axisLabel?: unknown };
  };
}

describe("BaseChart with a dashboard locale (#2483)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("leaves the axes to the theme with no locale", () => {
    render(<BaseChart options={valueOption} />);
    expect(lastOption().yAxis.axisLabel).toBeUndefined();
    const initOpts = vi.mocked(echartsCore.init).mock.calls[0][2];
    expect(initOpts).toEqual({ renderer: "canvas" });
  });

  it("writes the value axis in the locale, and leaves the category axis", () => {
    render(
      <FormatLocaleProvider locale={IT}>
        <BaseChart options={valueOption} />
      </FormatLocaleProvider>,
    );
    const { yAxis, xAxis } = lastOption();
    expect(yAxis.axisLabel?.formatter?.(1200000)).toBe(
      new Intl.NumberFormat(IT, {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(1200000),
    );
    expect(xAxis.axisLabel).toBeUndefined();
  });

  it("keeps an axis formatter the chart set itself", () => {
    const own = () => "own";
    render(
      <FormatLocaleProvider locale={IT}>
        <BaseChart
          options={{
            ...valueOption,
            yAxis: { type: "value", axisLabel: { formatter: own } },
          }}
        />
      </FormatLocaleProvider>,
    );
    expect(lastOption().yAxis.axisLabel?.formatter).toBe(own);
  });

  it("starts ECharts in the locale's language and registers it", () => {
    // French: no earlier test in this file has registered it.
    render(
      <FormatLocaleProvider locale="fr-FR">
        <BaseChart options={valueOption} />
      </FormatLocaleProvider>,
    );
    expect(vi.mocked(echartsCore.registerLocale)).toHaveBeenCalledWith(
      "FR",
      expect.objectContaining({ time: expect.anything() }),
    );
    expect(vi.mocked(echartsCore.init).mock.calls[0][2]).toEqual({
      renderer: "canvas",
      locale: "FR",
    });
  });

  it("re-initialises when the locale changes, as for dark mode", () => {
    const { rerender } = render(
      <FormatLocaleProvider locale={IT}>
        <BaseChart options={valueOption} />
      </FormatLocaleProvider>,
    );
    rerender(
      <FormatLocaleProvider locale="de-DE">
        <BaseChart options={valueOption} />
      </FormatLocaleProvider>,
    );
    expect(vi.mocked(echartsCore.init)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(echartsCore.init).mock.calls[1][2]).toEqual({
      renderer: "canvas",
      locale: "DE",
    });
  });
});

describe("a locale change re-binds the replacement instance (#2483)", () => {
  it("gives the second instance the handlers and the loading overlay", () => {
    vi.clearAllMocks();
    const onClick = vi.fn();
    const onDataZoom = vi.fn();
    const chart = (locale: string) => (
      <FormatLocaleProvider locale={locale}>
        <BaseChart
          options={valueOption}
          loading
          onClick={onClick}
          onDataZoom={onDataZoom}
        />
      </FormatLocaleProvider>
    );
    const { rerender } = render(chart(IT));
    rerender(chart("de-DE"));
    const second = vi.mocked(echartsCore.init).mock.results[1].value as {
      on: ReturnType<typeof vi.fn>;
      showLoading: ReturnType<typeof vi.fn>;
    };
    expect(second.on.mock.calls.map((c) => c[0]).sort()).toEqual([
      "click",
      "dataZoom",
      "legendselectchanged",
      // The cursor over a map region with no data (#2783).
      "mousemove",
    ]);
    expect(second.showLoading).toHaveBeenCalled();
  });
});

describe("LineChart under a dashboard locale (#2483)", () => {
  it("writes the time axis months in the locale", () => {
    mockSetOption.mockClear();
    const quarterly = ["2024-04-01", "2024-07-01", "2025-01-01"].map(
      (x, i) => ({ x, y: i }),
    );
    render(
      <FormatLocaleProvider locale={IT}>
        <LineChart data={quarterly} />
      </FormatLocaleProvider>,
    );
    const { formatter: f } = lastOption().xAxis.axisLabel as {
      formatter: (...a: unknown[]) => string;
    };
    const april = new Date(2024, 3, 1);
    expect(f(april.getTime(), 0, undefined)).toBe(
      `${april.toLocaleString(IT, { month: "short" })} 2024`,
    );
  });
});
