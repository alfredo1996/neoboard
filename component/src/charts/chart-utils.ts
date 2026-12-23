import type { EChartsOption } from "echarts";
import type { StylingRule } from "./styling-rule";
import { resolveStylingRuleColor } from "./styling-rule";
import type { PieChartDataPoint } from "./types";
import {
  decimalMarkFor,
  formatNumericCell,
  isNumericCell,
} from "../lib/numeric-cell";
import { formatOneDecimal, resolveLocale } from "../lib/format-locale";
import { formatCell } from "../lib/cell-text";

export { formatOneDecimal };
import {
  CHART_FONT_FAMILY,
  formatAxisCompact,
  HIGHLIGHT_SOFT,
  INK,
} from "./theme";

// ---------------------------------------------------------------------------
// Number formatting
// ---------------------------------------------------------------------------

export type NumberFormat = "plain" | "comma" | "compact" | "percent";

/**
 * Where a number is read (#2226). With no author format, each context has its
 * own default: axis compact ("879K"), tooltip in full up to 2 decimals
 * ("879,282.72"), label compact to three figures. No context keeps the #911
 * default (comma, 2 decimals), which tables and KPI cards rely on.
 */
export type NumberContext = "axis" | "tooltip" | "label" | "table";

export interface NumberFormatConfig {
  context?: NumberContext;
  numberFormat?: NumberFormat;
  decimalPlaces?: number;
  prefix?: string;
  suffix?: string;
  /** The dashboard's locale tag (#2483); unset or English (US) reads as before. */
  locale?: string;
}

/**
 * Format a numeric value with optional decimal places, locale formatting,
 * compact notation, prefix, and suffix. Non-numeric values pass through as-is.
 *
 * Defaults (#911): when *both* numberFormat and decimalPlaces are undefined,
 * apply `numberFormat: "comma"` + `decimalPlaces: 2`. Excel-like, readable,
 * predictable. If either is set explicitly — even `decimalPlaces: 0` — the
 * caller wins and the default does not apply.
 */
/**
 * Normalise the editor's "Decimal Places" option (#1581). The control writes
 * `-1` for "automatic", which `formatNumber` expresses as `undefined`; every
 * chart that reads the option goes through here so the sentinel, the floor and
 * the 0-6 range the option advertises are defined once.
 */
export function normalizeDecimalPlaces(
  value: number | undefined,
): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0)
    return undefined;
  return Math.min(6, Math.floor(value));
}

/**
 * Dates are pinned to en-US for the same reason numbers are: a dashboard
 * shared across a team should read the same for everyone looking at it,
 * rather than following whichever locale each browser carries.
 */
const DATE_FMTS = new Map<string, Intl.DateTimeFormat>();

/** `locale` is the dashboard's (#2483); unset keeps en-US. */
export function formatDate(ms: number, locale?: string): string {
  if (!Number.isFinite(ms)) return "—";
  const tag = resolveLocale(locale) ?? "en-US";
  let fmt = DATE_FMTS.get(tag);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(tag, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    DATE_FMTS.set(tag, fmt);
  }
  return fmt.format(ms);
}

/**
 * `yyyy-MM-dd HH:mm` in local time — the gantt slider's handle labels
 * (#1686). Fixed width so the handles never jump as the window moves; local
 * time because that is what the axis ticks under it show.
 */
export function formatDateTime(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * "1,500.00" -> "1,500", "1,500.10" -> "1,500.1" (in `it-IT`, "1.500,10" ->
 * "1.500,1"). Plain grouped decimals only.
 */
function dropTrailingZeros(formatted: string, locale?: string): string {
  const mark = decimalMarkFor(locale);
  const at = formatted.lastIndexOf(mark);
  if (at <= 0 || !/^\d+$/.test(formatted.slice(at + mark.length))) {
    return formatted;
  }
  // A scan, not /\.?0+$/: that regex backtracks super-linearly (Sonar S8786).
  let end = formatted.length;
  while (formatted[end - 1] === "0") end--;
  if (end === at + mark.length) end = at;
  return formatted.slice(0, end);
}

/** The number a context shows when the author set no format. */
function formatContextDefault(
  value: number | string,
  context: NumberContext,
  locale: string | undefined,
): string {
  switch (context) {
    case "axis":
      return locale
        ? Intl.NumberFormat(locale, {
            notation: "compact",
            maximumFractionDigits: 1,
          }).format(Number(value))
        : formatAxisCompact(Number(value));
    case "label":
      return Intl.NumberFormat(locale ?? "en", {
        notation: "compact",
        maximumSignificantDigits: 3,
      }).format(Number(value));
    default:
      return dropTrailingZeros(
        formatNumericCell(value, {
          numberFormat: "comma",
          decimalPlaces: 2,
          locale,
        }),
        locale,
      );
  }
}

/** `compact` and `percent` round by intent, so they go through a double. */
function formatRounded(
  asDouble: number,
  numberFormat: NumberFormat,
  decimalPlaces: number | undefined,
  maxPercentDecimals: number,
  locale: string | undefined,
): string {
  const fixed =
    decimalPlaces === undefined
      ? undefined
      : {
          minimumFractionDigits: decimalPlaces,
          maximumFractionDigits: decimalPlaces,
        };
  if (numberFormat === "compact") {
    return Intl.NumberFormat(locale ?? "en", {
      notation: "compact",
      ...fixed,
    }).format(asDouble);
  }
  if (numberFormat === "percent") {
    // Takes a RATIO and scales it — 0.2005 → "20.05%" — matching Intl's own
    // `style: "percent"` and every spreadsheet. It used to append a bare "%"
    // and scale nothing, which meant a genuine share rendered 100x too small
    // with nothing in the UI to distinguish it from a real value (#1396).
    // With no explicit decimalPlaces, cap the precision rather than take
    // Intl's default of 0 — rounding 20.05% to "20%" is the same class of
    // silent precision loss this fix exists to remove.
    return Intl.NumberFormat(locale ?? "en-US", {
      style: "percent",
      ...(fixed ?? { maximumFractionDigits: maxPercentDecimals }),
    }).format(asDouble);
  }
  return String(asDouble);
}

export function formatNumber(
  value: number | string | null | undefined,
  config: NumberFormatConfig = {},
): string {
  if (value === null || value === undefined) return "—";
  if (!isNumericCell(value)) return String(value);

  const locale = resolveLocale(config.locale);
  const bothUnset =
    config.numberFormat === undefined && config.decimalPlaces === undefined;

  if (config.context && bothUnset) {
    const { prefix = "", suffix = "" } = config;
    return `${prefix}${formatContextDefault(value, config.context, locale)}${suffix}`;
  }

  const {
    // In a context an author's precision keeps the separators; with no
    // context it stays the #911 plain number.
    numberFormat = bothUnset || config.context ? "comma" : "plain",
    decimalPlaces = bothUnset ? 2 : undefined,
    prefix = "",
    suffix = "",
  } = config;

  // A number a double cannot hold arrives as a decimal string (#1304, #1307).
  // `plain` and `comma` are exact, so they work on the digits and never go
  // through a double; `compact` and `percent` round by intent and do.
  if (numberFormat === "plain" || numberFormat === "comma") {
    return formatNumericCell(value, {
      numberFormat,
      decimalPlaces,
      prefix,
      suffix,
      locale,
    });
  }

  const formatted = formatRounded(
    Number(value),
    numberFormat,
    decimalPlaces,
    // No explicit precision: percent reads to one decimal in a context (#2226),
    // two otherwise.
    config.context ? 1 : 2,
    locale,
  );

  return `${prefix}${formatted}${suffix}`;
}

// ---------------------------------------------------------------------------
// Contrast text color (WCAG luminance)
// ---------------------------------------------------------------------------

/**
 * Label treatment for white text rendered on colored chart fills (treemap
 * cells, sunburst segments). A SOFT blurred drop-shadow — not a hard stroke —
 * keeps the text crisp on saturated/dark cells (where the shadow is invisible)
 * while lifting it enough to read on the pale child cells the palette generates
 * (light-lavender / light-cyan). A hard outline haloed every glyph and muddied
 * the text on dark cells; the shadow is cleaner and less "templated".
 *
 * Exception: the choropleth draws each region name with a soft halo in that
 * region's OWN fill (`textBorderColor`), not a dark outline: it vanishes on the
 * region itself and only shows where a name spills onto a neighbour of the
 * opposite tone (owner, 2026-10-29, #2341).
 *
 * For text whose fill color is known per element (packed circles), prefer
 * `contrastTextColor` instead — it picks black or white per cell, which beats
 * a shadow on light fills.
 */
export const FILL_LABEL_COLOR = "#ffffff";
export const FILL_LABEL_SHADOW = "rgba(0, 0, 0, 0.55)";
export const FILL_LABEL_SHADOW_BLUR = 4;

/** Spreadable ECharts series-label style for white-on-fill labels. */
export const fillLabelStyle = {
  color: FILL_LABEL_COLOR,
  textShadowColor: FILL_LABEL_SHADOW,
  textShadowBlur: FILL_LABEL_SHADOW_BLUR,
} as const;

/**
 * Pick black or white text for readability against an arbitrary background
 * color. Accepts `#rgb`, `#rrggbb`, `rgb()` / `rgba()`, and `hsl()` / `hsla()`
 * in comma, space and slash-alpha forms. Anything unparseable (named colors,
 * CSS variables, gradients, garbage) falls back to black — the old call site
 * silently produced invisible white-on-light text when fed an `rgb()` value,
 * and hsl inputs took that same fallback until #1295.
 */
export function contrastTextColor(color: string): string {
  const rgb = parseColorToRgb(color);
  if (!rgb) return "#000000";
  return relativeLuminance(rgb) > 0.179 ? "#000000" : "#ffffff";
}

function relativeLuminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours; 1 when either cannot be parsed. */
export function contrastRatio(a: string, b: string): number {
  const ra = parseColorToRgb(a);
  const rb = parseColorToRgb(b);
  if (!ra || !rb) return 1;
  const [x, y] = [relativeLuminance(ra), relativeLuminance(rb)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * Label colour for text on an arbitrary fill: ink or white, whichever
 * contrasts more. Unlike `contrastTextColor` it measures against the ink the
 * chart actually draws, not pure black, so the choice is the true maximum.
 */
export function labelColorOn(fill: string): string {
  return contrastRatio(fill, INK.light.ink) >= contrastRatio(fill, "#FFFFFF")
    ? INK.light.ink
    : "#FFFFFF";
}

/** What the owner set as the floor for a label on its fill (#2231). */
export const LABEL_MIN_CONTRAST = 4.5;

/**
 * A fill a label can be read on. A mid-tone fill has no ink or white that
 * reaches 4.5:1 (the best of the two bottoms out near 4.2), so such a fill
 * is moved toward `toward` (the card), in small steps, until one of them does.
 */
export function legibleFill(fill: string, toward: string): string {
  let out = fill;
  for (let i = 0; i < 20; i++) {
    if (contrastRatio(out, labelColorOn(out)) >= LABEL_MIN_CONTRAST) return out;
    out = mixColors(out, toward, 0.05);
  }
  return out;
}

/** `a` moved `t` (0..1) of the way toward `b`, as a hex colour. */
export function mixColors(a: string, b: string, t: number): string {
  const ra = parseColorToRgb(a);
  const rb = parseColorToRgb(b);
  if (!ra || !rb) return a;
  return (
    "#" +
    ra
      .map((v, i) =>
        Math.round(v + (rb[i] - v) * t)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

function parseHexColor(s: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (!hex) return null;
  const h = hex[1];
  if (h.length === 3) {
    return [
      Number.parseInt(h[0] + h[0], 16),
      Number.parseInt(h[1] + h[1], 16),
      Number.parseInt(h[2] + h[2], 16),
    ];
  }
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
}

function parseRgbChannel(p: string): number | null {
  const n = p.endsWith("%") ? (Number(p.slice(0, -1)) / 100) * 255 : Number(p);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(255, n));
}

function parseRgbFunctionColor(s: string): [number, number, number] | null {
  const rgb = /^(rgb|rgba)\(([^)]+)\)$/i.exec(s);
  if (!rgb) return null;
  const fn = rgb[1].toLowerCase();
  const parts = rgb[2].split(",").map((p) => p.trim());
  // Strict arity: rgb() needs exactly 3 components, rgba() exactly 4 —
  // anything else (e.g. rgb(1,2,3,4,5)) is malformed and should fall back.
  const expected = fn === "rgb" ? 3 : 4;
  if (parts.length !== expected) return null;
  const channels: number[] = [];
  for (let i = 0; i < 3; i++) {
    const n = parseRgbChannel(parts[i]);
    if (n === null) return null;
    channels.push(n);
  }
  if (fn === "rgba") {
    const alpha = Number(parts[3]);
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) return null;
  }
  return [channels[0], channels[1], channels[2]];
}

/** One channel of the standard HSL→RGB conversion, as a 0-1 fraction. */
function hueToChannel(p: number, q: number, t: number): number {
  let x = t;
  if (x < 0) x += 1;
  if (x > 1) x -= 1;
  if (x < 1 / 6) return p + (q - p) * 6 * x;
  if (x < 1 / 2) return q;
  if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
  return p;
}

/** `55%` → 0.55. Percentages only: bare numbers are invalid for S and L. */
function parsePercent(part: string): number | null {
  if (!part.endsWith("%")) return null;
  const n = Number(part.slice(0, -1));
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n)) / 100;
}

/**
 * `hsl()` / `hsla()` in the comma, space and slash-alpha forms. The shipped
 * palettes are hsl strings, so without this every chart label and styling-rule
 * cell fell back to black — unreadable on the darker half of the palette
 * (#1295).
 */
function parseHslFunctionColor(s: string): [number, number, number] | null {
  const hsl = /^hsla?\(([^)]*)\)$/i.exec(s);
  if (!hsl) return null;
  // Linear time: \s* around the lazy group backtracked cubically (#2101).
  const parts = hsl[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length !== 3 && parts.length !== 4) return null;
  const hue = Number(parts[0].replace(/deg$/i, ""));
  const sat = parsePercent(parts[1]);
  const light = parsePercent(parts[2]);
  if (!Number.isFinite(hue) || sat === null || light === null) return null;
  if (parts.length === 4) {
    const alpha = Number(parts[3].replace(/%$/, ""));
    if (!Number.isFinite(alpha)) return null;
  }
  const h = (((hue % 360) + 360) % 360) / 360;
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  return [
    Math.round(hueToChannel(p, q, h + 1 / 3) * 255),
    Math.round(hueToChannel(p, q, h) * 255),
    Math.round(hueToChannel(p, q, h - 1 / 3) * 255),
  ];
}

function parseColorToRgb(input: string): [number, number, number] | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  return (
    parseHexColor(s) ?? parseRgbFunctionColor(s) ?? parseHslFunctionColor(s)
  );
}

// ---------------------------------------------------------------------------
// HTML escaping for tooltip content (prevents XSS via database values)
// ---------------------------------------------------------------------------

/** Escape HTML special characters in a string to prevent injection. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------------------
// ECharts tooltip formatter
// ---------------------------------------------------------------------------

export interface TooltipParam {
  seriesName?: string;
  name?: string;
  value?: number | string | (number | string)[];
  marker?: string;
  dataIndex?: number;
}

/**
 * Build an ECharts tooltip formatter function that applies consistent number
 * formatting across all chart types. Works with both single and array params
 * (item trigger vs axis trigger).
 */
export function buildTooltipFormatter(
  config: NumberFormatConfig = {},
  options: { total?: boolean } = {},
): (params: unknown) => string {
  // Full figures with separators (#2226); the author's format, if any, wins.
  const tooltipConfig: NumberFormatConfig = { context: "tooltip", ...config };
  // Values sit flush right so a column of figures lines up.
  const row = (left: string, val: string) =>
    `${left}<span style="float:right;margin-left:16px"><b>${val}</b></span>`;

  return (params: unknown) => {
    const items = Array.isArray(params)
      ? (params as TooltipParam[])
      : [params as TooltipParam];
    const header = escapeHtml(String(items[0]?.name ?? ""));
    let total = 0;
    const lines = items.map((p) => {
      const raw = Array.isArray(p.value) ? p.value[1] : p.value;
      if (typeof raw === "number" && Number.isFinite(raw)) total += raw;
      const val =
        typeof raw === "number"
          ? escapeHtml(formatNumber(raw, tooltipConfig))
          : escapeHtml(String(raw ?? ""));
      const label = p.seriesName ? `${escapeHtml(p.seriesName)}: ` : "";
      // marker is ECharts-generated HTML (colored dot) — safe to pass through
      const marker = typeof p.marker === "string" ? p.marker : "";
      return row(`${marker} ${label}`, val);
    });
    if (options.total && items.length > 1) {
      lines.push(
        row("Total: ", escapeHtml(formatNumber(total, tooltipConfig))),
      );
    }
    return header
      ? `${header}<br/>${lines.join("<br/>")}`
      : lines.join("<br/>");
  };
}

/**
 * Build a tooltip formatter for percent-stacked charts.
 * Shows "pct% (absolute)" for each series item.
 *
 * @param seriesKeys - ordered series key names
 * @param data       - the original data rows (used to look up absolute values)
 * @param locale     - the dashboard's locale (#2483); unset keeps the English figures
 */
export function buildPercentTooltipFormatter(
  seriesKeys: string[],
  data: Record<string, unknown>[],
  locale?: string,
): (params: unknown) => string {
  return (params: unknown) => {
    const items = Array.isArray(params)
      ? (params as TooltipParam[])
      : [params as TooltipParam];
    const header = escapeHtml(String(items[0]?.name ?? ""));
    const lines = items.map((p) => {
      const pct =
        typeof p.value === "number"
          ? formatOneDecimal(p.value, locale)
          : p.value;
      const rowIdx = p.dataIndex ?? 0;
      const seriesKey =
        seriesKeys.find((k) => k === p.seriesName) ?? seriesKeys[0];
      const absValue = seriesKey ? data[rowIdx]?.[seriesKey] : "";
      const safeName = escapeHtml(String(p.seriesName ?? ""));
      let absText = "";
      if (locale && typeof absValue === "number") {
        absText = formatNumber(absValue, { context: "tooltip", locale });
      } else if (absValue != null) {
        absText = formatCell(absValue);
      }
      const safeAbs = escapeHtml(absText);
      // marker is ECharts-generated HTML (colored dot) — safe to pass through
      return `${p.marker ?? ""} ${safeName}: ${pct}% (${safeAbs})`;
    });
    return `<strong>${header}</strong><br/>${lines.join("<br/>")}`;
  };
}

// ---------------------------------------------------------------------------
// Axis label auto-rotation and truncation
// ---------------------------------------------------------------------------

export interface CategoryAxisLabelOptions {
  /** Override the automatic rotation angle. -1 means automatic (sentinel). */
  rotateOverride?: number;
  /** Maximum label length before truncation (default: 15). */
  maxLabelLength?: number;
  /** Container width in pixels — used for width-based auto-rotation. */
  containerWidth?: number;
  /**
   * The axis the categories sit on (default "x"). On "y" (horizontal bars)
   * they stack vertically, so width-per-label says nothing about crowding and
   * the free space is the left gutter: no auto-rotation, and truncation is
   * budgeted against the width instead of a fixed length (#1420).
   */
  categoryAxis?: "x" | "y";
  /** The chart is in compact mode (8px grid margins, no value-axis labels). */
  compact?: boolean;
  /** A data zoom is on: the visible span is not the whole axis, keep ECharts' auto interval. */
  zoom?: boolean;
  /**
   * Horizontal pixels the chart's grid takes from the card: both margins plus
   * the value-axis labels. Default 72 (16 + 16 + 40), 16 when compact; a chart
   * with a wider grid passes its own.
   */
  insets?: number;
}

export interface CategoryAxisLabelConfig {
  show: boolean;
  rotate: number;
  formatter?: (value: string) => string;
  /** Cut each label to its own band with "…" (auto mode). */
  width?: number;
  overflow?: "truncate";
  ellipsis?: string;
  /** 0 shows every label; unset lets ECharts skip. */
  interval?: 0;
  /** Skip the labels that would collide instead of rotating them. */
  hideOverlap: boolean;
  tooltip: { show: boolean };
}

/**
 * Horizontal pixels the line chart's grid takes (`left: 48`, `right: 56` with a
 * second axis else 16). Its value labels (about 40px each) are contained inside
 * the grid, so they come on top of the margins.
 */
export function lineAxisInsets(compact: boolean, dualAxis: boolean): number {
  if (compact) return 16;
  const right = dualAxis ? 56 + 40 : 16;
  return 48 + 40 + right;
}

/** A label formatter that cuts to `maxLength` characters, ending in "…". */
function cutTo(maxLength: number) {
  return (value: string) =>
    value.length > maxLength ? value.slice(0, maxLength - 1) + "\u2026" : value;
}

/** Below this band width even a cut label is unreadable, so labels skip. */
const MIN_LABEL_BAND = 28;

/**
 * Auto mode: cut each label to its own band with "…" and show every label
 * (`interval: 0` on x; `hideOverlap` stays on as a safety net for a grid wider
 * than assumed). A y axis stacks its labels by row height, which the width
 * says nothing about, so it keeps ECharts' interval and lets it skip by height.
 * Undefined when even the shortest cut cannot fit (a band under MIN_LABEL_BAND).
 */
function bandLabel(
  categoryCount: number,
  containerWidth: number,
  categoryAxis: "x" | "y",
  { compact, insets }: { compact: boolean; insets?: number },
): CategoryAxisLabelConfig | undefined {
  const isY = categoryAxis === "y";
  const gridInsets = insets ?? (compact ? 16 : 72);
  const room = isY
    ? Math.floor(containerWidth / 3) - 6
    : (containerWidth - gridInsets) / Math.max(categoryCount, 1) - 6;
  if (room < MIN_LABEL_BAND - 6) return undefined;
  return {
    show: true,
    rotate: 0,
    width: Math.floor(room),
    overflow: "truncate",
    ellipsis: "\u2026",
    ...(isY ? {} : { interval: 0 as const }),
    hideOverlap: true,
    tooltip: { show: true },
  };
}

/**
 * Compute axis label rotation and truncation based on category count.
 * - Automatic never rotates (#2226); an explicit `rotateOverride` does
 * - A crowded axis skips labels that would overlap
 * - Auto mode cuts each label to its own band with "…" and shows every label
 *   (`interval: 0`: left on auto, ECharts measures the uncut text and still
 *   skips). Only when even the shortest cut cannot fit (a band under
 *   MIN_LABEL_BAND) does it fall back to skipping, and with a data zoom on
 *   it keeps ECharts' auto interval. Horizontal bars cut to the left gutter.
 * - Where a character cut applies (explicit angle, unknown width, zoom, too
 *   narrow) labels longer than maxLabelLength are truncated with "…" (U+2026)
 * - ECharts axisPointer tooltip shows the full text on hover
 * - Category labels are never hidden: a compact container drops the value
 *   axis, since a chart with no category names identifies nothing (#1247)
 *
 * A `rotateOverride` of -1 is the "automatic" sentinel from the UI and is
 * normalized to undefined so the category-count heuristic applies.
 */
export function buildCategoryAxisLabel(
  categoryCount: number,
  options: CategoryAxisLabelOptions = {},
): CategoryAxisLabelConfig {
  const {
    maxLabelLength = 15,
    containerWidth,
    categoryAxis = "x",
    compact = false,
    zoom = false,
  } = options;
  // Normalize -1 sentinel (automatic mode) to undefined so ECharts uses its
  // default auto-rotation instead of receiving an invalid rotate: -1.
  const rotateOverride =
    options.rotateOverride === -1 ? undefined : options.rotateOverride;

  // Automatic never rotates (#2226): a long category is cut with "…" and a
  // crowded axis skips labels (hideOverlap below). Only an angle the author
  // picked rotates.
  const rotate = rotateOverride ?? 0;

  if (containerWidth && rotateOverride === undefined && !zoom) {
    const band = bandLabel(categoryCount, containerWidth, categoryAxis, {
      compact,
      insets: options.insets,
    });
    if (band) return band;
  }

  // Width-aware truncation: tighter limit in narrow containers. A compact
  // container is by definition under 400px, so it already gets the tight
  // budget — going tighter still collapses common-prefix labels
  // ("Widget A".."Widget G") into seven identical stubs (#1247).
  const effectiveMaxLength =
    containerWidth && containerWidth < 400
      ? Math.min(maxLabelLength, 10)
      : maxLabelLength;
  const needsTruncation =
    categoryCount >= 8 ||
    (containerWidth !== undefined && containerWidth < 400);
  // Where truncation applies, a "y" axis budgets against the left gutter
  // instead of the fixed length; fewer names in a wide card stay whole.
  // ponytail: ~7px per char at 12px font, gutter capped at a third of the
  // width. A pixel-measured `overflow: "truncate"` is the upgrade if the
  // estimate proves too coarse for wide glyphs.
  const maxLength =
    categoryAxis === "y" && containerWidth
      ? Math.max(10, Math.floor(containerWidth / 3 / 7))
      : effectiveMaxLength;
  const formatter = needsTruncation ? cutTo(maxLength) : undefined;

  return {
    show: true,
    rotate,
    formatter,
    hideOverlap: true,
    tooltip: { show: true },
  };
}

// ---------------------------------------------------------------------------
// Reference lines (markLine)
// ---------------------------------------------------------------------------

export interface ReferenceLine {
  value: number;
  label?: string;
  color?: string;
}

/**
 * Parse a JSON string of reference lines. Returns empty array on
 * invalid input or missing values.
 */
export function parseReferenceLines(
  input: string | undefined,
): ReferenceLine[] {
  if (!input) return [];
  try {
    const parsed = JSON.parse(input);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item: unknown): item is ReferenceLine =>
        typeof item === "object" &&
        item !== null &&
        "value" in item &&
        typeof (item as ReferenceLine).value === "number",
    );
  } catch {
    return [];
  }
}

/** One ECharts markLine datum. Exactly one of xAxis/yAxis is set. */
interface MarkLineDatum {
  xAxis?: number;
  yAxis?: number;
  label: {
    formatter: string;
    position: "insideEndTop" | "start";
    distance: [number, number];
    width?: number;
    overflow?: "truncate";
  };
  lineStyle: { color: string; type: "dashed" };
}

/** Height of one row of reference labels above a horizontal chart. */
export const REF_LABEL_ROW = 14;

/**
 * Build ECharts markLine data from reference lines.
 *
 * `axis` names the chart's VALUE axis, which is not always Y: a horizontal bar
 * chart swaps them (bar-chart.tsx), so the reference value belongs on X there.
 * Anchoring a numeric value to the category axis does not error — ECharts
 * silently drops the line when the value is outside the ordinal extent, and
 * draws it on the wrong row when it happens to fall inside (#1548).
 *
 * The label follows the axis because the line's orientation does.
 * `insideEndTop` renders rotated 90 degrees on a vertical line, so the X case
 * uses an end point — unrotated, just above the line. GanttChart has anchored on the
 * value axis this way since it was written (gantt-chart.tsx).
 *
 * No two labels can print over each other, wherever the lines fall, because
 * each has its own place (#2778): a column of the plot, the last one at its
 * right end, or, on a horizontal chart, a row above it. `room` is what long
 * labels are truncated to fit: the plot width for columns, the card width for
 * rows. 0 (not measured) leaves them whole.
 */
export function buildMarkLineFromRefs(
  lines: ReferenceLine[],
  axis: "x" | "y" = "y",
  room = 0,
) {
  if (!lines.length) return undefined;
  const onX = axis === "x";
  const column = Math.floor(room / lines.length);
  const width = onX ? Math.round(room / 3) : column - 10;
  return {
    silent: true,
    symbol: "none",
    data: lines.map((line, i): MarkLineDatum => ({
      ...(onX ? { xAxis: line.value } : { yAxis: line.value }),
      label: {
        formatter: line.label ?? String(line.value),
        // "start" is the top: the horizontal bar's category axis is inverse,
        // which flips a vertical markLine too (#2778).
        position: onX ? "start" : "insideEndTop",
        // [along the line, away from it], in px; 5 is ECharts' own gap.
        distance: onX
          ? [5, 5 + i * REF_LABEL_ROW]
          : [5 + (lines.length - 1 - i) * column, 5],
        ...(room ? { width, overflow: "truncate" as const } : {}),
      },
      lineStyle: {
        color: line.color ?? "#888",
        type: "dashed",
      },
    })),
  };
}

/**
 * Value-axis options that stretch the extent to the reference values. ECharts
 * ignores a markLine when it sizes an axis, so a target above the data was
 * dropped (#2778). `dataMin`/`dataMax` join the data extent, so the axis
 * still ends on a round tick.
 */
export function refAxisExtent(lines: ReferenceLine[]) {
  if (!lines.length) return {};
  const values = lines.map((line) => line.value);
  return { dataMin: Math.min(...values), dataMax: Math.max(...values) };
}

/**
 * Where a value sits along a value axis that shows `values` and zero: 0 at the
 * low end, 1 at the high end.
 *
 * ponytail: estimated from the data. ECharts rounds the last tick up, so the
 * real spot is a little nearer zero; read the drawn axis if that ever matters.
 */
export function axisShare(values: number[]) {
  const min = values.reduce((low, v) => Math.min(low, v), 0);
  const max = values.reduce((high, v) => Math.max(high, v), 0);
  return (value: number) => (value - min) / (max - min || 1);
}

/**
 * Return `color` at zero alpha, preserving its hue (#1244).
 *
 * Gradient fades must end on the same colour transparent — NOT on
 * `rgba(255,255,255,0)`. Canvas interpolates gradients in non-premultiplied
 * RGBA, so fading a saturated colour to transparent white washes through pale
 * grey, which is half of why the dark-mode area fill looked muddy.
 */
export function fadeToTransparent(color: string): string {
  const c = color.trim();
  if (c.startsWith("hsla(") || c.startsWith("rgba(")) {
    // Already has an alpha channel — replace it with 0.
    return c.replace(/,\s*[\d.]+\s*\)$/, ", 0)");
  }
  if (c.startsWith("hsl(")) {
    return `hsla(${c.slice(4, -1)}, 0)`;
  }
  if (c.startsWith("rgb(")) {
    return `rgba(${c.slice(4, -1)}, 0)`;
  }
  // #rgb / #rrggbb → 8-digit hex with zero alpha.
  if (/^#[0-9a-f]{6}$/i.test(c)) return `${c}00`;
  if (/^#[0-9a-f]{3}$/i.test(c)) {
    const [, r, g, b] = c;
    return `#${r}${r}${g}${g}${b}${b}00`;
  }
  // Unknown format (e.g. a raw CSS var). Fade to transparent black rather
  // than white — white is the bug this function exists to prevent.
  return "rgba(0, 0, 0, 0)";
}

/**
 * Build the "No data" option with a theme-aware text color.
 *
 * Matches the exact --muted-foreground hex the registered ECharts themes use
 * for axis/legend text (#686E7A light, #959BA6 dark) so the empty message
 * reads as the same muted tone as the rest of the chart, not an ad-hoc gray.
 *
 * `dark` is a required argument, not a DOM read. This used to call an isDark()
 * helper that read <html class="dark"> synchronously; every caller invokes it
 * from inside a useMemo whose deps carry no theme entry, so the colour froze
 * at mount-time theme (#1286). Making it a parameter forces each caller to
 * subscribe via useDarkMode() and makes the compiler the enforcement.
 */
export function buildEmptyDataOption(dark: boolean): EChartsOption {
  return {
    title: {
      text: "No data",
      left: "center",
      top: "center",
      textStyle: {
        color: dark ? "#959BA6" : "#686E7A",
        fontSize: 14,
        fontWeight: "normal",
      },
    },
  };
}

/**
 * Series keys — every key but `labelKey` — in first-seen order across ALL rows,
 * so a series missing from the first row is not dropped. An object under
 * `properties` is the app's raw query row, kept for click actions (#1598), not
 * a series; a scalar series that is itself named `properties` still counts.
 */
export function collectSeriesKeys(
  data: Record<string, unknown>[],
  labelKey: string,
): string[] {
  const seen = new Set<string>();
  for (const row of data) {
    for (const [k, v] of Object.entries(row)) {
      const isContainer =
        k === "properties" && typeof v === "object" && v !== null;
      if (k !== labelKey && !isContainer) seen.add(k);
    }
  }
  return [...seen];
}

/**
 * Auto-derive a screen-reader description from a chart's data shape.
 * Used by bar/line/etc. when the caller does not pass an explicit
 * ariaDescription — replaces the generic ECharts "This is a chart"
 * fallback with something that names the rows, series count and series.
 *
 * @param chartType   Human-readable chart kind, e.g. "Bar chart"
 * @param data        The row array passed to the chart
 * @param labelKey    The row key that holds the X / category label
 *                    (excluded from the series-key enumeration)
 * @param rowNoun     What a row represents — "categories" / "points" / etc.
 */
export function buildAutoAriaDescription(
  chartType: string,
  data: Record<string, unknown>[],
  labelKey: string,
  rowNoun: string,
): string {
  if (!data.length) return `${chartType} with no data`;
  const seriesKeys = collectSeriesKeys(data, labelKey);
  const seriesPart = seriesKeys.length
    ? `${seriesKeys.length} series: ${seriesKeys.join(", ")}`
    : "0 series";
  return `${chartType} with ${data.length} ${rowNoun} and ${seriesPart}`;
}

/**
 * Compact/responsive breakpoints used consistently across all ECharts components.
 * A chart is "compact" when its container is narrower than 300px.
 * The legend is hidden when the container height is below 200px.
 */
export interface CompactState {
  compact: boolean;
  hideLegend: boolean;
}

/**
 * Derive compact and hideLegend flags from measured container dimensions.
 * Both flags are false when dimensions are not yet known (width === 0).
 */
export function getCompactState(width: number, height: number): CompactState {
  return {
    compact: width > 0 && width < 300,
    hideLegend: width > 0 && height < 200,
  };
}

/**
 * Compute the effective showLegend flag, accounting for:
 * - the explicit prop (when provided)
 * - the number of series (auto-show when > 1)
 * - the hideLegend responsive flag
 */
export function resolveShowLegend(
  showLegend: boolean | undefined,
  seriesCount: number,
  hideLegend: boolean,
): boolean {
  // A single series has nothing to tell apart, so the legend stays hidden even
  // when the author switched it on (owner, 2026-10-15; #2226).
  const autoShow = (showLegend ?? true) && seriesCount > 1;
  return hideLegend ? false : autoShow;
}

/**
 * Clicking a legend entry isolates it; clicking it again restores all
 * (#2226). `selected` is the map ECharts sends with `legendselectchanged`,
 * after it has toggled `name`. Returns the action to dispatch next, if any.
 */
export function legendIsolateAction(
  selected: Record<string, boolean>,
  name: string,
): "legendInverseSelect" | "legendAllSelect" | null {
  if (selected[name] !== false) return null;
  const entries = Object.values(selected);
  const on = entries.filter(Boolean).length;
  if (on === 0) return "legendAllSelect";
  return on === entries.length - 1 ? "legendInverseSelect" : null;
}

// any: ECharts and zrender type each event differently; handlers only pass through.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (e: any) => void;
interface CursorChart {
  on(name: string, h: Handler): unknown;
  off(name: string, h: Handler): unknown;
  getZr(): {
    on(name: string, h: Handler): unknown;
    off(name: string, h: Handler): unknown;
    setCursorStyle(c: string): void;
  };
}

/**
 * A chart with no click action shows no hand (#2406). zrender gives every mark
 * `cursor: pointer` and ECharts' `series.cursor` reaches only some of them
 * (not lines, areas, labels, gauge pointers, map regions, sankey links), so
 * this resets the cursor once, at the zrender layer. The hand stays where a
 * click does act: legend items and treemap nodes (zoom, breadcrumb). A mark
 * that names its own cursor, such as a slider handle, is left alone. Returns
 * the detach function.
 */
export function defaultCursorUnlessClickable(chart: CursorChart): () => void {
  const zr = chart.getZr();
  let acts = false;
  // ECharts dispatches its mouse events before zrender runs our handler below.
  const onChartMove: Handler = (p: {
    componentType?: string;
    seriesType?: string;
  }) => {
    acts = p.componentType === "legend" || p.seriesType === "treemap";
  };
  const onZrMove: Handler = (e: { target?: { cursor?: string } }) => {
    if (!acts && e.target?.cursor === "pointer") zr.setCursorStyle("default");
    acts = false;
  };
  chart.on("mousemove", onChartMove);
  zr.on("mousemove", onZrMove);
  return () => {
    chart.off("mousemove", onChartMove);
    zr.off("mousemove", onZrMove);
  };
}

/**
 * The default cursor over a map region that has no data, in a chart whose marks
 * act on click (#2783). ECharts appends a bare `{ name }` for such a region, so
 * it has no `value`; `series.cursor` is per series and cannot say so. Returns
 * the detach function.
 */
export function defaultCursorOverEmptyRegion(chart: CursorChart): () => void {
  const zr = chart.getZr();
  // zrender has set its own cursor by now: ECharts' handlers run last.
  const onChartMove: Handler = (p: {
    seriesType?: string;
    data?: { value?: unknown };
  }) => {
    if (p.seriesType === "map" && p.data?.value === undefined) {
      zr.setCursorStyle("default");
    }
  };
  chart.on("mousemove", onChartMove);
  return () => {
    chart.off("mousemove", onChartMove);
  };
}

/** A mark's name or a selected value, compared as text: 7 and "7" are one mark. */
function markKey(v: unknown): string {
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
}

export interface HighlightDatum {
  name?: unknown;
  itemStyle?: { color?: string };
}

/**
 * Highlight rule (#2226): a clicked or filtered value keeps its colour, the
 * rest drop to soft grey. A datum with no `itemStyle.color` of its own keeps
 * the palette colour, which is what "untouched" means for the selected one.
 * Nothing selected leaves the data as it is. Returns new objects.
 */
export function highlight<T extends HighlightDatum>(
  series: T[],
  selected: unknown[] | undefined,
  dark: boolean,
): T[] {
  if (!selected?.length) return series;
  const keep = new Set(selected.map(markKey));
  const soft = dark ? HIGHLIGHT_SOFT.dark : HIGHLIGHT_SOFT.light;
  return series.map(
    (d) =>
      keep.has(markKey(d.name))
        ? d
        : { ...d, itemStyle: { ...d.itemStyle, color: soft } },
    // ponytail: the spread keeps every other field of T, so the cast is safe
  );
}

/**
 * ECharts legend config. Bottom-aligned everywhere, per the design system
 * (design-review skill §4) — pie and radar already were, and the top/left/right
 * positions the editor used to offer contradicted it (#1592). Type "scroll"
 * keeps long legends usable.
 */
export function buildLegend(show: boolean) {
  return show ? { type: "scroll" as const, bottom: 0 } : undefined;
}

/**
 * Standard ECharts grid with compact-aware margins, reserving room beneath the
 * plot when a legend is shown so the two never overlap.
 */
export function buildCompactGrid(compact: boolean, showLegend: boolean) {
  const base = compact ? 8 : 16;
  return {
    left: base,
    right: base,
    top: base,
    bottom: showLegend ? 40 : compact ? 8 : 24,
    containLabel: true,
  };
}

/**
 * Resolve a color for a cell using styling rules (preferred) or legacy color
 * thresholds as fallback. Returns undefined when no rule matches.
 *
 * `unknown`, not `number`: the caller must hand over the RAW cell, because the
 * rule engine is the only thing that can tell a null from a zero. Coercing
 * first — `Number(null)` is 0 — made a missing cell indistinguishable from a
 * real zero, and made `is_null` / `is_not_null` inert on every chart that did
 * it (#1655).
 */
export function resolveItemColor(
  value: unknown,
  stylingRules: StylingRule[] | undefined,
  paramValues?: Record<string, unknown>,
): string | undefined {
  if (stylingRules?.length) {
    return resolveStylingRuleColor(value, stylingRules, paramValues);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Gauge threshold zones
// ---------------------------------------------------------------------------

/**
 * Parse gauge threshold zones from a JSON string into the ECharts
 * axisLine.lineStyle.color format: [[percentage, color], ...]
 * Each zone's value is normalized to a 0-1 percentage of the min-max range.
 */
export function parseGaugeThresholdZones(
  input: string | undefined,
  min: number,
  max: number,
): [number, string][] {
  const DEFAULT_ZONE: [number, string][] = [[1, "#E6EBF8"]];
  if (!input) return DEFAULT_ZONE;
  try {
    const parsed = JSON.parse(input);
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_ZONE;
    const range = max - min;
    if (range <= 0) return DEFAULT_ZONE;
    const zones = parsed.filter(
      (z: unknown): z is { value: number; color: string } =>
        typeof z === "object" && z !== null && "value" in z && "color" in z,
    );
    return zones.map(
      (z) => [(z.value - min) / range, z.color] as [number, string],
    );
  } catch {
    return DEFAULT_ZONE;
  }
}

// ---------------------------------------------------------------------------
// Pie chart Top-N grouping
// ---------------------------------------------------------------------------

/**
 * Group pie chart data by keeping the N largest slices and aggregating the
 * rest into an "Other" slice. Returns the original data when topN is 0 or
 * >= data length.
 *
 * Selects by VALUE, not by position. The previous version sliced the first N
 * rows and documented "data must already be sorted descending" — a
 * precondition nothing enforced. The pie chart's `sortSlices` defaults to
 * false, so a query without ORDER BY meant "Top 5" showed the first five rows
 * and could bury the largest value in "Other" (#1287).
 *
 * Survivors keep their INPUT order, so `sortSlices` still decides display
 * order; this only decides which slices survive.
 */
export function groupTopN(
  data: PieChartDataPoint[],
  topN: number,
): PieChartDataPoint[] {
  if (!data.length || topN <= 0 || topN >= data.length) return data;

  const cutoff = [...data]
    .sort((a, b) => b.value - a.value)
    .slice(0, topN)
    .map((d) => d.name);
  const keep = new Set(cutoff);

  const top: PieChartDataPoint[] = [];
  let otherValue = 0;
  for (const d of data) {
    // Delete on match so duplicate names don't all survive on one slot.
    if (keep.delete(d.name)) top.push(d);
    else otherValue += d.value;
  }

  return [...top, { name: "Other", value: otherValue }];
}

// ---------------------------------------------------------------------------
// Time-axis detection
// ---------------------------------------------------------------------------

/**
 * Time-axis tick labels (#2227), by the tick's own time unit: hours and below
 * read hours and minutes, days `MMM d`, months and years the month with the year added
 * once, on the first drawn tick of each year. Ticks are often quarterly, so
 * the year keys on changing, not on January. ECharts also formats, but never
 * draws, a tick at the data's first and last date; those are day-level, so
 * only month-level ticks touch the remembered year. Index 0 starts a pass.
 */
export function buildTimeAxisLabelFormatter(locale?: string) {
  const tag = resolveLocale(locale) ?? "en-US";
  // Times stay on the 24-hour clock in every locale (#2483).
  const dayFmt = new Intl.DateTimeFormat(tag, {
    month: "short",
    day: "numeric",
  });
  let lastYear: number | undefined;
  return (
    value: number | string,
    index: number,
    extra?: { time?: { upperTimeUnit?: string } },
  ): string => {
    if (index === 0) lastYear = undefined;
    const d = new Date(value);
    const unit = extra?.time?.upperTimeUnit;
    if (unit === "millisecond" || unit === "second") {
      // Sub-minute ticks differ only in seconds, so an hours-and-minutes tick would repeat.
      const hms = d.toLocaleTimeString("en-GB");
      return unit === "second"
        ? hms
        : `${hms}.${String(d.getMilliseconds()).padStart(3, "0")}`;
    }
    if (unit === "hour" || unit === "minute") {
      return d.toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    if (unit === "day") return dayFmt.format(d);
    const month = d.toLocaleString(tag, { month: "short" });
    const year = d.getFullYear();
    const label = year === lastYear ? month : `${month} ${year}`;
    lastYear = year;
    return label;
  };
}

// The text ECharts' time axis can place: year-month[-day], optionally a clock
// and a zone. `new Date()` alone reads 'Store 1' as 1 January 2001.
const MONTH_SHAPE = /^\d{4}[-/]\d{1,2}$/;
const DAY_SHAPE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/;
const CLOCK_SHAPE = /^\d{1,2}:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/;
// A year sent as text (`released::text`); a year sent as a number is a category.
const YEAR_TEXT = /^(?:19|20)\d\d$/;

// Epoch seconds (2001 to 2286); anything smaller is a count, a month, an age.
const isEpochSeconds = (n: number) => n >= 1e9 && n < 1e10;
// Epoch milliseconds, either side of 1970 (not between late 1966 and early 1973).
const isEpochMillis = (n: number) => Math.abs(n) >= 1e11 && Math.abs(n) < 1e13;

function hasDateShape(text: string): boolean {
  const split = text.search(/[T ]/);
  if (split === -1) return MONTH_SHAPE.test(text) || DAY_SHAPE.test(text);
  return (
    DAY_SHAPE.test(text.slice(0, split)) &&
    CLOCK_SHAPE.test(text.slice(split + 1))
  );
}

function isTimeValue(v: unknown): boolean {
  if (typeof v === "number") return isEpochSeconds(v) || isEpochMillis(v);
  if (typeof v !== "string") return false;
  if (YEAR_TEXT.test(v)) return true;
  return hasDateShape(v) && !Number.isNaN(new Date(v).getTime());
}

/**
 * A time column as ECharts reads it: numbers are milliseconds. The unit is the
 * column's, read off the same sample as isTimeSeriesData, so an epoch-seconds
 * value before 2001 is not left as milliseconds.
 */
export function toTimeAxisValues<T>(values: T[]): (T | number)[] {
  const inSeconds = values
    .slice(0, 5)
    .some((v) => typeof v === "number" && isEpochSeconds(v));
  return inSeconds
    ? values.map((v) => (typeof v === "number" ? v * 1000 : v))
    : values;
}

/**
 * Check if x-axis values look like dates/timestamps.
 * Samples up to the first 5 values: all of them must be an unambiguous date.
 */
export function isTimeSeriesData(values: unknown[]): boolean {
  if (values.length === 0) return false;
  return values.slice(0, 5).every(isTimeValue);
}

let measureContext: CanvasRenderingContext2D | null | undefined;

/**
 * Width in px of `text` in the chart face. Measured on a canvas so a column
 * sized from it fits its longest label (#2231); where there is no canvas
 * (a server render, jsdom) it falls back to a flat 0.6em per character.
 */
export function measureTextWidth(text: string, fontSize = 11): number {
  if (measureContext === undefined) {
    try {
      measureContext = document.createElement("canvas").getContext("2d");
    } catch {
      measureContext = null;
    }
  }
  if (!measureContext) return text.length * fontSize * 0.6;
  measureContext.font = `${fontSize}px ${CHART_FONT_FAMILY}`;
  return measureContext.measureText(text).width;
}

/**
 * `labelColorOn`, unless neither the chart's ink nor white reaches the floor.
 * That happens on a narrow band of mid-tone fills (relative luminance about
 * 0.183-0.214), where the fallback is pure black: it only ever picks black,
 * never white, and clears 4.5:1 across the whole band. This is the
 * owner-approved exception to the "no pure #000" design rule (decision
 * 2026-10-29 on #2341), so a region label is readable on any fill.
 */
export function readableLabelColor(fill: string): string {
  const c = labelColorOn(fill);
  return contrastRatio(fill, c) >= LABEL_MIN_CONTRAST
    ? c
    : contrastTextColor(fill);
}
