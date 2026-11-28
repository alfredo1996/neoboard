/**
 * Whether a blank key may reuse the saved one (#2417): only when the kind and
 * the address origin are both unchanged, so a saved key never goes to a host
 * the admin has just typed in. Pure; the server and the form share it.
 */
export function sameTarget(
  a: { kind: string; baseUrl?: string | null },
  b: { kind: string; baseUrl?: string | null },
): boolean {
  return a.kind === b.kind && originOf(a.baseUrl) === originOf(b.baseUrl);
}

function originOf(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url.trim()).origin;
  } catch {
    return url; // unparseable: compares by its text, so any edit counts as a change
  }
}
