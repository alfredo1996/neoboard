import { NextRequest } from "next/server";
import { GET as authGet, POST as authPost } from "@/lib/auth/config";
import { basePath, withBase } from "@/lib/base-path";

/**
 * Next strips `basePath` before a route handler, and Auth.js matches and builds
 * its URLs with one `basePath`: put the prefix back (#2691). A call that names
 * no destination gets the sub-path, where Auth.js would take the host's root
 * without asking the `redirect` callback.
 */
function prefixed(req: NextRequest): NextRequest {
  if (!basePath()) return req;
  const url = new URL(req.url);
  url.pathname = withBase(url.pathname);
  const next = new NextRequest(url, req);
  // Either name: Auth.js reads the one for its protocol and ignores the other.
  for (const name of ["authjs.callback-url", "__Secure-authjs.callback-url"]) {
    if (!next.cookies.has(name)) next.cookies.set(name, basePath());
  }
  return next;
}

export const GET = (req: NextRequest) => authGet(prefixed(req));
export const POST = (req: NextRequest) => authPost(prefixed(req));
