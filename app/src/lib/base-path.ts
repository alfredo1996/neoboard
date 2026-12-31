/**
 * The sub-path the app was built for (`BASE_PATH`, read by next.config.ts), or
 * "" at the root. Fixed at build time, as Next's own `basePath` is (#2691).
 */
export const basePath = () => process.env.NEXT_PUBLIC_BASE_PATH ?? "";

/**
 * For the addresses Next.js does not prefix itself: `<Link>`, the router and
 * `redirect()` do, everything else goes through here. `path` starts with "/".
 */
export function withBase(path: string): string {
  const base = basePath();
  return base && path === "/" ? base : base + path;
}
