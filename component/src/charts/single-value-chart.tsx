import { useLayoutEffect, useRef } from "react";
import { useFormatLocale } from "../lib/format-locale";
import { ChartErrorCard } from "./chart-error-card";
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

// Below this the figure stops shrinking and ends in an ellipsis instead.
const MIN_FIGURE_PX = 14;

// Where a line may break: at a space, or between the characters of a script
// that is written without them.
const BREAK =
  /[ \t\n]|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/**
 * A sentence wraps. A number, a word with nowhere to break, and a string with
 * no letters (wrapped, "1 234 567" loses digits unmarked) stay on one line.
 */
const wraps = (value: string | number | null) =>
  typeof value === "string" && /\p{L}/u.test(value) && BREAK.test(value.trim());

/**
 * Shrinks a figure until it fits its box (#2792). Measured on the element, so
 * it holds for every size class, font and card width. Text that wraps is only
 * wider than its box when a single word is, such as the number in "1234567 USD".
 */
function useFitFigure(refitOn: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const figure = ref.current;
    if (!figure) return;
    const fit = () => {
      figure.style.fontSize = "";
      const { clientWidth, scrollWidth } = figure;
      if (scrollWidth <= clientWidth) return;
      const base = Number.parseFloat(getComputedStyle(figure).fontSize);
      let size = Math.floor((base * clientWidth) / scrollWidth);
      // Text does not narrow exactly with its size (Linux rounds each glyph),
      // so step down until it really fits.
      do {
        size = Math.max(MIN_FIGURE_PX, size);
        figure.style.fontSize = `${size}px`;
        size -= 1;
      } while (size >= MIN_FIGURE_PX && figure.scrollWidth > clientWidth);
    };
    fit();
    // A frame later: resizing the observed element inside the callback raises
    // "ResizeObserver loop completed with undelivered notifications".
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(figure);
    // A web font that arrives late is wider than the fallback it replaces.
    void document.fonts?.ready.then(fit);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [refitOn]);
  return ref;
}

/**
 * Single-value display for KPIs and summary metrics.
 * Pure HTML/CSS -- does not use ECharts.
 */
function SingleValueChart({
  value,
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

  let displayValue: string | number | null;
  // A failed query's value is not shown, and `format` may throw on it.
  if (typeof value === "number" && !error) {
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

  const figureText =
    value === null ? "" : `${prefix ?? ""}${displayValue}${suffix ?? ""}`;
  // `error` is in the key: the figure it replaces mounts anew when it clears.
  const figureRef = useFitFigure(
    `${!!error}:${loading}:${fontSize}:${figureText}`,
  );

  if (error) {
    return (
      <ChartErrorCard className={cn("min-h-[120px]", className)}>
        {error.message}
      </ChartErrorCard>
    );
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
      <div>
        {loading ? (
          <div className="h-9 w-24 animate-pulse rounded bg-muted" />
        ) : (
          <>
            <div
              ref={figureRef}
              title={figureText || undefined}
              className={cn(
                valueSizeClass,
                // The padding keeps descenders inside the clipped box; the
                // margin takes it back out of the layout.
                "overflow-hidden text-ellipsis py-[0.15em] -my-[0.15em]",
                !wraps(value) && "whitespace-nowrap",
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
            {fullValue && fullValue !== figureText && (
              <div
                title={fullValue}
                className={cn(
                  "mt-1 truncate text-xs tabular-nums",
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
