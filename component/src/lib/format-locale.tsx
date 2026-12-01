import * as React from "react";
import { createContext, useContext } from "react";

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
 * `Intl` rejects (a hand-edited layout) falls back to the default instead of
 * throwing in a widget.
 */
export function resolveLocale(tag: string | undefined): string | undefined {
  if (!tag) return undefined;
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    return canonical === "en-US" ? undefined : canonical;
  } catch {
    return undefined;
  }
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
