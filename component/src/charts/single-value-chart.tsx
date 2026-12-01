import { TriangleAlert } from "lucide-react";
import { useFormatLocale } from "../lib/format-locale";
import { cn } from "@/lib/utils";
import type { StylingRule } from "./styling-rule";
import { resolveStylingRuleColor } from "./styling-rule";
import {
  formatNumber,
  contrastTextColor,
  normalizeDecimalPlaces,
} from "./chart-utils";
import type { NumberFormat } from "./chart-utils";

export type { ColorThreshold } from "./color-threshold";
export type SingleValueFontSize = "sm" | "md" | "lg" | "xl";
export type SingleValueNumberFormat = NumberFormat;

const FONT_SIZE_CLASS: Record<SingleValueFontSize, string> = {
  sm: "text-xl",
  md: "text-2xl",
  lg: "text-kpi",
  xl: "text-5xl",
};

export interface SingleValueChartProps {
  /** The main value to display; null is "no data" and renders a dash */
  value: string | number | null;
  /** Title above the value */
  title?: string;
  /** Prefix before value (e.g. "$") */
  prefix?: string;
  /** Suffix after value (e.g. "%") */
  suffix?: string;
  /** Trend indicator */
  trend?: { direction: "up" | "down" | "neutral"; label?: string };
  /** Format function for numeric values (takes precedence over numberFormat) */
  format?: (value: number) => string;
  /** Font size of the main value */
  fontSize?: SingleValueFontSize;
  /** Built-in number formatting applied when value is numeric and format is not provided */
  numberFormat?: SingleValueNumberFormat;
  /** Fixed decimal places (0-6). Set to -1 or omit for automatic. */
  decimalPlaces?: number;
  /** Rule-based styling rules */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for parameterRef comparisons */
  paramValues?: Record<string, unknown>;
  /** Additional CSS classes */
  className?: string;
  /** Show loading state */
  loading?: boolean;
  /** Error to display */
  error?: Error | null;
}

/**
 * Single-value display for KPIs and summary metrics.
 * Pure HTML/CSS -- does not use ECharts.
 */
function SingleValueChart({
  value,
  title,
  prefix,
  suffix,
  trend,
  format,
  fontSize = "lg",
  numberFormat = "plain",
  decimalPlaces,
  stylingRules,
  paramValues,
  className,
  loading = false,
  error = null,
}: SingleValueChartProps) {
  const locale = useFormatLocale();
  if (error) {
    return (
      <div
        className={cn(
          "flex min-h-[120px] flex-col items-center justify-center gap-2",
          className,
        )}
      >
        <TriangleAlert
          className="h-6 w-6 text-destructive opacity-80"
          aria-hidden
        />
        <span className="text-sm text-destructive" role="alert">
          {error.message}
        </span>
      </div>
    );
  }

  let displayValue: string | number | null;
  if (typeof value === "number") {
    if (format) {
      displayValue = format(value);
    } else {
      displayValue = formatNumber(value, {
        numberFormat,
        decimalPlaces: normalizeDecimalPlaces(decimalPlaces),
        locale,
      });
    }
  } else {
    displayValue = value;
  }

  // A compact figure ("$3.3M") prints its full value underneath (#2228).
  const fullValue =
    typeof value === "number" &&
    !format &&
    numberFormat === "compact" &&
    Math.abs(value) >= 1000
      ? `${prefix ?? ""}${formatNumber(value, { numberFormat: "comma", decimalPlaces: 0, locale })}${suffix ?? ""}`
      : undefined;

  // Legacy colorThresholds removed — styling is now handled exclusively
  // via stylingRules (migrated at the card-container level).

  // Resolve from styling rules — separate text color and background color
  let textColor: string | undefined;
  let bgColor: string | undefined;
  if (typeof value === "number" && stylingRules?.length) {
    const colorRules = stylingRules.filter(
      (r) => !r.target || r.target === "color",
    );
    const bgRules = stylingRules.filter((r) => r.target === "backgroundColor");
    textColor = colorRules.length
      ? resolveStylingRuleColor(value, colorRules, paramValues)
      : undefined;
    bgColor = bgRules.length
      ? resolveStylingRuleColor(value, bgRules, paramValues)
      : undefined;
  }
  const thresholdColor = textColor;

  const trendColor =
    trend?.direction === "up"
      ? "text-[hsl(var(--success))]"
      : trend?.direction === "down"
        ? "text-[hsl(var(--destructive))]"
        : "text-muted-foreground";

  const trendArrow =
    trend?.direction === "up"
      ? "\u2191"
      : trend?.direction === "down"
        ? "\u2193"
        : "\u2192";

  const valueSizeClass = FONT_SIZE_CLASS[fontSize] ?? FONT_SIZE_CLASS.lg;

  // Auto-contrast: when background color is set, derive text color for readability
  const autoContrast =
    bgColor && !textColor ? contrastTextColor(bgColor) : undefined;

  // On a coloured fill the full line follows the figure, not the muted grey.
  const fullLineColor = bgColor ? (autoContrast ?? textColor) : undefined;

  return (
    // The number sits straight on the widget's panel, in no box of its own (#2219).
    <div
      className={cn(
        "flex flex-col gap-2",
        bgColor && "h-full rounded-sm p-4",
        className,
      )}
      data-testid="single-value-chart"
      style={
        bgColor ? { backgroundColor: bgColor, color: autoContrast } : undefined
      }
    >
      {title && (
        <div
          className="text-widget-title"
          style={
            autoContrast ? { color: autoContrast, opacity: 0.7 } : undefined
          }
        >
          {title}
        </div>
      )}
      <div>
        {loading ? (
          <div className="h-9 w-24 animate-pulse rounded bg-muted" />
        ) : (
          <>
            <div
              className={cn(
                valueSizeClass,
                "font-display font-semibold tracking-tight tabular-nums group-data-[title-font=serif]/panel:font-serif",
              )}
              style={{ color: thresholdColor ?? autoContrast ?? undefined }}
            >
              {value === null ? (
                <>
                  <span aria-hidden="true" className="text-muted-foreground">
                    {"\u2014"}
                  </span>
                  <span className="sr-only">No value</span>
                </>
              ) : (
                <>
                  {prefix}
                  {displayValue}
                  {suffix}
                </>
              )}
            </div>
            {fullValue &&
              fullValue !== `${prefix ?? ""}${displayValue}${suffix ?? ""}` && (
                <div
                  className={cn(
                    "mt-1 text-xs tabular-nums",
                    !fullLineColor && "text-muted-foreground",
                  )}
                  style={
                    fullLineColor
                      ? { color: fullLineColor, opacity: 0.7 }
                      : undefined
                  }
                >
                  {fullValue}
                </div>
              )}
            {trend && (
              <div className={cn("mt-1 text-sm", trendColor)}>
                {trendArrow} {trend.label}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export { SingleValueChart };
