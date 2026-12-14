/**
 * True when the whole value is a well-formed http, https, mailto or tel
 * address (#2630). Anything else, including text around the address or an
 * address the URL parser rejects ("https://", a non-numeric port), is not a
 * link. The scheme must start the string, so "java\tscript:" and
 * "javascript:" never match.
 */
const SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

export function isLinkUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^(?:https?|mailto|tel):\S+$/i.test(value))
    return false;
  try {
    return SCHEMES.has(new URL(value).protocol);
  } catch {
    return false;
  }
}
