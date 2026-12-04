import * as React from "react";
import { createContext, useContext } from "react";
import { canonicalLocale } from "./locale-tag";

/**
 * The locale a dashboard's numbers and dates are written in (#2483). The
 * dashboard sets it, so every reader sees the same figures; the browser's own
 * locale is never consulted. Same pattern as `WidgetSizeContext`.
 *
 * `undefined` means "as before": the hand-built K/M/B axis, en-GB 24-hour
 * times and en-US months. English (US) resolves to it too, so choosing it
 * changes nothing.
 */
const FormatLocaleContext = createContext<string | undefined>(undefined);

/**
 * The canonical tag to format with, or `undefined` for the default. A tag
 * `Intl` cannot honour (a hand-edited layout) falls back to the default instead
 * of throwing in a widget or borrowing the reader's locale.
 */
export function resolveLocale(tag: string | undefined): string | undefined {
  const canonical = tag ? canonicalLocale(tag) : undefined;
  return canonical === "en-US" ? undefined : canonical;
}

/** A share already scaled to 0-100, to one decimal: `72.5` / `72,5` (#2483). */
export function formatOneDecimal(value: number, locale?: string): string {
  const tag = resolveLocale(locale);
  // No locale is `toFixed`, byte for byte: Intl would print -0 as "-0.0".
  if (!tag) return value.toFixed(1);
  return value.toLocaleString(tag, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

export function useFormatLocale(): string | undefined {
  return useContext(FormatLocaleContext);
}

export function FormatLocaleProvider({
  locale,
  children,
}: Readonly<{ locale: string | undefined; children: React.ReactNode }>) {
  return (
    <FormatLocaleContext.Provider value={resolveLocale(locale)}>
      {children}
    </FormatLocaleContext.Provider>
  );
}
