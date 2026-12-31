import { NextRequest } from "next/server";
import { GET as authGet, POST as authPost } from "@/lib/auth/config";
import { basePath, withBase } from "@/lib/base-path";

/**
 * Next strips `basePath` before a route handler, and Auth.js matches and builds
 * its URLs with one `basePath`: put the prefix back (#2691).
 */
function prefixed(req: NextRequest): NextRequest {
  if (!basePath()) return req;
  const url = new URL(req.url);
  url.pathname = withBase(url.pathname);
  return new NextRequest(url, req);
}

export const GET = (req: NextRequest) => authGet(prefixed(req));
export const POST = (req: NextRequest) => authPost(prefixed(req));
