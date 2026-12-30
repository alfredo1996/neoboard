import { useEffect, useRef, useState } from "react";
import { isDarkMode, useDarkMode } from "./use-dark-mode";
import * as echarts from "echarts/core";
import {
  BarChart as EBarChart,
  LineChart as ELineChart,
  PieChart as EPieChart,
  RadarChart as ERadarChart,
} from "echarts/charts";
import {
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  GridComponent,
  DataZoomComponent,
  AriaComponent,
  RadarComponent,
  MarkLineComponent,
  GraphicComponent,
} from "echarts/components";
import { LabelLayout } from "echarts/features";
import { CanvasRenderer, SVGRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";
import { cn } from "@/lib/utils";
import type { BaseChartProps, EChartsClickEvent } from "./types";
import {
  registerNeoboardThemes,
  THEME_LIGHT,
  THEME_DARK,
  CITRINE_LIGHT,
  HASTINGS_LIGHT,
  HASTINGS_DARK,
  CHART_FONT_FAMILY,
  INK,
  SURFACE_COLOR,
} from "./theme";
import { ChartErrorCard } from "./chart-error-card";
import { getPaletteColors } from "./palettes";
import { useFormatLocale } from "../lib/format-locale";
import {
  echartsLocaleFor,
  instanceLocale,
  withLocaleAxisFormatter,
} from "./echarts-locale";
import {
  defaultCursorOverEmptyRegion,
  defaultCursorUnlessClickable,
  legendIsolateAction,
} from "./chart-utils";
import { keepView, sameContent } from "./keep-view";

echarts.use([
  EBarChart,
  ELineChart,
  EPieChart,
  ERadarChart,
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  GridComponent,
  DataZoomComponent,
  AriaComponent,
  RadarComponent,
  MarkLineComponent,
  GraphicComponent,
  LabelLayout,
  CanvasRenderer,
  SVGRenderer,
]);

// Register NeoBoard themes once at module load
registerNeoboardThemes(echarts.registerTheme);

/**
 * Convert space-separated HSL values (e.g. "12 76% 61%") to
 * comma-separated format that ECharts' canvas color parser understands.
 * CSS var() is a DOM-only feature and does not work in canvas 2D context.
 */
function hslToComma(hslValues: string): string {
  const parts = hslValues.trim().split(/\s+/);
  if (parts.length >= 3) return `hsl(${parts[0]}, ${parts[1]}, ${parts[2]})`;
  return `hsl(${hslValues})`;
}

/**
 * The series colours a chart should paint with.
 *
 * A chosen palette is a static, light-only array, so only non-default palettes
 * take it. The citrine default goes through the CSS variables instead, which
 * carry the dark-mode values (#1295). An id no palette answers to falls back
 * to the same theme path.
 *
 * Exported because a chart that assigns colours inside its own option — the
 * treemap maps a hue per top-level group — must follow the same rule rather
 * than reimplementing it (#1405).
 */
export function resolveSeriesPalette(colorPalette?: string): string[] {
  // Citrine stays selectable and keeps the CSS-variable path (dark values).
  if (colorPalette === "citrine") return resolveChartColors();
  // Hastings (#2226) is the default: a widget that chose nothing, or an id no
  // palette answers to, gets the hastings hues for the current theme.
  const chosen =
    colorPalette && colorPalette !== "hastings"
      ? getPaletteColors(colorPalette)
      : undefined;
  return chosen ?? (isDarkMode() ? HASTINGS_DARK : HASTINGS_LIGHT);
}

function resolveChartColors(): string[] {
  if (typeof document === "undefined") return CHART_COLORS_FALLBACK;
  const styles = getComputedStyle(document.documentElement);
  return CHART_COLOR_VARS.map((varName, i) => {
    const value = styles.getPropertyValue(varName).trim();
    return value ? hslToComma(value) : CHART_COLORS_FALLBACK[i];
  });
}

const CHART_COLOR_VARS = [
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-6",
  "--chart-7",
  "--chart-8",
  "--chart-9",
  "--chart-10",
];
const CHART_COLORS_FALLBACK = CITRINE_LIGHT;

/**
 * True once the chart face has loaded (#2226). Canvas text drawn before that
 * paints in the fallback font and stays there, so the chart waits. A browser
 * without the Font Loading API, or a face that fails to load, must not leave
 * the chart blank: both count as ready.
 */
const FONT_WAIT_MS = 1500;

export function useChartFontReady(): boolean {
  const [ready, setReady] = useState(
    () => typeof document === "undefined" || !document.fonts,
  );
  useEffect(() => {
    if (ready) return;
    let live = true;
    const done = () => {
      if (live) setReady(true);
    };
    document.fonts.load(`11px ${CHART_FONT_FAMILY}`).then(done, done);
    // A stalled font request must not leave the chart blank.
    const timer = setTimeout(done, FONT_WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ready]);
  return ready;
}

/**
 * Base chart wrapper that initializes ECharts, handles resizing,
 * theming, loading/error states, and event forwarding.
 */
function BaseChart({
  options,
  loading = false,
  error = null,
  className,
  onChartReady,
  onClick,
  onDataZoom,
  enableDataZoom = false,
  ariaDescription,
  colorblindMode = false,
  colorPalette,
}: BaseChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  // The option on screen; null on a fresh instance.
  const appliedRef = useRef<Record<string, unknown> | null>(null);
  const dark = useDarkMode();
  const locale = useFormatLocale();
  const fontReady = useChartFontReady();
  // Surfaced when setOption() throws on malformed data (see the update effect).
  const [renderError, setRenderError] = useState<Error | null>(null);

  // Initialize / dispose ECharts instance — reinit when dark mode toggles
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const themeName = dark ? THEME_DARK : THEME_LIGHT;
    const ecLocale = echartsLocaleFor(locale);
    const instance = echarts.init(el, themeName, {
      renderer: "canvas",
      ...(ecLocale ? { locale: ecLocale } : {}),
    });
    instanceLocale.set(instance, locale);
    chartRef.current = instance;
    onChartReady?.(instance);

    // Use ResizeObserver to handle container size changes
    const ro = new ResizeObserver(() => {
      instance.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      instance.dispose();
      chartRef.current = null;
      appliedRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onChartReady: announces a new instance; re-running on a new callback identity would dispose and rebuild the chart
  }, [dark, locale]);

  // Update options
  useEffect(() => {
    const instance = chartRef.current;
    if (!instance || !options || !fontReady) return;

    // Resolve chart colors: a chosen palette is a static, light-only array, so
    // only non-default palettes take it — see resolveSeriesPalette.
    const resolvedColors = resolveSeriesPalette(colorPalette);

    const userAria = (options?.aria ?? {}) as Record<string, unknown>;
    const userDecal = (userAria.decal ?? {}) as Record<string, unknown>;
    const merged: EChartsOption = {
      color: resolvedColors,
      ...withLocaleAxisFormatter(options, locale),
      // The 200ms fade on first render is CSS on the wrapper below (#2226);
      // ECharts' own grow-in and update tweens are off, so a refresh never
      // animates.
      animation: false,
      // Only the data axis zooms: y on a horizontal bar, x otherwise. Zooming
      // the value axis too would filter points out of the window (#2777).
      ...(enableDataZoom
        ? {
            dataZoom: [
              ([options.yAxis].flat()[0] as { type?: string } | undefined)
                ?.type === "category"
                ? { type: "inside", yAxisIndex: 0 }
                : { type: "inside", xAxisIndex: 0 },
            ],
          }
        : {}),
      aria: {
        enabled: true,
        ...userAria,
        ...(ariaDescription ? { label: { description: ariaDescription } } : {}),
        decal: { show: colorblindMode, ...userDecal },
      },
    };
    const previous = appliedRef.current;
    const next = merged as Record<string, unknown>;
    try {
      instance.setOption(
        previous
          ? keepView(previous, next, instance.getOption() as typeof next)
          : next,
        // Equal content (a refresh with the same rows) merges, which keeps the
        // open tooltip and still swaps in the new closures. Anything else
        // replaces, so nothing the new option dropped stays behind.
        { notMerge: !previous || !sameContent(previous, next) },
      );
      appliedRef.current = next;
      // Fix blank render on initial widget placement: if the container was
      // 0x0 when ECharts initialized, the first setOption draws to a 0x0
      // canvas. Force a resize after setOption so it picks up the real size.
      instance.resize();
      setRenderError(null);
    } catch (err) {
      // ECharts throws synchronously on malformed data — a Sankey with a cyclic
      // flow, duplicate node names, or a link to a missing node (all reachable
      // from ordinary query results). Clear the half-drawn chart and surface
      // the error instead of letting the throw crash the whole widget. The
      // inline overlay is the better UX: ChartErrorBoundary
      // (app/src/components/chart-renderer.tsx) already stops a throw from
      // taking down the dashboard, but it replaces the widget with a generic
      // card that names neither the chart nor the cause.
      instance.clear();
      appliedRef.current = null;
      setRenderError(err instanceof Error ? err : new Error(String(err)));
    }
  }, [
    options,
    enableDataZoom,
    colorblindMode,
    colorPalette,
    dark,
    locale,
    ariaDescription,
    fontReady,
  ]);

  // Loading state
  useEffect(() => {
    const instance = chartRef.current;
    if (!instance) return;
    const theme = dark ? "dark" : "light";
    if (loading) {
      instance.showLoading("default", {
        text: "",
        // Card colour at 60%, spinner in the muted ink: no navy, no ECharts blue.
        maskColor: SURFACE_COLOR[theme] + "99",
        color: INK[theme].ink3,
        // Same 20px, 2px ring as the graph overlay.
        spinnerRadius: 10,
        lineWidth: 2,
        zlevel: 0,
      });
    } else {
      instance.hideLoading();
    }
  }, [loading, dark, locale]);

  // Event handlers
  useEffect(() => {
    const instance = chartRef.current;
    if (!instance) return;

    if (onClick) {
      instance.on("click", (params: unknown) =>
        onClick(params as EChartsClickEvent),
      );
    }
    // The marks do nothing on click without a handler, so no hand (#2406).
    const detachCursor = onClick
      ? defaultCursorOverEmptyRegion(instance)
      : defaultCursorUnlessClickable(instance);
    if (onDataZoom) {
      instance.on("dataZoom", onDataZoom);
    }
    // Clicking a legend entry isolates it; clicking it again restores all.
    instance.on("legendselectchanged", (params: unknown) => {
      const { name, selected } = params as {
        name: string;
        selected: Record<string, boolean>;
      };
      const type = legendIsolateAction(selected, name);
      if (type) instance.dispatchAction({ type });
    });

    return () => {
      detachCursor();
      instance.off("click");
      instance.off("dataZoom");
      instance.off("legendselectchanged");
    };
  }, [onClick, onDataZoom, dark, locale]);

  if (error) {
    return (
      <ChartErrorCard className={className}>{error.message}</ChartErrorCard>
    );
  }

  // The container stays mounted (so the ECharts instance keeps its DOM binding)
  // even when a render error occurs — the error is shown as an overlay on top.
  return (
    <div className="relative h-full w-full">
      <div
        ref={containerRef}
        className={cn(
          // One 200ms fade when the chart mounts; the container outlives
          // refreshes and theme re-inits, so they never replay it (#2226).
          "animate-in fade-in-0 duration-200 motion-reduce:animate-none",
          "h-full w-full rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
          className,
        )}
        data-testid="base-chart"
        role="img"
        aria-label={ariaDescription ?? "Chart visualization"}
        tabIndex={0}
      />
      {renderError && (
        <ChartErrorCard className="absolute inset-0 h-auto w-auto">
          <span className="font-medium">Chart failed to render</span>
          <span className="text-xs">{renderError.message}</span>
        </ChartErrorCard>
      )}
    </div>
  );
}

/** What an exported image is painted on: the ground of the current theme. */
function exportBackground(): string {
  return isDarkMode() ? "#0a0f1e" : "#ffffff";
}

/**
 * Export an ECharts chart to SVG by creating an offscreen instance with the
 * SVG renderer and the same options as the visible chart.
 *
 * @param container - The DOM element containing the ECharts canvas
 * @returns SVG string or null if the chart instance can't be found
 */
function exportChartToSvg(container: HTMLElement): string | null {
  const instance = echarts.getInstanceByDom(container);
  if (!instance) return null;

  const options = instance.getOption();
  const rect = instance.getDom().getBoundingClientRect();
  // Round to integers — some SVG viewers handle fractional dimensions inconsistently
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);

  const offscreen = document.createElement("div");
  offscreen.style.width = `${width}px`;
  offscreen.style.height = `${height}px`;
  offscreen.style.position = "absolute";
  offscreen.style.left = "-9999px";
  document.body.appendChild(offscreen);

  let svgInstance: ReturnType<typeof echarts.init> | null = null;
  try {
    const themeName = isDarkMode() ? THEME_DARK : THEME_LIGHT;
    const ecLocale = echartsLocaleFor(instanceLocale.get(instance));
    svgInstance = echarts.init(offscreen, themeName, {
      renderer: "svg",
      width,
      height,
      ...(ecLocale ? { locale: ecLocale } : {}),
    });
    // The live options carry the theme's transparent background (#2798).
    svgInstance.setOption({
      ...options,
      backgroundColor: exportBackground(),
    });

    const svgEl = offscreen.querySelector("svg");
    if (!svgEl) return null;

    return new XMLSerializer().serializeToString(svgEl);
  } finally {
    // dispose-in-finally guarantees no leak on any throw path
    if (svgInstance) svgInstance.dispose();
    document.body.removeChild(offscreen);
  }
}

/**
 * Export an ECharts chart to a PNG data URL by reading from the existing
 * canvas-rendered instance. Background matches the current theme so the
 * exported image looks like what's on screen.
 *
 * @returns PNG data URL (image/png) or null if the chart instance can't be found
 */
function exportChartToPng(container: HTMLElement): string | null {
  const instance = echarts.getInstanceByDom(container);
  if (!instance) return null;
  return instance.getDataURL({
    type: "png",
    pixelRatio: 2,
    backgroundColor: exportBackground(),
  });
}

export {
  BaseChart,
  CHART_COLORS_FALLBACK as CHART_COLORS,
  resolveChartColors,
  useDarkMode,
  exportChartToSvg,
  exportChartToPng,
};
