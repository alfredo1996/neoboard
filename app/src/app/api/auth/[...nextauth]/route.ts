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

/**
 * Why the identity provider refused a sign-in. Auth.js drops its `error` and
 * `error_description` before its logger sees them (#2869). Anyone can send
 * this request, so nothing is looked up for it.
 */
async function logRefusal(req: NextRequest): Promise<void> {
  const url = new URL(req.url);
  const provider = /\/api\/auth\/callback\/([^/]+)/.exec(url.pathname)?.[1];
  if (!provider) return;
  let params = url.searchParams;
  // `response_mode=form_post`: read a clone, Auth.js still needs the body.
  const type = req.headers.get("content-type");
  if (
    req.method === "POST" &&
    type?.includes("application/x-www-form-urlencoded")
  ) {
    const form = new URLSearchParams(await req.clone().text());
    if (form.has("error")) params = form;
  }
  const error = params.get("error");
  if (!error) return;
  const text = (v: unknown) => providerText(v, LOG_ANONYMIZE);
  authLogger.warn(
    {
      event: "sso_provider_refused",
      provider: text(provider),
      providerError: text(error),
      providerErrorDescription: text(params.get("error_description")),
    },
    "sso_provider_refused",
  );
}

export async function GET(req: NextRequest) {
  await logRefusal(req);
  return authGet(prefixed(req));
}

export async function POST(req: NextRequest) {
  await logRefusal(req);
  return authPost(prefixed(req));
}
