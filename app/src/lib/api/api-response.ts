import { NextResponse } from "next/server";

/**
 * Standardized API response envelope.
 *
 * All management API routes return this shape:
 *   { data, error, meta }
 */

// ---------------------------------------------------------------------------
// Error codes
// ---------------------------------------------------------------------------

export type ApiErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "BAD_REQUEST"
  | "VALIDATION_ERROR"
  | "PAYLOAD_TOO_LARGE"
  | "CONFLICT"
  | "INTERNAL_ERROR"
  | "TENANT_MISMATCH"
  | "ENTERPRISE_REQUIRED"
  | "SERVICE_UNAVAILABLE"
  /**
   * The connector says the statement itself is at fault: a syntax error, a
   * missing column (#2053). The caller's to fix, so not a 500; never retried.
   */
  | "QUERY_ERROR"
  /**
   * The user's connector cannot be reached or refuses the credentials
   * (#1678). Deliberately NOT a 503: that carries Retry-After and the client
   * auto-retries it, which against a dead host is a retry storm.
   */
  | "CONNECTOR_UNAVAILABLE"
  /**
   * The statement ran out of time on the database (#2781). Deliberately NOT a
   * 408: the browser re-sends one by itself, so the statement ran again. No
   * code here answers 408, for that reason (#2803).
   */
  | "QUERY_TIMEOUT"
  /** The model provider did not answer in time (#2803). */
  | "PROVIDER_TIMEOUT";

const ERROR_STATUS: Record<ApiErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  BAD_REQUEST: 400,
  VALIDATION_ERROR: 400,
  PAYLOAD_TOO_LARGE: 413,
  CONFLICT: 409,
  INTERNAL_ERROR: 500,
  TENANT_MISMATCH: 403,
  ENTERPRISE_REQUIRED: 402,
  SERVICE_UNAVAILABLE: 503,
  QUERY_ERROR: 422,
  CONNECTOR_UNAVAILABLE: 502,
  QUERY_TIMEOUT: 504,
  PROVIDER_TIMEOUT: 504,
};

/** Every code apiError can send — the OpenAPI spec documents exactly these (#1961). */
export const API_ERROR_CODES = Object.keys(ERROR_STATUS) as ApiErrorCode[];

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

/** Single-resource success response. */
export function apiSuccess(
  data: unknown,
  status = 200,
  meta: Record<string, unknown> | null = null,
  headers?: Record<string, string>,
) {
  return NextResponse.json({ data, error: null, meta }, { status, headers });
}

/** List response with pagination meta. */
export function apiList(
  data: unknown[],
  meta: { total: number; limit: number; offset: number },
) {
  return NextResponse.json({ data, error: null, meta });
}

/**
 * Error response with machine-readable code.
 *
 * Optional `details` lets the route attach a structured payload to the
 * error object — used e.g. by DELETE /api/connections/{id} to return
 * the connection usage breakdown (widget count + per-dashboard list)
 * alongside a CONFLICT response so the UI can render a warning banner
 * without a second round-trip.
 *
 * Optional `headers` lets callers attach response headers such as
 * `Retry-After` for 503 backpressure responses so clients can
 * schedule retries without hard-failing the user.
 */
export function apiError(
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
  headers?: Record<string, string>,
) {
  return NextResponse.json(
    {
      data: null,
      error: details ? { code, message, details } : { code, message },
      meta: null,
    },
    { status: ERROR_STATUS[code], headers },
  );
}

// ---------------------------------------------------------------------------
// Pagination parser
// ---------------------------------------------------------------------------

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 1000;

/** Extract and validate limit/offset from request URL search params. */
export function parsePagination(request: Request): {
  limit: number;
  offset: number;
} {
  const url = new URL(request.url);
  let limit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
  let offset = Number.parseInt(url.searchParams.get("offset") ?? "", 10);

  if (Number.isNaN(limit) || limit < 1) limit = DEFAULT_LIMIT;
  if (limit > MAX_LIMIT) limit = MAX_LIMIT;
  if (Number.isNaN(offset) || offset < 0) offset = 0;

  return { limit, offset };
}
