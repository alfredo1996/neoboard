import { NextRequest } from "next/server";
import { GET as authGet, POST as authPost } from "@/lib/auth/config";
import { basePath, withBase } from "@/lib/base-path";
import { providerText } from "@/lib/log-redact";
import { authLogger, LOG_ANONYMIZE } from "@/lib/logger";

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

/** A path segment as sent, if it does not decode. */
function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Why the identity provider refused a sign-in. Auth.js drops its `error` and
 * `error_description` before its logger sees them (#2869). Anyone can send
 * this request, so nothing is looked up for it and its body is not read: no
 * provider here answers with `response_mode=form_post`.
 */
function logRefusal(req: NextRequest): void {
  const url = new URL(req.url);
  const provider = /\/api\/auth\/callback\/([^/]+)/.exec(url.pathname)?.[1];
  const error = url.searchParams.get("error");
  if (!provider || !error) return;
  const text = (v: unknown) => providerText(v, LOG_ANONYMIZE);
  authLogger.warn(
    {
      event: "sso_provider_refused",
      provider: text(decoded(provider)),
      providerError: text(error),
      providerErrorDescription: text(url.searchParams.get("error_description")),
    },
    "sso_provider_refused",
  );
}

export function GET(req: NextRequest) {
  logRefusal(req);
  return authGet(prefixed(req));
}

export function POST(req: NextRequest) {
  logRefusal(req);
  return authPost(prefixed(req));
}
