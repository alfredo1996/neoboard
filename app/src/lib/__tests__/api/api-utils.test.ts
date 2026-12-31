import { describe, it, expect, vi } from "vitest";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";

vi.mock("next/server", () => nextResponseMockFactory());
// handleRouteError now reads x-request-id via next/headers (async). Default to
// an empty header set; individual tests override to assert correlation.
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Map<string, string>()),
}));

import {
  unauthorized,
  forbidden,
  notFound,
  badRequest,
  serverError,
  handleRouteError,
  validateBody,
  sanitizeErrorMessage,
  readJsonBody,
  InvalidJsonBodyError,
  RequestBodyTooLargeError,
  INFLATED_BODY_LIMIT_BYTES,
} from "@/lib/api/api-utils";
import { gzipSync } from "node:zlib";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { UnauthorizedError, ForbiddenError } from "@/lib/auth/errors";
import {
  ConnectorError,
  ConnectorErrorType,
  type ConnectorErrorClassification,
} from "@neoboard/connection";
import { z } from "zod";

describe("error helpers return envelope format", () => {
  it("unauthorized", async () => {
    const res = unauthorized();
    const body = await res.json();
    expect(body).toEqual({
      data: null,
      error: { code: "UNAUTHORIZED", message: "Unauthorized" },
      meta: null,
    });
    expect(res.status).toBe(401);
  });

  it("unauthorized with custom message", async () => {
    const res = unauthorized("Session expired");
    const body = await res.json();
    expect(body.error.message).toBe("Session expired");
  });

  it("forbidden", async () => {
    const res = forbidden();
    const body = await res.json();
    expect(body).toEqual({
      data: null,
      error: { code: "FORBIDDEN", message: "Forbidden" },
      meta: null,
    });
    expect(res.status).toBe(403);
  });

  it("notFound", async () => {
    const res = notFound("User not found");
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
    expect(res.status).toBe(404);
  });

  it("badRequest", async () => {
    const res = badRequest("Invalid email");
    const body = await res.json();
    expect(body.error.code).toBe("BAD_REQUEST");
    expect(res.status).toBe(400);
  });

  it("serverError", async () => {
    const res = serverError();
    const body = await res.json();
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(res.status).toBe(500);
  });
});

describe("handleRouteError", () => {
  it("returns 401 for UnauthorizedError", async () => {
    const res = await handleRouteError(new UnauthorizedError());
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 403 for ForbiddenError", async () => {
    const res = await handleRouteError(new ForbiddenError());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("returns 500 with sanitized error message for generic errors", async () => {
    const res = await handleRouteError(new Error("DB connection failed"));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.code).toBe("INTERNAL_ERROR");
    // Safe error messages pass through sanitizeErrorMessage
    expect(body.error.message).toBe("DB connection failed");
  });

  it("returns fallback message for bundler-internal errors", async () => {
    const res = await handleRouteError(
      new Error("Cannot find module __TURBOPACK__imported__module__"),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.message).toBe("Internal server error");
  });

  it("uses fallback message for non-Error", async () => {
    const res = await handleRouteError("something", "Oops");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.message).toBe("Oops");
  });

  it("returns 503 for QueueRejectedError with reason in details", async () => {
    const { QueueRejectedError } = await import("@/lib/query/scheduler");
    const res = await handleRouteError(
      new QueueRejectedError("queue_full", "queue full"),
    );
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(body.error.details).toEqual({ reason: "queue_full" });
    expect(res.headers.get("Retry-After")).toBe("2");
  });

  it("returns 503 with reason=shed for shedding rejections", async () => {
    const { QueueRejectedError } = await import("@/lib/query/scheduler");
    const res = await handleRouteError(new QueueRejectedError("shed", "shed"));
    const body = await res.json();
    expect(body.error.details).toEqual({ reason: "shed" });
  });

  it("returns 503 for QueueTimeoutError", async () => {
    const { QueueTimeoutError } = await import("@/lib/query/scheduler");
    const res = await handleRouteError(new QueueTimeoutError());
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
    // What tells a queue wait from a connector's transient 503 (#2781).
    expect(body.error.details).toEqual({ reason: "queue_timeout" });
    // Nothing ran, so this one can say so.
    expect(body.error.message).toBe(
      "The server was busy and the query waited too long in the queue, so it did not run. Try again.",
    );
    expect(res.headers.get("Retry-After")).toBe("5");
  });

  describe("the scheduler's errors from another bundle's copy (#2008)", () => {
    // A production build loads scheduler.ts once per bundle. The scheduler on
    // globalThis throws the instrumentation bundle's classes, so `instanceof`
    // in a route was false and a full queue answered 500. Same name, another
    // constructor: exactly what that copy looks like from here.
    class QueueRejectedError extends Error {
      readonly reason: "queue_full" | "shed";
      constructor(reason: "queue_full" | "shed", message: string) {
        super(message);
        this.name = "QueueRejectedError";
        this.reason = reason;
      }
    }
    class QueueTimeoutError extends Error {
      constructor() {
        super("query scheduler queue timeout");
        this.name = "QueueTimeoutError";
      }
    }

    it("answers a full queue with 503, its reason and Retry-After", async () => {
      const res = await handleRouteError(
        new QueueRejectedError("queue_full", "query scheduler queue full"),
      );
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(body.error.details).toEqual({ reason: "queue_full" });
      expect(res.headers.get("Retry-After")).toBe("2");
    });

    it("answers a queue timeout with 503 and Retry-After", async () => {
      const res = await handleRouteError(new QueueTimeoutError());
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("5");
    });

    it("does not take an unrelated error for one by its message", async () => {
      const res = await handleRouteError(
        new Error("query scheduler queue full"),
      );
      expect(res.status).toBe(500);
    });
  });

  /**
   * What a connector raises (#1903): a ConnectorError carrying the verdict of
   * its own `classifyError` hook. The route reads that verdict and nothing
   * else — the message below is opaque to it, whichever driver wrote it.
   */
  const classified = (
    classification: Partial<ConnectorErrorClassification>,
    message = "the driver's own words",
  ) =>
    new ConnectorError(message, {
      type: ConnectorErrorType.QUERY,
      transient: false,
      ...classification,
    });

  describe("transient connector errors", () => {
    // #2781: the browser re-sends a 408 by itself and the client retried it,
    // so one timed-out statement ran again and again.
    it.each([
      ["with how long it ran", { elapsedMs: 30_041 }, { afterSeconds: 30 }],
      ["never as 0 seconds", { elapsedMs: 200 }, { afterSeconds: 1 }],
      ["with no duration when none was measured", {}, undefined],
    ])(
      "answers a query timeout 504 QUERY_TIMEOUT, %s",
      async (_label, extra, details) => {
        const res = await handleRouteError(
          Object.assign(
            classified({ type: ConnectorErrorType.TIMEOUT, transient: true }),
            extra,
          ),
          "Query execution failed",
        );
        expect(res.status).toBe(504);
        expect(res.headers.get("Retry-After")).toBeNull();
        const body = await res.json();
        expect(body.error.code).toBe("QUERY_TIMEOUT");
        expect(body.error.details).toEqual(details);
      },
    );

    it("returns 503 with Retry-After for an error its connector calls transient", async () => {
      const res = await handleRouteError(
        classified({ type: ConnectorErrorType.CONNECTION, transient: true }),
        "Query execution failed",
      );
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(res.headers.get("Retry-After")).toBe("3");
      // What tells it from a full queue's 503 (#2803).
      expect(body.error.details).toEqual({ reason: "transient" });
    });

    it("preserves the original message on transient 503 so the UI can show it", async () => {
      const res = await handleRouteError(
        classified({ transient: true }, "The backend went away"),
        "Query execution failed",
      );
      const body = await res.json();
      expect(body.error.message).toBe("The backend went away");
    });

    it("redacts a credential the driver put in a transient message", async () => {
      // The 503 path used to return the driver's message raw while the 502 path
      // sanitized it, so a retryable error that quoted the connection URI
      // handed the password to the browser.
      const res = await handleRouteError(
        classified(
          { transient: true },
          "connection to neo4j://neo4j:s3cr3t@db.internal:7687 was reset",
        ),
        "Query execution failed",
      );
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error.message).not.toMatch(/s3cr3t/);
      expect(body.error.message).toContain("db.internal");
    });

    it("does NOT set Retry-After for a permanent failure", async () => {
      const res = await handleRouteError(
        classified({ transient: false }),
        "Query execution failed",
      );
      expect(res.status).toBe(500);
      expect(res.headers.get("Retry-After")).toBeNull();
    });

    it("never retries on the strength of a message: only a connector's verdict counts", async () => {
      // No keyword list is left in the app. An error nobody classified — a bug,
      // NeoBoard's own database — is a 500, whatever it happens to say.
      const res = await handleRouteError(
        new Error("timeout ETIMEDOUT connection reset"),
        "Query execution failed",
      );
      expect(res.status).toBe(500);
      expect(res.headers.get("Retry-After")).toBeNull();
    });

    it("safeMessage still hides the raw message on transient 503", async () => {
      const res = await handleRouteError(
        classified({ transient: true }, "lost db-prod-1.internal"),
        "Write query failed",
        { safeMessage: true },
      );
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("3");
      const body = await res.json();
      expect(body.error.message).toBe("Write query failed");
      expect(body.error.message).not.toMatch(/db-prod-1/);
    });
  });

  /**
   * #1678 — a dead connector used to fall into the transient branch (a
   * connect timeout says "timeout"), so every widget got 503 + Retry-After
   * and retried three times against a host that never answers.
   */
  describe("connector unavailable (#1678)", () => {
    it.each([
      ["a host nobody can reach", { transient: false }],
      // The storm trigger: a connect timeout is BOTH unreachable and, by its
      // wording, transient. Unavailable is decided first.
      ["a connect timeout, which is also transient", { transient: true }],
    ])(
      "returns 502 CONNECTOR_UNAVAILABLE with no Retry-After for %s",
      async (_label, flags) => {
        const res = await handleRouteError(
          classified({ type: ConnectorErrorType.NETWORK, ...flags }),
          "Query execution failed",
        );
        expect(res.status).toBe(502);
        expect(res.headers.get("Retry-After")).toBeNull();
        const body = await res.json();
        expect(body.error.code).toBe("CONNECTOR_UNAVAILABLE");
        expect(body.error.details).toEqual({ reason: "network" });
      },
    );

    it("classifies bad credentials as auth_failed, not as a retryable error", async () => {
      const res = await handleRouteError(
        classified({ type: ConnectorErrorType.AUTHENTICATION }),
        "Query execution failed",
      );
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error.code).toBe("CONNECTOR_UNAVAILABLE");
      expect(body.error.details).toEqual({ reason: "auth_failed" });
    });

    it.each([ConnectorErrorType.CONNECTION, ConnectorErrorType.QUERY])(
      "keeps a transient %s on the 503 retry path: the connector answered",
      async (type) => {
        const res = await handleRouteError(
          classified({ type, transient: true }),
          "Query execution failed",
        );
        expect(res.status).toBe(503);
        expect(res.headers.get("Retry-After")).toBe("3");
      },
    );

    it("only acts on errors the connectors raised — the app's own DB being down is still a 500", async () => {
      // A plain Error: this is NeoBoard's own database talking. Telling the
      // user to check *their* connector's host would be a misdiagnosis.
      const res = await handleRouteError(
        Object.assign(new Error("refused"), {
          classification: { type: "NETWORK", transient: false },
        }),
        "Query execution failed",
      );
      expect(res.status).toBe(500);
    });

    it("does not swallow an app-level Unauthorized into auth_failed", async () => {
      const res = await handleRouteError(new UnauthorizedError());
      expect(res.status).toBe(401);
    });

    // #1962: 401 and 403 are our own typed errors, never words in a message.
    // A driver error that happens to say "session" used to tell a signed-in
    // user to sign in again.
    it("answers a query error that names a session table as the query error it is", async () => {
      const res = await handleRouteError(
        classified({}, 'relation "session" does not exist'),
        "Query execution failed",
      );
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.message).toBe('relation "session" does not exist');
    });

    it.each(["Unauthorized", "Forbidden", "session expired"])(
      "does not read auth into a plain error that says %j",
      async (message) => {
        const res = await handleRouteError(new Error(message));
        expect(res.status).toBe(500);
      },
    );

    it("sanitizes the driver message on the 502", async () => {
      const res = await handleRouteError(
        classified(
          { type: ConnectorErrorType.NETWORK },
          "refused by fixturedb://neo:s3cret@db.internal:5432/x",
        ),
        "Query execution failed",
      );
      const body = await res.json();
      expect(body.error.message).not.toMatch(/s3cret/);
    });

    it("safeMessage collapses the 502 message to the fallback", async () => {
      const res = await handleRouteError(
        classified(
          { type: ConnectorErrorType.NETWORK },
          "refused by db-prod-1.internal:5432",
        ),
        "Write query failed",
        { safeMessage: true },
      );
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error.message).toBe("Write query failed");
    });
  });

  /**
   * #1903 — the preview's "this query writes" used to be a regex over the
   * message, run in the browser. The connector flags it now, and the route
   * passes the flag on beside the (unchanged) message.
   */
  describe("blocked write", () => {
    it("passes the connector's blockedWrite flag as details, off the caller's routes too", async () => {
      const res = await handleRouteError(
        classified({ blockedWrite: true }, "cannot write here"),
        "Query execution failed",
      );
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toEqual({
        code: "INTERNAL_ERROR",
        message: "cannot write here",
        details: { blockedWrite: true },
      });
    });

    it("sends no details for any other error", async () => {
      const res = await handleRouteError(classified({}), "Query failed");
      const body = await res.json();
      expect(body.error.details).toBeUndefined();
    });

    it("sends nothing but the fallback on a safeMessage route", async () => {
      const res = await handleRouteError(
        classified({ blockedWrite: true }, "cannot write here"),
        "Write query failed",
        { safeMessage: true },
      );
      const body = await res.json();
      expect(body.error).toEqual({
        code: "INTERNAL_ERROR",
        message: "Write query failed",
      });
    });
  });

  /**
   * #2053 — a user's typo answered 500 and logged at error with a stack, so
   * an operator's error rate tracked how many typos their users made. Only a
   * connector's positive statement-fault flag is the caller's fault: its
   * no-match QUERY fallback is a guess and stays a server fault.
   */
  describe("statement fault (#2053)", () => {
    /** The read and write routes: they run the caller's own statement. */
    const CALLER = { callerStatement: true } as const;
    const spyLogs = async () => {
      const { apiLogger } = await import("@/lib/logger");
      return {
        warn: vi.spyOn(apiLogger, "warn").mockReturnValue(undefined as never),
        error: vi.spyOn(apiLogger, "error").mockReturnValue(undefined as never),
      };
    };

    it("answers 422 QUERY_ERROR with the sanitized driver message", async () => {
      const res = await handleRouteError(
        classified(
          { statementFault: true },
          'column "category" does not exist at fixturedb://u:s3cret@db:1',
        ),
        "Query execution failed",
        CALLER,
      );
      expect(res.status).toBe(422);
      expect(res.headers.get("Retry-After")).toBeNull();
      const body = await res.json();
      expect(body.error.code).toBe("QUERY_ERROR");
      expect(body.error.message).toContain('column "category" does not exist');
      expect(body.error.message).not.toMatch(/s3cret/);
      expect(body.error.details).toBeUndefined();
    });

    it("logs at warn with the request id and no stack, never at error", async () => {
      const { headers } = await import("next/headers");
      vi.mocked(headers).mockResolvedValueOnce(
        new Map([["x-request-id", "req-2053"]]) as unknown as Awaited<
          ReturnType<typeof headers>
        >,
      );
      const logs = await spyLogs();

      await handleRouteError(
        classified({ statementFault: true }, "syntax error"),
        "Query execution failed",
        CALLER,
      );

      expect(logs.error).not.toHaveBeenCalled();
      expect(logs.warn).toHaveBeenCalledTimes(1);
      const [record, msg] = logs.warn.mock.calls[0] as unknown as [
        Record<string, unknown>,
        string,
      ];
      expect(msg).toBe("api_query_error");
      expect(record).toEqual({
        event: "api_query_error",
        requestId: "req-2053",
        errorCode: "ConnectorError",
        // Categories only: never the message, the statement or a value.
        classification: {
          type: ConnectorErrorType.QUERY,
          transient: false,
          statementFault: true,
        },
      });
      expect(JSON.stringify(record)).not.toMatch(/\bat\s.+:\d+:\d+/);
      expect(record).not.toHaveProperty("err");
      logs.warn.mockRestore();
      logs.error.mockRestore();
    });

    it("keeps the blockedWrite detail", async () => {
      const res = await handleRouteError(
        classified({ statementFault: true, blockedWrite: true }, "no writes"),
        "Query execution failed",
        CALLER,
      );
      expect(res.status).toBe(422);
      expect((await res.json()).error).toEqual({
        code: "QUERY_ERROR",
        message: "no writes",
        details: { blockedWrite: true },
      });
    });

    it("answers a blocked write 422 on its own, whatever else the connector marks", async () => {
      // A connector that flags only blockedWrite, as the plugin guide lets
      // it, is still the caller's 422: the contract promises it on every
      // connector, not only on those that also mark statementFault.
      const logs = await spyLogs();
      const res = await handleRouteError(
        classified({ blockedWrite: true }, "cannot write here"),
        "Query execution failed",
        CALLER,
      );
      expect(res.status).toBe(422);
      expect((await res.json()).error).toEqual({
        code: "QUERY_ERROR",
        message: "cannot write here",
        details: { blockedWrite: true },
      });
      expect(logs.warn).toHaveBeenCalledTimes(1);
      expect(logs.error).not.toHaveBeenCalled();
      logs.warn.mockRestore();
      logs.error.mockRestore();
    });

    it("answers only the fallback on a safeMessage route: a statement echoes values", async () => {
      const res = await handleRouteError(
        classified(
          { statementFault: true },
          'syntax error at or near "hunter2"',
        ),
        "Write query execution failed",
        { ...CALLER, safeMessage: true },
      );
      expect(res.status).toBe(422);
      expect((await res.json()).error).toEqual({
        code: "QUERY_ERROR",
        message: "Write query execution failed",
      });
    });

    it("leaves the no-match QUERY fallback a 500, logged at error", async () => {
      const logs = await spyLogs();
      const res = await handleRouteError(
        classified({}, "something nobody recognised"),
        "Query execution failed",
        CALLER,
      );
      expect(res.status).toBe(500);
      expect((await res.json()).error.code).toBe("INTERNAL_ERROR");
      expect(logs.error).toHaveBeenCalledTimes(1);
      expect(logs.warn).not.toHaveBeenCalled();
      logs.warn.mockRestore();
      logs.error.mockRestore();
    });

    it("never reads the flag off an error no connector raised", async () => {
      const res = await handleRouteError(
        Object.assign(new Error("typo"), {
          classification: {
            type: "QUERY",
            transient: false,
            statementFault: true,
          },
        }),
        "Query execution failed",
        CALLER,
      );
      expect(res.status).toBe(500);
    });

    it.each([
      [
        "an unavailable connector stays 502",
        ConnectorErrorType.NETWORK,
        false,
        502,
      ],
      ["a transient one stays 503", ConnectorErrorType.QUERY, true, 503],
    ])("decides it last: %s", async (_label, type, transient, status) => {
      const res = await handleRouteError(
        classified({ type, transient, statementFault: true }),
        "Query execution failed",
        CALLER,
      );
      expect(res.status).toBe(status);
    });

    it("keeps a route's own statement at fault a 500, logged at error with the driver's error", async () => {
      // The schema route runs the connector's introspection, never the
      // caller's statement: the caller cannot fix it, and the operator needs
      // the message and the stack, which that route logs nowhere else.
      const logs = await spyLogs();
      const fault = classified({ statementFault: true }, "unknown procedure");
      const res = await handleRouteError(fault, "Failed to fetch schema");
      expect(res.status).toBe(500);
      expect((await res.json()).error.code).toBe("INTERNAL_ERROR");
      expect(logs.warn).not.toHaveBeenCalled();
      expect(logs.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: "api_error", err: fault }),
        "api_error",
      );
      logs.warn.mockRestore();
      logs.error.mockRestore();
    });
  });

  describe("safeMessage option", () => {
    it("collapses raw driver errors to fallback when safeMessage=true", async () => {
      const res = await handleRouteError(
        new Error('syntax error at or near "THIS"'),
        "Write query execution failed",
        { safeMessage: true },
      );
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.message).toBe("Write query execution failed");
      expect(body.error.message).not.toMatch(/syntax error/i);
    });

    it("still returns raw driver errors when safeMessage is omitted", async () => {
      const res = await handleRouteError(
        new Error('syntax error at or near "THIS"'),
        "Write query execution failed",
      );
      const body = await res.json();
      expect(body.error.message).toBe('syntax error at or near "THIS"');
    });

    it("safeMessage does not bypass typed app errors (Queue/Auth/etc.)", async () => {
      const { QueueTimeoutError } = await import("@/lib/query/scheduler");
      const res = await handleRouteError(
        new QueueTimeoutError(),
        "Write failed",
        {
          safeMessage: true,
        },
      );
      // QueueTimeoutError still gets its specific 503 + Retry-After handling.
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("5");
    });
  });

  it("logs the x-request-id correlation id with api_error (#1220)", async () => {
    const { headers } = await import("next/headers");
    vi.mocked(headers).mockResolvedValueOnce(
      new Map([["x-request-id", "req-abc-123"]]) as unknown as Awaited<
        ReturnType<typeof headers>
      >,
    );
    const { apiLogger } = await import("@/lib/logger");
    const errSpy = vi
      .spyOn(apiLogger, "error")
      .mockReturnValue(undefined as never);

    await handleRouteError(new Error("kaboom"));

    expect(errSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: "api_error", requestId: "req-abc-123" }),
      "api_error",
    );
    errSpy.mockRestore();
  });
});

describe("handleRouteError — a failed statement (#2862)", () => {
  it.each([{}, { safeMessage: true }])(
    "answers the fallback, never the statement or its values (%o)",
    async (options) => {
      const err = new DrizzleQueryError(
        "select $1",
        ["planted.zq9@example.test"],
        new Error("zq cause"),
      );
      for (const thrown of [err, new Error(err.message, { cause: err })]) {
        const res = await handleRouteError(thrown, "Failed to save", options);
        expect(res.status).toBe(500);
        expect((await res.json()).error.message).toBe("Failed to save");
      }
    },
  );
});

describe("validateBody", () => {
  const schema = z.object({ name: z.string().min(1) });

  it("returns success with parsed data", () => {
    const result = validateBody(schema, { name: "Test" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.name).toBe("Test");
  });

  it("returns envelope error on validation failure", async () => {
    const result = validateBody(schema, { name: "" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.response.status).toBe(400);
      const body = await result.response.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    }
  });
});

describe("sanitizeErrorMessage", () => {
  it("returns user-readable message as-is", () => {
    expect(sanitizeErrorMessage("Connection refused")).toBe(
      "Connection refused",
    );
  });

  it("strips Turbopack internal paths", () => {
    const raw =
      "(0 , __TURBOPACK__imported__module__$5b$project$5d2f$app$2f$src$2f$lib.ts__$5b$app$2d$route$5d$.createConnectionModule) is not a function";
    expect(sanitizeErrorMessage(raw)).toBe(
      "Internal server error — check server logs",
    );
  });

  it("strips webpack internal paths", () => {
    const raw = "__webpack_require__ is not defined";
    expect(sanitizeErrorMessage(raw)).toBe(
      "Internal server error — check server logs",
    );
  });

  it("strips encoded module paths with $XX$ pattern", () => {
    const raw = "Error at $5b$module$5d$ resolution";
    expect(sanitizeErrorMessage(raw)).toBe(
      "Internal server error — check server logs",
    );
  });

  it("uses custom fallback", () => {
    expect(sanitizeErrorMessage("__TURBOPACK__foo", "Connection failed")).toBe(
      "Connection failed",
    );
  });

  it("preserves short error messages", () => {
    expect(sanitizeErrorMessage("ECONNREFUSED")).toBe("ECONNREFUSED");
  });

  // Driver messages become API responses. A reader can trigger a query
  // against a connection whose URI they are not allowed to see, so a driver
  // that echoes the connection string must not hand them the password (#1227).
  it("strips a connection URI password out of a driver message", () => {
    const out = sanitizeErrorMessage(
      "connect ECONNREFUSED postgresql://neoboard:Tr0ub4dor-hunter2@db.internal:5432/analytics",
    );
    expect(out).not.toContain("Tr0ub4dor-hunter2");
    expect(out).toContain("ECONNREFUSED");
    expect(out).toContain("db.internal");
  });

  it("strips an inline password literal out of an echoed statement", () => {
    const out = sanitizeErrorMessage(
      "syntax error at or near \"WITH\": ALTER USER bob WITH PASSWORD 'Tr0ub4dor-hunter2'",
    );
    expect(out).not.toContain("Tr0ub4dor-hunter2");
    expect(out).toContain("syntax error at or near");
  });
});

describe("readJsonBody with a gzip body (#2481)", () => {
  const GZIP = { gzip: true };
  const gz = (body: Buffer | string, encoding = "gzip") =>
    new Request("http://localhost/api/x", {
      method: "POST",
      headers: { "content-encoding": encoding },
      body: body as BodyInit,
    });

  it("inflates the body and parses it", async () => {
    await expect(
      readJsonBody(gz(gzipSync(JSON.stringify({ a: "é".repeat(50) }))), GZIP),
    ).resolves.toEqual({ a: "é".repeat(50) });
  });

  it("answers a malformed gzip body as InvalidJsonBodyError (400), not a 500", async () => {
    await expect(
      readJsonBody(gz("not gzip at all"), GZIP),
    ).rejects.toBeInstanceOf(InvalidJsonBodyError);
  });

  it("refuses a body that inflates past the cap, from a few KB on the wire", async () => {
    const bomb = gzipSync(Buffer.alloc(INFLATED_BODY_LIMIT_BYTES + 1, "a"));
    expect(bomb.length).toBeLessThan(64 * 1024);
    await expect(readJsonBody(gz(bomb), GZIP)).rejects.toBeInstanceOf(
      RequestBodyTooLargeError,
    );
  });

  it("accepts a body that inflates to exactly the cap", async () => {
    const pad = INFLATED_BODY_LIMIT_BYTES - '{"a":""}'.length;
    const body = gzipSync(JSON.stringify({ a: "a".repeat(pad) }));
    await expect(readJsonBody(gz(body), GZIP)).resolves.toMatchObject({});
  });

  it("refuses gzip on a route that did not opt in", async () => {
    await expect(readJsonBody(gz(gzipSync('{"a":1}')))).rejects.toBeInstanceOf(
      InvalidJsonBodyError,
    );
  });

  it("refuses an encoding it does not decode", async () => {
    await expect(readJsonBody(gz("{}", "br"), GZIP)).rejects.toBeInstanceOf(
      InvalidJsonBodyError,
    );
  });
});

describe("readJsonBody (#1963)", () => {
  const post = (body?: string) =>
    new Request("http://localhost/api/x", { method: "POST", body });

  it("returns the parsed body", async () => {
    await expect(readJsonBody(post('{"a":1}'))).resolves.toEqual({ a: 1 });
  });

  it.each([
    ["malformed", "{not json"],
    ["empty", ""],
  ])("throws InvalidJsonBodyError for a %s body", async (_label, body) => {
    await expect(readJsonBody(post(body))).rejects.toBeInstanceOf(
      InvalidJsonBodyError,
    );
  });

  it("is answered 400 VALIDATION_ERROR, with no text from the body", async () => {
    const res = await handleRouteError(new InvalidJsonBodyError());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Request body is not valid JSON",
    });
  });

  it("leaves any other SyntaxError a 500 — a server-side parse is not the caller's fault", async () => {
    const res = await handleRouteError(new SyntaxError("Unexpected token"));
    expect(res.status).toBe(500);
  });

  // Through the proxy, Next hands a route only the first 10 MB of a body and
  // cuts the rest silently, so a valid import over that fails to parse. That
  // is too large, not malformed.
  const unparsable = (contentLength?: string) =>
    ({
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
      headers: new Headers(
        contentLength ? { "content-length": contentLength } : {},
      ),
    }) as unknown as Request;

  it("leaves a body the server could not read at all a server error", async () => {
    // An unusable body (already read, locked) is a TypeError, not bad JSON:
    // it must reach handleRouteError as itself (CodeRabbit on #1977).
    const unusable = {
      json: async () => {
        throw new TypeError("Body is unusable");
      },
      headers: new Headers(),
    } as unknown as Request;
    const err = await readJsonBody(unusable).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect((await handleRouteError(err)).status).toBe(500);
  });

  it("calls a body declared over 10 MB too large even when what arrived parses", async () => {
    // Cut at 10 MB inside trailing whitespace, the rest still parses; it is
    // still not the body that was sent (CodeRabbit on #1977).
    const parses = {
      json: async () => ({ a: 1 }),
      headers: new Headers({ "content-length": String(11 * 1024 * 1024) }),
    } as unknown as Request;
    await expect(readJsonBody(parses)).rejects.toBeInstanceOf(
      RequestBodyTooLargeError,
    );
  });

  it("calls a body cut short at the proxy's 10 MB too large, answered 413", async () => {
    const err = await readJsonBody(unparsable(String(11 * 1024 * 1024))).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RequestBodyTooLargeError);
    const res = await handleRouteError(err);
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it.each([
    ["under the limit", "2048"],
    ["with no length", undefined],
  ])(
    "still calls an unparsable body %s malformed",
    async (_label, contentLength) => {
      await expect(
        readJsonBody(unparsable(contentLength)),
      ).rejects.toBeInstanceOf(InvalidJsonBodyError);
    },
  );
});
