/**
 * Whether a blank key may reuse the saved one (#2417): only when the kind and
 * the address origin are both unchanged, so a saved key never goes to a host
 * the admin has just typed in. Pure; the server and the form share it.
 */
export function sameTarget(
  a: { kind: string; baseUrl?: string | null },
  b: { kind: string; baseUrl?: string | null },
): boolean {
  return (
    a.kind === b.kind &&
    (!KIND_USES_ADDRESS[a.kind] || originOf(a.baseUrl) === originOf(b.baseUrl))
  );
}

/**
 * Whether two address the very same endpoint (#2854): the full address, not the
 * origin, since another path on one host can be another list of models. Ticks
 * belong to it.
 */
export function sameEndpoint(
  a: { kind: string; baseUrl?: string | null },
  b: { kind: string; baseUrl?: string | null },
): boolean {
  const address = (url?: string | null) =>
    trimTrailingSlashes(url?.trim() ?? "");
  return (
    a.kind === b.kind &&
    (!KIND_USES_ADDRESS[a.kind] || address(a.baseUrl) === address(b.baseUrl))
  );
}

/** A loop, not a regex: no backtracking on a long run of slashes. */
export function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end--;
  return s.slice(0, end);
}

/** Whether a kind sends to an address the admin types; the others have a fixed host. */
export const KIND_USES_ADDRESS: Record<string, boolean> = {
  anthropic: false,
  "openai-compatible": true,
};

function originOf(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url.trim()).origin;
  } catch {
    return url; // unparseable: compares by its text, so any edit counts as a change
  }
}
