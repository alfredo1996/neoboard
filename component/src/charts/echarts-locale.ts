import * as echarts from "echarts/core";
import type { EChartsOption } from "echarts";
// @ts-expect-error -- ECharts ships its locale packs without types
import langDE from "echarts/i18n/langDE-obj";
// @ts-expect-error -- ECharts ships its locale packs without types
import langEN from "echarts/i18n/langEN-obj";
// @ts-expect-error -- ECharts ships its locale packs without types
import langES from "echarts/i18n/langES-obj";
// @ts-expect-error -- ECharts ships its locale packs without types
import langFR from "echarts/i18n/langFR-obj";
// @ts-expect-error -- ECharts ships its locale packs without types
import langIT from "echarts/i18n/langIT-obj";
import { formatNumber } from "./chart-utils";

/**
 * A dashboard's locale as ECharts sees it (#2483): the month names a gantt
 * axis writes come from ECharts' own locale, not `Intl`. Only the objects, not
 * `echarts/i18n/langXX`, which register themselves through the `echarts`
 * barrel. A language ECharts has no pack for keeps its default English.
 */
const PACKS: Record<string, [string, object]> = {
  de: ["DE", langDE],
  en: ["EN", langEN],
  es: ["ES", langES],
  fr: ["FR", langFR],
  it: ["IT", langIT],
};

const registered = new Set<string>();

/** The ECharts locale name for a resolved tag, registering it on first use. */
export function echartsLocaleFor(tag: string | undefined): string | undefined {
  const pack = tag ? PACKS[tag.split("-")[0].toLowerCase()] : undefined;
  if (!pack) return undefined;
  const [name, obj] = pack;
  if (!registered.has(name)) {
    echarts.registerLocale(
      name,
      obj as Parameters<typeof echarts.registerLocale>[1],
    );
    registered.add(name);
  }
  return name;
}

/**
 * The theme draws a value axis with `formatAxisCompact` (K/M/B), which cannot
 * know the locale. With one set, each value axis the chart left unformatted
 * gets a formatter that does.
 */
export function withLocaleAxisFormatter(
  option: EChartsOption,
  locale: string | undefined,
): EChartsOption {
  if (!locale) return option;
  const patch = (axis: unknown) => {
    const a = axis as { type?: string; axisLabel?: { formatter?: unknown } };
    if (
      (a.type !== undefined && a.type !== "value") ||
      a.axisLabel?.formatter
    ) {
      return axis;
    }
    return {
      ...a,
      axisLabel: {
        ...a.axisLabel,
        formatter: (v: number | string) =>
          formatNumber(v, { context: "axis", locale }),
      },
    };
  };
  const patchAll = (axes: unknown) =>
    Array.isArray(axes) ? axes.map(patch) : patch(axes);
  return {
    ...option,
    ...(option.xAxis ? { xAxis: patchAll(option.xAxis) } : {}),
    ...(option.yAxis ? { yAxis: patchAll(option.yAxis) } : {}),
  } as EChartsOption;
}

/** The locale each live instance was started with, for the SVG export. */
export const instanceLocale = new WeakMap<object, string | undefined>();
