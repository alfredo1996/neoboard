/**
 * True when the whole value is an http, https, mailto or tel address (#2630).
 * Anything else, including text around the address, is not a link. The scheme
 * must start the string, so "java\tscript:" and "javascript:" never match.
 */
export function isLinkUrl(value: unknown): value is string {
  return (
    typeof value === "string" && /^(?:https?|mailto|tel):\S+$/i.test(value)
  );
}
