import type { ZodSchema } from "zod";
import { apiError } from "./api-response";
import { EnterpriseRequiredError } from "@/lib/features/require-feature";
import { ForbiddenError, UnauthorizedError } from "@/lib/auth/errors";
import { isQueueRejected, isQueueTimeout } from "@/lib/query/scheduler";
import {
  classificationOf,
  connectorUnavailableReason,
} from "@/lib/connector/connection-error-classifier";
import type { ConnectorErrorClassification } from "@neoboard/connection";
import { apiLogger } from "@/lib/logger";
import { redactString } from "@/lib/log-redact";
import { headers } from "next/headers";

/**
 * Read the per-request correlation id that proxy.ts stamps on every request
 * (`x-request-id`). Returns undefined outside a request context (e.g. unit
 * tests calling handleRouteError directly), so error logging never throws.
 */
async function currentRequestId(): Promise<string | undefined> {
  try {
    return (await headers()).get("x-request-id") ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Shared API route utilities to reduce duplication across route handlers.
 * All error responses use the standardized envelope format.
 */

// ---------------------------------------------------------------------------
// Error response helpers
// ---------------------------------------------------------------------------

export function unauthorized(msg = "Unauthorized") {
  return apiError("UNAUTHORIZED", msg);
}

export function forbidden(msg = "Forbidden") {
  return apiError("FORBIDDEN", msg);
}

export function notFound(msg = "Not found") {
  return apiError("NOT_FOUND", msg);
}

export function badRequest(msg: string) {
  return apiError("BAD_REQUEST", msg);
}

export function serverError(msg = "Internal server error") {
  return apiError("INTERNAL_ERROR", msg);
}

// ---------------------------------------------------------------------------
// Error message sanitization
// ---------------------------------------------------------------------------

/**
 * Strip bundler/runtime internals from user-facing error messages.
 * Turbopack/webpack can produce errors like:
 *   `(0 , __TURBOPACK__imported__module__$5b$project$5d...) is not a function`
 * These are meaningless to users and should be replaced with a clean
 * fallback. Also collapses stack-trace noise.
 *
 * Then strips credentials, using the same patterns as the logger rather than
 * a second copy of them. This path is a response, not a log — but it carries
 * the same raw driver messages, and a reader can trigger a query against a
 * connection whose URI they have no right to see (#1227).
 */
export function sanitizeErrorMessage(
  msg: string,
  fallback = "Internal server error — check server logs",
): string {
  // Detect bundler internal paths or mangled module IDs
  if (
    msg.includes("__TURBOPACK__") ||
    msg.includes("__webpack_require__") ||
    msg.includes("__webpack__") ||
    /\$[0-9a-f]{2}\$/.test(msg) // e.g. $5b$ encoded chars
  ) {
    return fallback;
  }
  return redactString(msg);
}

// ---------------------------------------------------------------------------
// Validation helper
// ---------------------------------------------------------------------------

/**
 * What Next hands a route through the proxy: the first 10 MB of a body, the
 * rest cut with only a console warning (DEFAULT_BODY_CLONE_SIZE_LIMIT in
 * next/dist/server/body-streams.js).
 * ponytail: Next's default, not read from Next; raise it here too if
 * next.config ever raises the proxy's body limit.
 */
export const PROXY_BODY_LIMIT_BYTES = 10 * 1024 * 1024;

/** A request body the route could not use (#1963): the caller's, never a 500. */
export class RequestBodyError extends Error {}

/** A body that is not JSON, empty included: answered 400. */
export class InvalidJsonBodyError extends RequestBodyError {
  constructor() {
    super("Request body is not valid JSON");
  }
}

/** A body the proxy cut short at its limit: answered 413. */
export class RequestBodyTooLargeError extends RequestBodyError {
  constructor() {
    super("Request body is larger than the server accepts (10 MB)");
  }
}

/**
 * A gzip body (#2481), inflated while it streams: the cap is checked per chunk,
 * so a few KB that expand without limit are cut at the cap, never held whole.
 * Only gzip is decoded; any other encoding is not a body we can read.
 */
// ponytail: a draft query is about 30 KB; saved widgets travel by reference
// (#2477), so 1 MiB inflated is generous and bounds the amplification of one
// request. Raise it only if a real draft outgrows it.
export const INFLATED_BODY_LIMIT_BYTES = 1024 * 1024;

async function inflatedBody(
  request: Request,
  encoding: string,
): Promise<string> {
  if (encoding !== "gzip" || !request.body) throw new InvalidJsonBodyError();
  const reader = request.body
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let tooLarge = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > INFLATED_BODY_LIMIT_BYTES) {
        tooLarge = true;
        break;
      }
      chunks.push(value);
    }
  } catch {
    throw new InvalidJsonBodyError(); // corrupt or truncated gzip
  }
  if (tooLarge) {
    // Stop inflating: nothing past the cap is read or held.
    await reader.cancel().catch(() => undefined);
    throw new RequestBodyTooLargeError();
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * The request's JSON body. A bare `request.json()` threw a SyntaxError that
 * answered 500 as a server fault. A body declared larger than the proxy passes
 * on was cut short, so whatever arrived — parsable or not — is not the body
 * that was sent: too large, checked before parsing.
 * A gzip body is read only where the route opts in (`gzip: true`, #2481):
 * everywhere else it answers 400, as before, and a WAF inspecting that route's
 * bodies still sees them.
 */
export async function readJsonBody(
  request: Request,
  options: { gzip?: boolean } = {},
): Promise<unknown> {
  // ponytail: a chunked body declares no length, so one cut at the limit
  // parses as malformed (400, not 413). Next drops the whole chunk that
  // crosses the limit, so the bytes that arrive don't mark the cut either.
  // Browsers and common clients declare a length for an in-memory body.
  const declared = Number(request.headers.get("content-length"));
  if (declared > PROXY_BODY_LIMIT_BYTES) throw new RequestBodyTooLargeError();
  try {
    const encoding = request.headers.get("content-encoding")?.trim();
    if (options.gzip && encoding && encoding !== "identity") {
      return JSON.parse(await inflatedBody(request, encoding));
    }
    return await request.json();
  } catch (error) {
    // Only a parse failure is the caller's; an unusable body is ours.
    if (error instanceof SyntaxError) throw new InvalidJsonBodyError();
    throw error;
  }
}

export function validateBody<T>(
  schema: ZodSchema<T>,
  data: unknown,
):
  | { success: true; data: T }
  | { success: false; response: ReturnType<typeof apiError> } {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    return {
      success: false,
      response: apiError("VALIDATION_ERROR", parsed.error.issues[0].message),
    };
  }
  return { success: true, data: parsed.data };
}

// ---------------------------------------------------------------------------
// Generic catch handler
// ---------------------------------------------------------------------------

interface RouteErrorOptions {
  /**
   * When true, untyped errors (e.g. raw driver/query errors) collapse to
   * `fallbackMsg` instead of being passed through `sanitizeErrorMessage`.
   * Use this on routes where the underlying error message could leak schema
   * details, query structure, or other sensitive shape — most notably the
   * write-query route, where a syntax error echoes the user's statement.
   */
  safeMessage?: boolean;
  /**
   * The route runs the caller's own statement, so one its connector judges
   * at fault is the caller's 422 `QUERY_ERROR` (#2053). Off everywhere else.
   */
  callerStatement?: boolean;
  /**
   * What to say instead for a transient connector failure: a route that writes
   * cannot know whether the database applied it (#2803).
   */
  transientMessage?: string;
}

/**
 * What the client reads: the fallback on a `safeMessage` route, else the
 * driver's message, sanitized.
 */
function clientMessage(
  error: unknown,
  fallbackMsg: string,
  safeMessage: boolean,
): string {
  if (safeMessage || !(error instanceof Error)) return fallbackMsg;
  return sanitizeErrorMessage(error.message, fallbackMsg);
}

/** A write that read-only execution stopped: the preview says so in plain words (#1043). */
function blockedWriteDetails(
  classification: ConnectorErrorClassification | undefined,
): Record<string, unknown> | undefined {
  return classification?.blockedWrite ? { blockedWrite: true } : undefined;
}

function errorCodeOf(error: unknown): string {
  return error instanceof Error
    ? ((error as Error & { code?: string }).code ?? error.name)
    : "UNKNOWN";
}

/** How long the statement ran, when the executor measured it, for the card. */
function timeoutDetails(error: unknown): { afterSeconds: number } | undefined {
  const { elapsedMs } = error as { elapsedMs?: number };
  return elapsedMs === undefined
    ? undefined
    : { afterSeconds: Math.max(1, Math.round(elapsedMs / 1000)) };
}

/**
 * The verdict of the connector that raised the error, as a response (#1903).
 * `undefined` when no category applies, so the caller falls through to its
 * generic handling.
 *
 * Unavailable is decided BEFORE transient, and must stay that way: a connect
 * timeout is, by its wording, also transient, so every widget on a dead
 * connection used to get a retryable status + Retry-After and retry three times, each attempt
 * waiting the full connect timeout, and the dashboard never settled (#1678).
 * 502 carries no Retry-After — the client only auto-retries 503 — so this
 * is one request per widget per refresh cycle, and `reason` lets the UI show
 * the matching hint. A statement fault is decided last: it only ever lowers a
 * 500 to a 422.
 */
async function connectorResponse(
  error: unknown,
  classification: ConnectorErrorClassification | undefined,
  fallbackMsg: string,
  { safeMessage, callerStatement, transientMessage }: RouteErrorOptions,
): Promise<ReturnType<typeof apiError> | undefined> {
  const message = clientMessage(error, fallbackMsg, safeMessage === true);
  // A connector nobody can reach — unroutable host, refused port, bad
  // credentials.
  const unavailable = connectorUnavailableReason(error);
  if (unavailable) {
    return apiError("CONNECTOR_UNAVAILABLE", message, { reason: unavailable });
  }
  // A statement that ran out of time (#2781). Not a 503 and no Retry-After:
  // the browser and the client would each run it again.
  if (classification?.transient && `${classification.type}` === "TIMEOUT") {
    return apiError("QUERY_TIMEOUT", message, timeoutDetails(error));
  }
  // Other transient failures — a dropped connection, a busy pool.
  // These look like 500s but a quick retry usually succeeds, so respond with
  // 503 + Retry-After so the client can transparently retry a read before
  // showing the user an error. Never 408: the browser re-sends one by itself,
  // and a write ran twice (#2803). Which errors those are is the connector's
  // call.
  if (classification?.transient) {
    return apiError(
      "SERVICE_UNAVAILABLE",
      transientMessage ?? message,
      { reason: "transient" },
      { "Retry-After": "3" },
    );
  }
  // The statement's own fault — a typo, a missing column (#2053). The
  // caller's to fix, so a 422 and a warn without the stack: at error level an
  // operator's error rate tracked their users' typos. Only the connector's
  // positive flag counts; its no-match fallback is also QUERY, and an error it
  // does not recognise stays a 500. A blocked write is such a flag too, so it
  // is a 422 whether or not the connector also marks it statementFault. The
  // query's own `query_failed` record, under the same requestId, carries the
  // driver's error. Only on a route that ran the caller's statement: a
  // connector's own (introspection, a test) at fault is the server's, and
  // needs the api_error record's stack.
  if (
    callerStatement &&
    (classification?.statementFault || classification?.blockedWrite)
  ) {
    apiLogger.warn(
      {
        event: "api_query_error",
        requestId: await currentRequestId(),
        errorCode: errorCodeOf(error),
        classification,
      },
      "api_query_error",
    );
    return apiError(
      "QUERY_ERROR",
      message,
      blockedWriteDetails(classification),
    );
  }
  return undefined;
}

export async function handleRouteError(
  error: unknown,
  fallbackMsg = "Internal server error",
  options: RouteErrorOptions = {},
): Promise<ReturnType<typeof apiError>> {
  // Our own auth errors, by type (#1962). They used to be recognised by
  // their words, so a driver error that said "session" answered 401 and told
  // a signed-in user to sign in again.
  if (error instanceof UnauthorizedError) return unauthorized();
  if (error instanceof ForbiddenError) return forbidden();
  if (error instanceof InvalidJsonBodyError) {
    return apiError("VALIDATION_ERROR", error.message);
  }
  if (error instanceof RequestBodyTooLargeError) {
    return apiError("PAYLOAD_TOO_LARGE", error.message);
  }
  if (error instanceof EnterpriseRequiredError) {
    return apiError("ENTERPRISE_REQUIRED", error.message);
  }
  if (isQueueRejected(error)) {
    // 503 with Retry-After so clients can back off without hard-failing
    // the user. The header value (in seconds) is a hint — clients should
    // use this as a minimum, then apply jitter/backoff.
    return apiError(
      "SERVICE_UNAVAILABLE",
      error.message,
      { reason: error.reason },
      { "Retry-After": "2" },
    );
  }
  if (isQueueTimeout(error)) {
    // 503 with Retry-After so auto-refreshers know when to try again. The
    // statement never started, and the words say so.
    return apiError(
      "SERVICE_UNAVAILABLE",
      "The server was busy and the query waited too long in the queue, so it did not run. Try again.",
      { reason: "queue_timeout" },
      { "Retry-After": "5" },
    );
  }
  // What the connector that raised this says it is (#1903). Undefined for an
  // error no connector raised: the app recognises no driver's words itself.
  const classification = classificationOf(error);
  const classified = await connectorResponse(
    error,
    classification,
    fallbackMsg,
    options,
  );
  if (classified) return classified;
  const message = error instanceof Error ? error.message : fallbackMsg;
  apiLogger.error(
    {
      event: "api_error",
      // Correlation id (proxy.ts stamps x-request-id) so an error log can be
      // tied back to the same request's other logs — every route through this
      // handler is now traceable, not just the two using logRoute (#1220).
      requestId: await currentRequestId(),
      // `err` key triggers pino.stdSerializers → message + stack + code
      err: error instanceof Error ? error : String(error),
      errorCode: errorCodeOf(error),
    },
    "api_error",
  );
  // Return a sanitized error message to the client. Raw driver/DB errors
  // can leak query structure and schema details, so sanitizeErrorMessage
  // strips bundler internals while preserving meaningful messages.
  // Routes that opt into `safeMessage` collapse to the fallback unconditionally
  // — used by the write route to keep a driver's syntax errors, which echo the
  // statement, out of responses.
  if (options.safeMessage) {
    return serverError(fallbackMsg);
  }
  return apiError(
    "INTERNAL_ERROR",
    sanitizeErrorMessage(message, fallbackMsg),
    blockedWriteDetails(classification),
  );
}
