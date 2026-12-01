/**
 * Single-value chart plugin.
 *
 * Displays a single scalar value (number or string) with optional prefix,
 * suffix, title, and number formatting. Supports rule-based styling
 * (color / backgroundColor) but no click action.
 */

import dynamic from "next/dynamic";
import { Skeleton, getChartOptions } from "@neoboard/components";
import type { StylingRule } from "@neoboard/components";
import {
  formatOneDecimal,
  useFormatLocale,
} from "@neoboard/components/format-locale";
import { normalizeValue } from "@/lib/shared/normalize-value";
import { defineChartPlugin } from "../registry";
import {
  transformToValueData,
  validateValueData,
  type SingleValueData,
} from "./transform";
import { type PluginProps } from "../utils";
import { singleValueSettingsSchema } from "./settings";
import { safeParseSettings } from "@/lib/plugin/safe-parse-settings";

const SingleValueChart = dynamic(
  () =>
    import("@neoboard/components").then((m) => ({
      default: m.SingleValueChart,
    })),
  { ssr: false, loading: () => <Skeleton className="w-full h-full" /> },
);

function trendDirection(delta: number): "up" | "down" | "neutral" {
  if (delta > 0) return "up";
  if (delta < 0) return "down";
  return "neutral";
}

/**
 * Percentage change against the previous period, or undefined when the trend is
 * off or there is nothing to compare. A previous value of 0 yields a direction
 * without a percentage — dividing by it would render `Infinity%`.
 */
function buildTrend(
  enabled: boolean,
  value: string | number | null,
  previous: number | undefined,
  locale: string | undefined,
): { direction: "up" | "down" | "neutral"; label?: string } | undefined {
  if (!enabled || typeof value !== "number" || previous === undefined) {
    return undefined;
  }
  const delta = value - previous;
  const direction = trendDirection(delta);
  if (previous === 0) {
    return {
      direction,
      label: direction === "neutral" ? "no change" : undefined,
    };
  }
  const pct = Math.abs(delta / previous) * 100;
  return {
    direction,
    label:
      direction === "neutral"
        ? "no change"
        : `${formatOneDecimal(pct, locale)}%`,
  };
}

function SingleValuePluginComponent({
  data,
  settings: raw,
  stylingRules,
  paramValues,
}: Readonly<PluginProps>) {
  const locale = useFormatLocale();
  const settings = safeParseSettings(
    singleValueSettingsSchema,
    raw,
    "single-value",
  );
  // `transform` yields { value, previous }; older callers may still hand over a
  // bare scalar, so both shapes are accepted.
  const parsed: SingleValueData =
    data !== null && typeof data === "object" && "value" in data
      ? (data as SingleValueData)
      : { value: (normalizeValue(data) ?? 0) as string | number };

  const val = parsed.value;

  // The chart takes a computed { direction, label }, not a boolean — so the
  // option could never have been forwarded as-is. It needs the previous row,
  // which is why the transform now carries it (#1397).
  const trend = buildTrend(
    settings.trendEnabled === true,
    val,
    parsed.previous,
    locale,
  );

  return (
    <SingleValueChart
      value={
        val === null || typeof val === "number" || typeof val === "string"
          ? val
          : String(val)
      }
      title={settings.title}
      prefix={settings.prefix}
      suffix={settings.suffix}
      fontSize={settings.fontSize}
      numberFormat={settings.numberFormat}
      decimalPlaces={settings.decimalPlaces}
      trend={trend}
      stylingRules={stylingRules as StylingRule[] | undefined}
      paramValues={paramValues}
    />
  );
}

export const singleValuePlugin = defineChartPlugin({
  type: "single-value",
  label: "Single Value",
  component: SingleValuePluginComponent,
  transform: transformToValueData,
  transformWithMapping: transformToValueData,
  validate: validateValueData,
  options: getChartOptions("single-value"),
  settingsSchema: singleValueSettingsSchema,
  stylingTargets: [
    { value: "color", label: "Text Color" },
    { value: "backgroundColor", label: "Background Color" },
  ],
  capabilities: {
    supportsClickAction: false,
    supportsStyling: true,
    supportsCardBackground: true,
    isECharts: true,
    requiresQuery: true,
  },
});
