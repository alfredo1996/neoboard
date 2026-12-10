/**
 * Effective write permission, shared by the server and the client gates so
 * they cannot drift (#2313). Admins always write; readers never; others follow
 * their flag, defaulting to true for tokens issued before the flag existed.
 * Client-safe: imports nothing.
 */
export function effectiveCanWrite(
  role: string | undefined,
  flag: boolean | null | undefined,
): boolean {
  if (role === "admin") return true;
  if (role === "reader") return false;
  return flag !== false;
}

/**
 * Who may manage MCP tools (#2419): admins always; a reader never; a creator
 * only when an admin allowed it and they can still write. The server's
 * `isToolManager` and the Settings tab call this, so the tab cannot offer what
 * the routes refuse.
 */
export function effectiveCanManageTools(
  role: string | undefined,
  canManageTools: boolean | null | undefined,
  canWrite: boolean | null | undefined,
): boolean {
  if (role === "admin") return true;
  if (role === "reader") return false;
  return canManageTools === true && effectiveCanWrite(role, canWrite);
}

/**
 * Who may manage connections (create, edit, share, delete): creators and
 * admins, never readers (#971, #1995). The server's
 * `assertCanManageConnections` and the Connections page both call this so the
 * page cannot offer what the server refuses (#2328). An unknown role is
 * refused here; callers that hold a session pass `role ?? "creator"`, the
 * server's own default. Role-gated, not
 * `canWrite`-gated: write permission does not cover connections (#2333).
 */
export function canManageConnections(role: string | undefined): boolean {
  return role === "admin" || role === "creator";
}
