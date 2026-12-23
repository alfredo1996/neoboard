import { useCallback, useLayoutEffect, useRef } from "react";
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

// Below this the figure stops shrinking, and what does not fit is cut.
const MIN_FIGURE_PX = 14;

/** The card around the chart: the first ancestor that clips or scrolls. */
function clippingAncestor(element: Element) {
  for (let el = element.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (overflowY && overflowY !== "visible") return el;
  }
  return null;
}

/**
 * The largest size, from the class's down to the floor, at which the figure is
 * no wider than its box and ends above the bottom of the card and of its fill.
 */
function fitFigure(figure: HTMLElement, boxes: Element[]) {
  const lines = figure.parentElement!;
  const inside = (element: Element) => {
    // The figure's bottom padding holds descenders in its clip, and no text.
    const spare =
      element === figure
        ? Number.parseFloat(getComputedStyle(figure).paddingBottom) || 0
        : 0;
    const bottom = element.getBoundingClientRect().bottom - spare;
    return boxes.every(
      (box) => bottom <= box.getBoundingClientRect().bottom + 0.5,
    );
  };
  const fits = (bottom: Element) =>
    figure.scrollWidth <= figure.clientWidth && inside(bottom);
  figure.style.fontSize = "";
  figure.style.lineHeight = "";
  figure.style.whiteSpace = "";
  if (fits(lines)) return;
  // Some size classes fix the line height, so a shrunk figure's line scales
  // with the font: at 1.1, or the class's own where that is tighter.
  const type = getComputedStyle(figure);
  const size = Number.parseFloat(type.fontSize);
  const leading = Math.min(
    1.1,
    Number.parseFloat(type.lineHeight) / size || 1.1,
  );
  const setSize = (px: number) => {
    figure.style.fontSize = `${px}px`;
    figure.style.lineHeight = `${leading}`;
  };
  let high = Math.floor(size);
  setSize(MIN_FIGURE_PX);
  // Lines that do not fit even now cannot be helped by a smaller figure.
  const bottom = inside(lines) ? lines : figure;
  // Searched, not scaled: wrapped text does not shrink in proportion.
  let low = MIN_FIGURE_PX;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    setSize(mid);
    if (fits(bottom)) low = mid;
    else high = mid - 1;
  }
  setSize(low);
  // A number's unit must not wrap out of sight: on one line it ends in an
  // ellipsis instead. A text value has no child element, and wraps.
  if (figure.firstElementChild && !fits(bottom)) {
    figure.style.whiteSpace = "nowrap";
  }
}

function refit(figure: HTMLElement) {
  // A coloured fill ends above the card, and the text must stay on it.
  const boxes = [
    clippingAncestor(figure),
    figure.closest("[data-filled]"),
  ].filter((box) => box !== null);
  // Measured a pixel narrow: scrollWidth is whole pixels, and text a fraction
  // of one too wide gets an ellipsis it does not report.
  figure.style.marginRight = "1px";
  fitFigure(figure, boxes);
  figure.style.marginRight = "";
}

/**
 * Shrinks a figure until it fits (#2792). Measured on the element, so it holds
 * for wrapped text, every size class and every font; a one-row card ends up
 * with one line when that is the first size that fits. Returns the figure's ref.
 */
function useFitFigure() {
  const ref = useRef<HTMLDivElement | null>(null);
  // Once per figure element: a resize, or the card shown again.
  const attach = useCallback((figure: HTMLDivElement | null) => {
    if (!figure) return;
    ref.current = figure;
    // A frame later: resizing the observed element inside the callback raises
    // "ResizeObserver loop completed with undelivered notifications".
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => refit(figure));
    });
    observer.observe(figure);
    // The card's height can change while the figure's box does not.
    const card = clippingAncestor(figure);
    if (card) observer.observe(card);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      ref.current = null;
    };
  }, []);
  // After every render: the lines under the figure change its room too.
  useLayoutEffect(() => {
    const figure = ref.current;
    if (!figure) return;
    refit(figure);
    // A web font that arrives late is wider than the fallback it replaces. Read
    // after the fit, whose layout is what starts a font's load.
    if (document.fonts && document.fonts.status !== "loaded") {
      void document.fonts.ready.then(() => refit(figure));
    }
  });
  return attach;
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
  // A number is one word, with whatever is attached to it without a space; the
  // rest of the prefix and suffix, and a text value, wrap at their spaces.
  let figureParts: React.ReactNode = figureText;
  if (typeof value === "number") {
    const head = prefix ?? "";
    const tail = suffix ?? "";
    const from = head.lastIndexOf(" ") + 1;
    const space = tail.indexOf(" ");
    const to = space < 0 ? tail.length : space;
    figureParts = (
      <>
        {head.slice(0, from)}
        <span className="whitespace-nowrap">
          {head.slice(from)}
          {displayValue}
          {tail.slice(0, to)}
        </span>
        {tail.slice(to)}
      </>
    );
  }
  const figureRef = useFitFigure();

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
      data-filled={bgColor ? true : undefined}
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
                figureParts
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
