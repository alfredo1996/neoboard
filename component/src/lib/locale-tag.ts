/**
 * The one check for a dashboard locale tag (#2483), shared by the reader
 * (`resolveLocale`) and the server (the PUT route and the import), so they
 * cannot disagree. No React: the server imports it too.
 *
 * Returns the canonical tag, or `undefined` for one that is malformed or that
 * `Intl` has no data for. `Intl.getCanonicalLocales` alone accepts `zz`, and
 * `Intl` then formats with the reader's own locale, which a dashboard must
 * never do.
 */
export function canonicalLocale(tag: string): string | undefined {
  try {
    const canonical = Intl.getCanonicalLocales(tag);
    if (canonical.length !== 1) return undefined;
    return Intl.NumberFormat.supportedLocalesOf(canonical[0]).length === 1
      ? canonical[0]
      : undefined;
  } catch {
    return undefined;
  }
}
