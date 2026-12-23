import { createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  toConnectorError,
  ConnectorError,
  ConnectorErrorType,
} from "@neoboard/connection";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import {
  makeSelectChain,
  sqlColumns,
  sqlValues,
} from "@/__tests__/helpers/drizzle-mocks";
import { getTableName, type Table } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Mocks — must be declared before importing the route so Vitest hoists them.
// ---------------------------------------------------------------------------

const mockRequireSession = vi.fn<
  () => Promise<{
    userId: string;
    tenantId: string;
    role: string;
    canWrite: boolean;
  }>
>();
const mockDb = {
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
};
const mockDecryptJson = vi.fn();
const mockExecuteQuery = vi.fn();

class UnauthorizedError extends Error {
  constructor() {
    super("Unauthorized");
  }
}
class ForbiddenError extends Error {
  constructor() {
    super("Forbidden");
  }
}

/** Records each dashboard access check; the real helper still decides. */
const accessChecks = vi.fn();
/** Records each query context the route runs; the real pipeline still runs it. */
const pipelineRuns = vi.fn();

vi.mock("@/lib/auth/session", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/dashboard/access", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/dashboard/access")>();
  return {
    ...real,
    resolveDashboardAccess: (
      opts: Parameters<typeof real.resolveDashboardAccess>[0],
    ) => {
      accessChecks(opts);
      return real.resolveDashboardAccess(opts);
    },
  };
});
vi.mock("@/lib/query/pipeline", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/query/pipeline")>();
  return {
    ...real,
    runPipeline: (...args: Parameters<typeof real.runPipeline>) => {
      pipelineRuns(args[0]);
      return real.runPipeline(...args);
    },
  };
});
vi.mock("@/lib/db", () => ({ db: mockDb }));
vi.mock("@/lib/crypto/crypto", () => ({
  decryptJson: mockDecryptJson,
  encryptJson: vi.fn(),
}));
vi.mock("@/lib/query/query-executor", () => ({
  executeQuery: mockExecuteQuery,
  toConnectorAccessMode: (m: "read" | "write") =>
    m === "write" ? "WRITE" : "READ",
}));

// Minimal Next.js server shim
const mockGetConnector = vi.fn((_type: string) => ({
  type: "fixturedb",
  supportsWrite: true,
}));
vi.mock("@neoboard/connection", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConnector: (t: string) => mockGetConnector(t),
}));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/auth/errors", () => ({ UnauthorizedError, ForbiddenError }));

const writerSession = {
  userId: "user-1",
  tenantId: "tenant-a",
  role: "creator",
  canWrite: true,
};
const readerSession = {
  userId: "user-2",
  tenantId: "tenant-a",
  role: "reader",
  canWrite: false,
};

const fakeConnection = {
  id: "c1",
  type: "neo4j",
  configEncrypted: "enc",
  userId: "user-1",
};

const fakeDashboard = {
  id: "d1",
  tenantId: "tenant-a",
  userId: "user-1",
  layoutJson: {
    version: 2,
    pages: [
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "table",
            connectionId: "c1",
            query: "CREATE (n:Test)",
            allowWrites: true,
          },
        ],
        gridLayout: [],
      },
    ],
  },
};

/**
 * Sets up the dashboard lookup, then the connection lookup: the route reads the
 * dashboard first, to learn whether the write is a saved form's (#1831).
 */
function mockDashboardAndConnection() {
  mockDb.select
    .mockReturnValueOnce(makeSelectChain([fakeDashboard]))
    .mockReturnValueOnce(makeSelectChain([fakeConnection]));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("POST /api/query/write", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let POST: (req: Request) => Promise<any>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    // clearAllMocks keeps queued return values; no test inherits another's.
    mockDb.select.mockReset();

    // Shuffle is on: every test starts from a connector that CAN write, so a
    // test that makes one refuse cannot leak that into another (#1902).
    mockGetConnector.mockReturnValue({
      type: "fixturedb",
      supportsWrite: true,
    });

    const mod = await import("../route");
    POST = mod.POST;
  });

  it("returns 403 when canWrite is false (reader role)", async () => {
    mockRequireSession.mockResolvedValue(readerSession);
    const res = await POST(
      makeRequest({ connectionId: "c1", query: "CREATE (n:Test)" }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.message).toMatch(/write permission/i);
  });

  it("returns 401 when session retrieval fails with UnauthorizedError", async () => {
    mockRequireSession.mockRejectedValue(new UnauthorizedError());
    const res = await POST(
      makeRequest({ connectionId: "c1", query: "CREATE (n:Test)" }),
    );
    // handleRouteError maps UnauthorizedError → 401
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 400 for missing connectionId", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    const res = await POST(makeRequest({ query: "CREATE (n:Test)" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 for missing query", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    const res = await POST(makeRequest({ connectionId: "c1" }));
    expect(res.status).toBe(400);
  });

  it("returns 404 when connection not found", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDb.select.mockReturnValue(makeSelectChain([]));
    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
      }),
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.message).toMatch(/not found/i);
  });

  it("returns 200 on success and calls executeQuery with accessMode WRITE", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDashboardAndConnection();
    mockDecryptJson.mockReturnValue({
      uri: "bolt://localhost",
      username: "neo4j",
      password: "pass",
    });
    mockExecuteQuery.mockResolvedValue({ data: { nodesCreated: 1 } });

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toEqual({ nodesCreated: 1 });
    expect(typeof body.meta.serverDurationMs).toBe("number");

    // Verify executeQuery was called with WRITE access mode.
    // The route wraps executeQuery in the query middleware pipeline,
    // which normalizes missing params to {} so middleware sees a
    // consistent shape.
    expect(mockExecuteQuery).toHaveBeenCalledWith(
      "neo4j",
      { uri: "bolt://localhost", username: "neo4j", password: "pass" },
      { query: "CREATE (n:Test)", params: {} },
      { accessMode: "WRITE" },
    );
  });

  it("runs to the end when the browser aborts: no signal reaches the connector (#2444)", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDashboardAndConnection();
    mockDecryptJson.mockReturnValue({ uri: "bolt://localhost" });
    mockExecuteQuery.mockResolvedValue({ data: { nodesCreated: 1 } });

    const res = await POST({
      ...makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
      signal: AbortSignal.abort(),
    } as Request);

    expect(res.status).toBe(200);
    expect(mockExecuteQuery.mock.calls[0][3]).toEqual({ accessMode: "WRITE" });
  });

  it("passes params correctly to executeQuery", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDashboardAndConnection();
    mockDecryptJson.mockReturnValue({
      uri: "bolt://localhost",
      username: "neo4j",
      password: "pass",
    });
    mockExecuteQuery.mockResolvedValue({ data: { nodesCreated: 1 } });

    const params = { param_name: "Alice", param_age: 30 };
    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Person {name: $param_name, age: $param_age})",
        params,
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockExecuteQuery).toHaveBeenCalledWith(
      "neo4j",
      expect.any(Object),
      {
        query: "CREATE (n:Person {name: $param_name, age: $param_age})",
        params,
      },
      { accessMode: "WRITE" },
    );
  });

  it("returns 500 with sanitized message when executeQuery throws (no driver leak)", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDashboardAndConnection();
    mockDecryptJson.mockReturnValue({
      uri: "bolt://localhost",
      username: "neo4j",
      password: "pass",
    });
    // Driver errors echo user-supplied SQL — must never bleed into the
    // response body (security/PII consideration).
    mockExecuteQuery.mockRejectedValue(
      new Error('syntax error at or near "THIS"'),
    );

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "THIS IS NOT VALID SQL",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.message).toBe("Write query execution failed");
    expect(body.error.message).not.toMatch(/syntax error/i);
  });

  // #2803: a write can be applied and still fail, so every failure that does
  // not say "nothing ran" warns before a second submit.
  describe("what a failed write says about whether it was saved (#2803)", () => {
    const MAYBE =
      "The write did not complete, and it may or may not have been saved. Check the data before submitting it again.";
    const FAILED = "Write query execution failed";
    const from = (type: string, message: string, code?: string) =>
      toConnectorError(
        type,
        Object.assign(new Error(message), code ? { code } : {}),
      );
    const queueError = (name: string, reason?: string) =>
      Object.assign(new Error("queue is full"), { name, reason });

    async function answer(error: unknown) {
      mockRequireSession.mockResolvedValue(writerSession);
      mockDashboardAndConnection();
      mockDecryptJson.mockReturnValue({ uri: "fixturedb://localhost" });
      mockExecuteQuery.mockRejectedValue(error);
      const res = await POST(
        makeRequest({
          connectionId: "c1",
          query: "CREATE (n)",
          widgetId: "w1",
          dashboardId: "d1",
        }),
      );
      return { status: res.status, message: (await res.json()).error.message };
    }

    it.each([
      [
        "neo4j, a connection closed mid-write",
        () =>
          from(
            "neo4j",
            "Connection was closed by server",
            "ServiceUnavailable",
          ),
        500,
      ],
      [
        "neo4j, an expired session",
        () =>
          from(
            "neo4j",
            "Server at db:7687 no longer accepts writes",
            "SessionExpired",
          ),
        500,
      ],
      [
        "neo4j, a socket that timed out",
        () => from("neo4j", "read ETIMEDOUT", "ServiceUnavailable"),
        502,
      ],
      [
        "neo4j, a statement timeout",
        () =>
          from(
            "neo4j",
            "The transaction has been terminated due to a timeout",
            "Neo.ClientError.Transaction.TransactionTimedOut",
          ),
        504,
      ],
      [
        "postgresql, a connection closed mid-write",
        () => from("postgresql", "Connection terminated unexpectedly"),
        503,
      ],
      [
        "postgresql, a socket that timed out",
        () => from("postgresql", "read ETIMEDOUT", "ETIMEDOUT"),
        502,
      ],
      [
        "postgresql, an admin shutdown",
        () =>
          from(
            "postgresql",
            "terminating connection due to administrator command",
            "57P01",
          ),
        500,
      ],
      [
        "postgresql, a crash shutdown",
        () =>
          from(
            "postgresql",
            "terminating connection because of crash of another server process",
            "57P02",
          ),
        500,
      ],
      [
        "postgresql, a statement timeout",
        () =>
          from(
            "postgresql",
            "canceling statement due to statement timeout",
            "57014",
          ),
        504,
      ],
      [
        "the server's own deadline",
        () =>
          new ConnectorError("The connector did not answer within 40000 ms", {
            type: ConnectorErrorType.TIMEOUT,
            transient: false,
          }),
        500,
      ],
    ])("%s: may have been saved", async (_case, error, status) => {
      expect(await answer(error())).toEqual({ status, message: MAYBE });
    });

    it.each([
      [
        "neo4j, a refused host",
        () =>
          from(
            "neo4j",
            "Failed to connect to server. Caused by: connect ECONNREFUSED",
            "ServiceUnavailable",
          ),
        502,
        FAILED,
      ],
      [
        "postgresql, a refused host",
        () => from("postgresql", "connect ECONNREFUSED", "ECONNREFUSED"),
        502,
        FAILED,
      ],
      [
        "neo4j, wrong credentials",
        () =>
          from(
            "neo4j",
            "The client is unauthorized",
            "Neo.ClientError.Security.Unauthorized",
          ),
        502,
        FAILED,
      ],
      [
        "postgresql, wrong credentials",
        () => from("postgresql", "password authentication failed", "28P01"),
        502,
        FAILED,
      ],
      [
        "a malformed URI",
        () => from("neo4j", "Unknown scheme: nope"),
        500,
        FAILED,
      ],
      [
        "neo4j, a rejected statement",
        () =>
          from(
            "neo4j",
            "Invalid input",
            "Neo.ClientError.Statement.SyntaxError",
          ),
        422,
        FAILED,
      ],
      [
        "neo4j, a write the role may not run",
        () =>
          from(
            "neo4j",
            "Create node is not allowed for user 'reader'",
            "Neo.ClientError.Security.Forbidden",
          ),
        422,
        FAILED,
      ],
      [
        "postgresql, a rejected statement",
        () => from("postgresql", "syntax error", "42601"),
        422,
        FAILED,
      ],
      [
        "a full queue",
        () => queueError("QueueRejectedError", "queue_full"),
        503,
        "queue is full",
      ],
      [
        "a queue timeout",
        () => queueError("QueueTimeoutError"),
        503,
        "The server was busy and the query waited too long in the queue, so it did not run. Try again.",
      ],
      ["an error no connector raised", () => new Error("boom"), 500, FAILED],
    ])(
      "%s: says nothing of the kind",
      async (_case, error, status, message) => {
        expect(await answer(error())).toEqual({ status, message });
      },
    );
  });

  it("answers a statement fault 422 QUERY_ERROR, still with only the fallback message (#2053)", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDashboardAndConnection();
    mockDecryptJson.mockReturnValue({
      uri: "postgresql://localhost",
      username: "neoboard",
      password: "pass",
    });
    mockExecuteQuery.mockRejectedValue(
      toConnectorError(
        "postgresql",
        Object.assign(new Error('syntax error at or near "hunter2"'), {
          code: "42601",
        }),
      ),
    );

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "THIS IS NOT VALID SQL",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toEqual({
      code: "QUERY_ERROR",
      message: "Write query execution failed",
    });
  });

  // #2053: the route's own record follows its response. A 4xx is the
  // caller's to fix: a warn with no stack and no message, which the query's
  // own query_failed record carries under the same requestId.
  describe("logs write_query_failed at the level of its response (#2053)", () => {
    async function failWith(error: unknown) {
      mockRequireSession.mockResolvedValue(writerSession);
      mockDashboardAndConnection();
      mockDecryptJson.mockReturnValue({ uri: "fixturedb://localhost" });
      mockExecuteQuery.mockRejectedValue(error);
      // The route's own logger, from the module graph beforeEach imported.
      const { apiLogger } = await import("@/lib/logger");
      const warn = vi
        .spyOn(apiLogger, "warn")
        .mockReturnValue(undefined as never);
      const logError = vi
        .spyOn(apiLogger, "error")
        .mockReturnValue(undefined as never);
      const res = await POST(
        makeRequest(
          {
            connectionId: "c1",
            query: "INSERT INTO t (a) VALUES ($param_a)",
            widgetId: "w1",
            dashboardId: "d1",
          },
          { headers: { "x-request-id": "req-2053" } },
        ),
      );
      const records = (spy: typeof warn) =>
        spy.mock.calls.filter(([, msg]) => msg === "write_query_failed");
      return { res, warned: records(warn), errored: records(logError) };
    }

    it.each([
      ["a statement fault", "42601", 422],
      ["a NOT NULL violation (#1409)", "23502", 400],
      ["a unique violation (#1409)", "23505", 409],
      ["a blocked write", "25006", 403],
    ])("%s (%s) is a warn with no stack", async (_label, code, status) => {
      const fault = toConnectorError(
        "postgresql",
        Object.assign(new Error('value "hunter2" failed'), { code }),
      );
      const { res, warned, errored } = await failWith(fault);

      expect(res.status).toBe(status);
      // A form's typo is the caller's: it must not page an operator.
      expect(errored).toHaveLength(0);
      expect(warned).toEqual([
        [
          {
            event: "write_query_failed",
            requestId: "req-2053",
            status,
            classification: (fault as ConnectorError).classification,
          },
          "write_query_failed",
        ],
      ]);
    });

    it("a 5xx is still an error, with the Error for its stack", async () => {
      const fault = new Error("the metadata database went away");
      const { res, warned, errored } = await failWith(fault);

      expect(res.status).toBe(500);
      expect(warned).toHaveLength(0);
      expect(errored).toEqual([
        [
          { event: "write_query_failed", requestId: "req-2053", err: fault },
          "write_query_failed",
        ],
      ]);
    });
  });

  it("surfaces a specific reason for a NOT NULL violation without leaking row data (#1162)", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDashboardAndConnection();
    mockDecryptJson.mockReturnValue({
      uri: "postgresql://localhost",
      username: "neoboard",
      password: "pass",
    });
    const pgError = Object.assign(
      new Error('null value in column "rating" of relation "feedback" ...'),
      {
        code: "23502",
        column: "rating",
        table: "feedback",
        detail: "Failing row contains (12, null, test, jpijpjp, ...).",
      },
    );
    // Opaque to the app: the connector that owns the error says what it is.
    mockExecuteQuery.mockRejectedValue(toConnectorError("postgresql", pgError));

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query:
          "INSERT INTO feedback (category) VALUES ($param_category) RETURNING id",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    // A blank field is the user's error, not the server's (#1409).
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toBe('The field "rating" is required.');
    // The column lets the form put the error on the field that caused it.
    expect(body.error.details).toEqual({ column: "rating" });
    // No row data, driver message, or SQL leaks through.
    expect(JSON.stringify(body)).not.toMatch(/Failing row|null value|INSERT/i);
  });

  const PG = "postgresql";
  it.each([
    [PG, "23505", 409, "A record with these values already exists."],
    [PG, "23514", 400, "A value failed a validation constraint."],
    [
      PG,
      "25006",
      403,
      "This connection is read-only; writes are not permitted.",
    ],
    [PG, "22001", 400, "A value is too long."],
    [PG, "22007", 400, "A date or time value is invalid."],
    [PG, "23P01", 400, "A record conflicts with an existing one."],
    [
      "neo4j",
      "Neo.ClientError.Schema.ConstraintValidationFailed",
      400,
      "A value violates a database constraint.",
    ],
  ])(
    "responds to a %s driver error %s its connector recognises with %i, not 500 (#1409)",
    async (connector, code, status, message) => {
      mockRequireSession.mockResolvedValue(writerSession);
      mockDashboardAndConnection();
      mockDecryptJson.mockReturnValue({ uri: "postgresql://localhost" });
      const driverError = Object.assign(new Error("INSERT INTO t ... secret"), {
        code,
      });
      mockExecuteQuery.mockRejectedValue(
        toConnectorError(connector, driverError),
      );

      const res = await POST(
        makeRequest({
          connectionId: "c1",
          query: "INSERT INTO t (a) VALUES ($param_a)",
          widgetId: "w1",
          dashboardId: "d1",
        }),
      );
      expect(res.status).toBe(status);
      const body = await res.json();
      expect(body.error.message).toBe(message);
      expect(body.error.details).toBeUndefined();
      expect(JSON.stringify(body)).not.toMatch(/INSERT|secret/);
    },
  );

  it("returns 404 when connection belongs to another user", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDb.select.mockReturnValue(makeSelectChain([]));
    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
      }),
    );
    expect(res.status).toBe(404);
  });

  it("returns 404 when connection belongs to a different tenant", async () => {
    mockRequireSession.mockResolvedValue({
      ...writerSession,
      tenantId: "tenant-other",
    });
    mockDb.select.mockReturnValue(makeSelectChain([]));
    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
      }),
    );
    expect(res.status).toBe(404);
  });

  it("returns 403 when widget allowWrites is false", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    // First select: dashboard found. Second select: connection found.
    mockDb.select
      .mockReturnValueOnce(
        makeSelectChain([
          {
            id: "d1",
            tenantId: "tenant-a",
            userId: "user-1",
            layoutJson: {
              version: 2,
              pages: [
                {
                  id: "p1",
                  title: "Page 1",
                  widgets: [
                    {
                      id: "w1",
                      chartType: "table",
                      connectionId: "c1",
                      query: "CREATE (n:Test)",
                      allowWrites: false,
                    },
                  ],
                  gridLayout: [],
                },
              ],
            },
          },
        ]),
      )
      .mockReturnValueOnce(makeSelectChain([fakeConnection]));

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.message).toMatch(/write mode.*not enabled/i);
  });

  it("succeeds without widgetId (legacy form-widget path)", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDb.select.mockReturnValue(makeSelectChain([fakeConnection]));
    mockDecryptJson.mockReturnValue({
      uri: "bolt://localhost",
      username: "neo4j",
      password: "pass",
    });
    mockExecuteQuery.mockResolvedValue({ data: { ok: 1 } });

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        // No widgetId or dashboardId — form widget legacy path
      }),
    );
    expect(res.status).toBe(200);
  });

  it("returns 200 when widget has allowWrites=true", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDb.select
      .mockReturnValueOnce(
        makeSelectChain([
          {
            id: "d1",
            tenantId: "tenant-a",
            userId: "user-1",
            layoutJson: {
              version: 2,
              pages: [
                {
                  id: "p1",
                  title: "Page 1",
                  widgets: [
                    {
                      id: "w1",
                      chartType: "table",
                      connectionId: "c1",
                      query: "CREATE (n:Test)",
                      allowWrites: true,
                    },
                  ],
                  gridLayout: [],
                },
              ],
            },
          },
        ]),
      )
      .mockReturnValueOnce(makeSelectChain([fakeConnection]));
    mockDecryptJson.mockReturnValue({
      uri: "bolt://localhost",
      username: "neo4j",
      password: "pass",
    });
    mockExecuteQuery.mockResolvedValue({ data: { nodesCreated: 1 } });

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(200);
  });

  it("returns 404 when dashboard not found", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDb.select.mockReturnValueOnce(makeSelectChain([])); // dashboard not found

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(404);
  });

  it("applies per-card database override when connection allows it", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDb.select
      .mockReturnValueOnce(
        makeSelectChain([
          {
            id: "d1",
            tenantId: "tenant-a",
            userId: "user-1",
            layoutJson: {
              version: 2,
              pages: [
                {
                  id: "p1",
                  title: "Page 1",
                  widgets: [
                    {
                      id: "w1",
                      chartType: "table",
                      connectionId: "c1",
                      query: "CREATE (n:Test)",
                      allowWrites: true,
                      database: "analytics",
                    },
                  ],
                  gridLayout: [],
                },
              ],
            },
          },
        ]),
      )
      .mockReturnValueOnce(
        makeSelectChain([{ ...fakeConnection, allowPerCardDb: true }]),
      );
    mockDecryptJson.mockReturnValue({
      uri: "bolt://localhost",
      username: "neo4j",
      password: "pass",
    });
    mockExecuteQuery.mockResolvedValue({ data: { nodesCreated: 1 } });

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockExecuteQuery).toHaveBeenCalledWith(
      "neo4j",
      expect.objectContaining({ database: "analytics" }),
      expect.any(Object),
      { accessMode: "WRITE" },
    );
  });

  it("ignores per-card database override when connection disallows it", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDb.select
      .mockReturnValueOnce(
        makeSelectChain([
          {
            id: "d1",
            tenantId: "tenant-a",
            userId: "user-1",
            layoutJson: {
              version: 2,
              pages: [
                {
                  id: "p1",
                  title: "Page 1",
                  widgets: [
                    {
                      id: "w1",
                      chartType: "table",
                      connectionId: "c1",
                      query: "CREATE (n:Test)",
                      allowWrites: true,
                      database: "analytics",
                    },
                  ],
                  gridLayout: [],
                },
              ],
            },
          },
        ]),
      )
      .mockReturnValueOnce(
        makeSelectChain([{ ...fakeConnection, allowPerCardDb: false }]),
      );
    mockDecryptJson.mockReturnValue({
      uri: "bolt://localhost",
      username: "neo4j",
      password: "pass",
      database: "primary",
    });
    mockExecuteQuery.mockResolvedValue({ data: { nodesCreated: 1 } });

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(200);
    // Should use original credentials with connection-level database preserved
    expect(mockExecuteQuery).toHaveBeenCalledWith(
      "neo4j",
      {
        uri: "bolt://localhost",
        username: "neo4j",
        password: "pass",
        database: "primary",
      },
      expect.any(Object),
      { accessMode: "WRITE" },
    );
  });

  it("returns 403 when widget allowWrites is missing (legacy widget)", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDb.select
      .mockReturnValueOnce(
        makeSelectChain([
          {
            id: "d1",
            tenantId: "tenant-a",
            userId: "user-1",
            layoutJson: {
              version: 2,
              pages: [
                {
                  id: "p1",
                  title: "Page 1",
                  widgets: [
                    {
                      id: "w1",
                      chartType: "table",
                      connectionId: "c1",
                      query: "CREATE (n:Test)",
                      // allowWrites intentionally omitted — legacy widget
                    },
                  ],
                  gridLayout: [],
                },
              ],
            },
          },
        ]),
      )
      .mockReturnValueOnce(makeSelectChain([fakeConnection]));

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(403);
  });

  // A form submit names its stored widget and dashboard (#1824). Everyone who
  // can open that dashboard may submit it, and the route runs only what the
  // form saves: its query, its own fields' parameters, its connection and its
  // database (#1831). Every other write keeps write permission and connection
  // ownership.
  describe("form submits (#1824, #1831)", () => {
    const FORM_QUERY = "CREATE (n:Test {tag: $param_tag})";
    const formSubmit = {
      connectionId: "c1",
      query: FORM_QUERY,
      params: { param_tag: "t" },
      widgetId: "w-form",
      dashboardId: "d1",
    };
    /** A writer who owns neither the connection nor the dashboard. */
    const otherWriter = {
      userId: "user-3",
      tenantId: "tenant-a",
      role: "creator",
      canWrite: true,
    };

    /**
     * The dashboard row holding one form with a text field `tag`, saved on the
     * neoboard database. The connection's owner owns the dashboard unless
     * `dashboard` says otherwise.
     */
    function storedForm(
      widget: Record<string, unknown> = {},
      dashboard: Record<string, unknown> = {},
    ) {
      return makeSelectChain([
        {
          id: "d1",
          tenantId: "tenant-a",
          userId: "user-1",
          ...dashboard,
          layoutJson: {
            version: 2,
            pages: [
              {
                id: "p1",
                title: "Page 1",
                widgets: [
                  {
                    id: "w-form",
                    chartType: "form",
                    connectionId: "c1",
                    query: FORM_QUERY,
                    database: "neoboard",
                    settings: {
                      formFields: [
                        {
                          id: "f-tag",
                          label: "Tag",
                          parameterName: "tag",
                          parameterType: "text",
                          required: true,
                        },
                      ],
                    },
                    ...widget,
                  },
                ],
                gridLayout: [],
              },
            ],
          },
        },
      ]);
    }
    const perCardConnection = () =>
      makeSelectChain([{ ...fakeConnection, allowPerCardDb: true }]);
    /** The caller's shares on a dashboard someone else owns. */
    const shares = (...roles: string[]) =>
      makeSelectChain(roles.map((role) => ({ role })));
    const queueSelects = (...chains: unknown[]) => {
      for (const chain of chains) mockDb.select.mockReturnValueOnce(chain);
    };
    /** Each select the route made: the table it read and the filter it used. */
    const lookups = () =>
      mockDb.select.mock.results.map(({ value }) => {
        const { calls } = value as ReturnType<typeof makeSelectChain>;
        return {
          table: getTableName(calls.from[0][0] as Table),
          filter: calls.where[0]?.[0],
        };
      });
    /** A lookup's filter as [column, value] pairs, sorted by column. */
    const pairs = (filter: unknown) => {
      const values = sqlValues(filter);
      return sqlColumns(filter)
        .map((column, i) => [column, values[i]])
        .sort();
    };
    const connectionFilter = () =>
      lookups().find(({ table }) => table === "connection")?.filter;

    beforeEach(() => {
      mockRequireSession.mockResolvedValue(writerSession);
      mockDecryptJson.mockReturnValue({
        uri: "bolt://localhost",
        username: "neo4j",
        password: "pass",
        database: "movies",
      });
      mockExecuteQuery.mockResolvedValue({ data: [] });
    });

    // Viewer level, as every dashboard route opens a dashboard: owner, share,
    // public, or admin. Neither write permission nor who owns the connection
    // enters into it.
    it.each([
      ["the dashboard's owner", writerSession, [storedForm()]],
      ["an editor share", otherWriter, [storedForm(), shares("editor")]],
      ["a viewer share", otherWriter, [storedForm(), shares("viewer")]],
      ["an admin", { ...otherWriter, role: "admin" }, [storedForm()]],
      [
        "a reader, whose write permission is off, through a viewer share",
        readerSession,
        [storedForm(), shares("viewer")],
      ],
      [
        "a creator with write permission off, on a public dashboard",
        { ...otherWriter, canWrite: false },
        [storedForm({}, { isPublic: true }), shares()],
      ],
    ])(
      "runs the saved form for %s, on its saved connection and database",
      async (_, session, dashboardSelects) => {
        mockRequireSession.mockResolvedValue(session);
        queueSelects(...dashboardSelects, perCardConnection());

        const res = await POST(makeRequest(formSubmit));

        expect(res.status).toBe(200);
        expect(mockExecuteQuery).toHaveBeenCalledTimes(1);
        expect(mockExecuteQuery).toHaveBeenCalledWith(
          "neo4j",
          expect.objectContaining({ database: "neoboard" }),
          { query: FORM_QUERY, params: { param_tag: "t" } },
          { accessMode: "WRITE" },
        );
        // The form's own connection, in the caller's tenant, whoever owns it.
        expect(pairs(connectionFilter())).toEqual([
          ["id", "c1"],
          ["tenant_id", session.tenantId],
        ]);
        // The query audit trail (query/middleware/audit.ts) logs the submitter.
        expect(pipelineRuns).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: session.userId,
            tenantId: session.tenantId,
            accessMode: "write",
            query: FORM_QUERY,
          }),
        );
      },
    );

    it("binds only the parameters of the form's own fields, and ignores any other", async () => {
      mockRequireSession.mockResolvedValue(otherWriter);
      const formFields = [
        {
          id: "f-tag",
          label: "Tag",
          parameterName: "tag",
          parameterType: "text",
        },
        {
          id: "f-when",
          label: "When",
          parameterName: "when",
          parameterType: "date-range",
        },
        {
          id: "f-size",
          label: "Size",
          parameterName: "size",
          parameterType: "number-range",
        },
      ];
      queueSelects(
        storedForm({ settings: { formFields } }),
        shares("viewer"),
        perCardConnection(),
      );
      const fieldParams = {
        param_tag: "t",
        param_when_from: "2026-01-01",
        param_when_to: "2026-01-31",
        param_size_min: 1,
        param_size_max: 9,
      };

      const res = await POST(
        makeRequest({
          ...formSubmit,
          params: {
            ...fieldParams,
            param_owner: "mallory",
            param_when: "2026-01-01",
            param_size: 5,
            tag: "raw",
          },
        }),
      );

      expect(res.status).toBe(200);
      expect(mockExecuteQuery.mock.calls[0][2]).toEqual({
        query: FORM_QUERY,
        params: fieldParams,
      });
    });

    it("binds nothing for a saved form without fields", async () => {
      queueSelects(storedForm({ settings: {} }), perCardConnection());

      const res = await POST(makeRequest(formSubmit));

      expect(res.status).toBe(200);
      expect(mockExecuteQuery.mock.calls[0][2]).toEqual({
        query: FORM_QUERY,
        params: {},
      });
    });

    // A request that does not name a form this dashboard saves, on this
    // connection, for a caller who can open the dashboard, gets one refusal
    // whatever the reason, and nothing past the dashboard is read or run.
    it.each([
      [
        "a dashboard the caller cannot open",
        otherWriter,
        [storedForm(), shares()],
      ],
      [
        "a widget without write mode on a dashboard the caller cannot open",
        otherWriter,
        [storedForm({ chartType: "table" }), shares()],
      ],
      [
        "a form the dashboard has not saved",
        writerSession,
        [storedForm({ id: "w-saved-earlier" })],
      ],
      [
        "a widget on another dashboard",
        otherWriter,
        [storedForm({ id: "w-this-dashboard" }), shares("viewer")],
      ],
      [
        "a widget on another connection",
        writerSession,
        [storedForm({ connectionId: "c-other" })],
      ],
    ])(
      "refuses %s exactly as a dashboard that does not exist, and runs nothing",
      async (_, session, dashboardSelects) => {
        mockRequireSession.mockResolvedValue(session);
        queueSelects(makeSelectChain([]));
        const missing = await POST(makeRequest(formSubmit));
        queueSelects(...dashboardSelects);
        const refused = await POST(makeRequest(formSubmit));

        expect(missing.status).toBe(404);
        expect(refused.status).toBe(missing.status);
        expect(await refused.json()).toEqual(await missing.json());
        expect(mockExecuteQuery).not.toHaveBeenCalled();
        expect(lookups().map(({ table }) => table)).not.toContain("connection");
      },
    );

    it.each([
      ["the connection's owner", writerSession, [storedForm()]],
      ["a viewer share", otherWriter, [storedForm(), shares("viewer")]],
    ])(
      "never runs query text that a submit from %s sends in place of the form's saved query",
      async (_, session, dashboardSelects) => {
        mockRequireSession.mockResolvedValue(session);
        queueSelects(makeSelectChain([]));
        const missing = await POST(makeRequest(formSubmit));
        queueSelects(...dashboardSelects, perCardConnection());
        const tampered = await POST(
          makeRequest({ ...formSubmit, query: "MATCH (n) DETACH DELETE n" }),
        );

        expect(tampered.status).toBe(404);
        expect(await tampered.json()).toEqual(await missing.json());
        expect(mockExecuteQuery).not.toHaveBeenCalled();
      },
    );

    const sha = (t: string) => createHash("sha256").update(t).digest("hex");
    const { query: _omitted, ...hashed } = formSubmit;

    it("runs the saved form when the submit sends the hash of the text the page shows (#2486)", async () => {
      mockRequireSession.mockResolvedValue(writerSession);
      queueSelects(storedForm(), perCardConnection());

      const res = await POST(
        makeRequest({ ...hashed, queryHash: sha(FORM_QUERY) }),
      );

      expect(res.status).toBe(200);
      expect(mockExecuteQuery).toHaveBeenCalledWith(
        "neo4j",
        expect.anything(),
        { query: FORM_QUERY, params: { param_tag: "t" } },
        { accessMode: "WRITE" },
      );
    });

    it("runs the saved form for a reader without write permission when the hash matches, as the text path does (#1831, #2486)", async () => {
      mockRequireSession.mockResolvedValue(readerSession);
      queueSelects(storedForm(), shares("viewer"), perCardConnection());

      const res = await POST(
        makeRequest({ ...hashed, queryHash: sha(FORM_QUERY) }),
      );

      expect(res.status).toBe(200);
      expect(mockExecuteQuery).toHaveBeenCalledWith(
        "neo4j",
        expect.anything(),
        { query: FORM_QUERY, params: { param_tag: "t" } },
        { accessMode: "WRITE" },
      );
    });

    // A stale page, a form saved without a query, and a submit that names no
    // text at all get the refusal of a form that does not exist.
    it.each([
      [
        "a hash of text the form no longer saves",
        {},
        { queryHash: sha("old") },
      ],
      [
        "a form saved with an empty query",
        { query: "" },
        { queryHash: sha("") },
      ],
      ["neither text nor hash", {}, {}],
      ["text that is not the saved text", {}, { query: "old" }],
    ])(
      "refuses a form submit with %s, and runs nothing (#2486)",
      async (_, saved, sent) => {
        mockRequireSession.mockResolvedValue(writerSession);
        queueSelects(storedForm(saved), perCardConnection());

        const res = await POST(makeRequest({ ...hashed, ...sent }));

        expect(res.status).toBe(404);
        expect(mockExecuteQuery).not.toHaveBeenCalled();
      },
    );

    // Without text the route still refuses before it reads the connection.
    it.each([
      [
        "a dashboard the caller cannot open",
        otherWriter,
        [storedForm(), shares()],
      ],
      [
        "a form on another connection",
        writerSession,
        [storedForm({ connectionId: "c-other" })],
      ],
    ])(
      "refuses %s the same with a hash and no text (#2486)",
      async (_, session, dashboardSelects) => {
        mockRequireSession.mockResolvedValue(session);
        queueSelects(...dashboardSelects);

        const res = await POST(
          makeRequest({ ...hashed, queryHash: sha(FORM_QUERY) }),
        );

        expect(res.status).toBe(404);
        expect(mockExecuteQuery).not.toHaveBeenCalled();
        expect(lookups().map(({ table }) => table)).not.toContain("connection");
      },
    );

    it("refuses a write without write permission 403 before the missing query 400 (#2486)", async () => {
      mockRequireSession.mockResolvedValue({
        ...writerSession,
        canWrite: false,
      });
      queueSelects(storedForm({ chartType: "table", allowWrites: true }));

      const res = await POST(makeRequest(hashed));

      expect(res.status).toBe(403);
      expect(mockExecuteQuery).not.toHaveBeenCalled();
    });

    it("refuses a write that names a saved chart and sends no query text (#2486)", async () => {
      mockRequireSession.mockResolvedValue(writerSession);
      queueSelects(storedForm({ chartType: "table", allowWrites: true }));

      const res = await POST(makeRequest(hashed));

      expect(res.status).toBe(400);
      expect(mockExecuteQuery).not.toHaveBeenCalled();
    });

    it("looks for the dashboard in the caller's own tenant", async () => {
      mockRequireSession.mockResolvedValue({
        ...writerSession,
        tenantId: "tenant-b",
      });
      queueSelects(makeSelectChain([]));

      const res = await POST(makeRequest(formSubmit));

      expect(res.status).toBe(404);
      expect(sqlValues(lookups()[0].filter)).toEqual(["d1", "tenant-b"]);
      expect(mockExecuteQuery).not.toHaveBeenCalled();
    });

    it("checks dashboard access as the session's user, role and tenant", async () => {
      const session = { ...writerSession, tenantId: "tenant-b" };
      mockRequireSession.mockResolvedValue(session);
      queueSelects(storedForm(), perCardConnection());

      const res = await POST(makeRequest(formSubmit));

      expect(res.status).toBe(200);
      expect(accessChecks).toHaveBeenCalledWith(
        expect.objectContaining({
          dashboardId: "d1",
          tenantId: "tenant-b",
          userId: session.userId,
          userRole: session.role,
          required: "viewer",
        }),
      );
    });

    it("never writes on a database the request names", async () => {
      mockDb.select
        .mockReturnValueOnce(storedForm())
        .mockReturnValueOnce(perCardConnection())
        .mockReturnValueOnce(perCardConnection());

      await POST(makeRequest({ ...formSubmit, database: "archive" }));
      await POST(
        makeRequest({
          connectionId: "c1",
          query: "CREATE (n:Test)",
          database: "archive",
        }),
      );

      expect(mockExecuteQuery).toHaveBeenCalledTimes(2);
      expect(mockExecuteQuery.mock.calls[0][1].database).toBe("neoboard");
      expect(mockExecuteQuery.mock.calls[1][1].database).toBe("movies");
    });

    it("runs a form on its connection's default database when the connection allows no per-card database", async () => {
      queueSelects(
        storedForm(),
        makeSelectChain([{ ...fakeConnection, allowPerCardDb: false }]),
      );

      const res = await POST(makeRequest(formSubmit));

      expect(res.status).toBe(200);
      expect(mockExecuteQuery.mock.calls[0][1].database).toBe("movies");
    });

    describe("any other write keeps write permission and connection ownership", () => {
      const tableWithWriteMode = () =>
        storedForm({ chartType: "table", allowWrites: true });

      it("refuses a user without write permission before any lookup, when no widget is named", async () => {
        mockRequireSession.mockResolvedValue(readerSession);

        const res = await POST(
          makeRequest({ connectionId: "c1", query: FORM_QUERY }),
        );

        expect(res.status).toBe(403);
        expect(mockDb.select).not.toHaveBeenCalled();
      });

      it.each([
        ["a reader", readerSession],
        [
          "a creator with write permission off",
          { ...otherWriter, canWrite: false },
        ],
      ])(
        "refuses %s a widget with write mode on, on a dashboard they can open",
        async (_, session) => {
          mockRequireSession.mockResolvedValue(session);
          queueSelects(
            tableWithWriteMode(),
            shares("viewer"),
            perCardConnection(),
          );

          const res = await POST(makeRequest(formSubmit));

          expect(res.status).toBe(403);
          expect((await res.json()).error.message).toMatch(
            /write permission required/i,
          );
          expect(mockExecuteQuery).not.toHaveBeenCalled();
        },
      );

      it("refuses a widget with write mode on to a writer who does not own its connection", async () => {
        mockRequireSession.mockResolvedValue(otherWriter);
        // The owner filter finds no connection of theirs.
        queueSelects(
          tableWithWriteMode(),
          shares("viewer"),
          makeSelectChain([]),
        );

        const res = await POST(makeRequest(formSubmit));

        expect(res.status).toBe(404);
        expect((await res.json()).error.message).toMatch(
          /connection not found/i,
        );
        expect(pairs(connectionFilter())).toEqual([
          ["id", "c1"],
          ["tenant_id", "tenant-a"],
          ["userId", "user-3"],
        ]);
        expect(mockExecuteQuery).not.toHaveBeenCalled();
      });

      it("runs a write that names no widget as sent, on the caller's own connection", async () => {
        queueSelects(perCardConnection());

        const res = await POST(
          makeRequest({
            connectionId: "c1",
            query: "CREATE (n:Free {v: $anything})",
            params: { anything: 1 },
          }),
        );

        expect(res.status).toBe(200);
        expect(pairs(connectionFilter())).toEqual([
          ["id", "c1"],
          ["tenant_id", "tenant-a"],
          ["userId", "user-1"],
        ]);
        expect(mockExecuteQuery.mock.calls[0][2]).toEqual({
          query: "CREATE (n:Free {v: $anything})",
          params: { anything: 1 },
        });
      });

      it("still requires write mode on a stored widget that is not a form", async () => {
        queueSelects(storedForm({ chartType: "table" }), perCardConnection());

        const res = await POST(makeRequest(formSubmit));

        expect(res.status).toBe(403);
        expect((await res.json()).error.message).toMatch(
          /write mode.*not enabled/i,
        );
        expect(mockExecuteQuery).not.toHaveBeenCalled();
      });
    });
  });

  it("does not slice the executor's rows itself, and sends no truncated when the executor reports none", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDashboardAndConnection();
    mockDecryptJson.mockReturnValue({
      uri: "bolt://localhost",
      username: "neo4j",
      password: "pass",
    });
    // The executor caps a write's rows at the connection's maxRows (#1965);
    // here that is 15000, above DEFAULT_MAX_ROWS, and nothing was cut off. The
    // route passes every row through — it applies no cap of its own.
    const bigData = Array.from({ length: 15000 }, (_, i) => ({ n: i }));
    mockExecuteQuery.mockResolvedValue({
      data: bigData,
      truncated: false,
      rowLimit: 15000,
    });

    const res = await POST(
      makeRequest({
        connectionId: "c1",
        query: "CREATE (n:Test)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(15000);
    expect(body.meta.rowLimit).toBe(15000);
    expect(body.meta).not.toHaveProperty("truncated");
  });

  /**
   * #1965: the executor caps a write's returned rows at the connection's
   * maxRows, so the route forwards the signal the way POST /api/query does —
   * rowLimit always, truncated only when it is true.
   */
  describe("the row cap on a write's returned rows (#1965)", () => {
    async function submit(result: Record<string, unknown>) {
      mockRequireSession.mockResolvedValue(writerSession);
      mockDashboardAndConnection();
      mockDecryptJson.mockReturnValue({ uri: "bolt://localhost" });
      mockExecuteQuery.mockResolvedValue(result);
      const res = await POST(
        makeRequest({
          connectionId: "c1",
          query: "CREATE (n:Test) RETURN n",
          widgetId: "w1",
          dashboardId: "d1",
        }),
      );
      expect(res.status).toBe(200);
      return res.json();
    }

    it("answers meta.truncated and meta.rowLimit when the rows were capped", async () => {
      // What the executor returns when it cut: exactly rowLimit rows.
      const rows = Array.from({ length: 250 }, (_, n) => ({ n }));
      const body = await submit({
        data: rows,
        truncated: true,
        rowLimit: 250,
      });

      expect(body.data).toEqual(rows);
      expect(body.meta).toMatchObject({ truncated: true, rowLimit: 250 });
    });

    it("omits truncated but still carries rowLimit when nothing was capped", async () => {
      const body = await submit({
        data: [{ n: 1 }],
        truncated: false,
        // Not DEFAULT_MAX_ROWS (5000), so a route that hardcodes the default
        // instead of forwarding the executor's value fails here.
        rowLimit: 250,
      });

      expect(body.data).toEqual([{ n: 1 }]);
      expect(body.meta.rowLimit).toBe(250);
      expect(body.meta).not.toHaveProperty("truncated");
    });
  });
  /**
   * #1902: a connector that cannot write must be refused server-side, before any
   * query runs — not merely hidden in the UI. This is separate from `can_write`,
   * which is about the USER; this is about the connector.
   */
  describe("a connector that does not support writes", () => {
    beforeEach(() => {
      mockGetConnector.mockReturnValue({
        type: "fixturedb",
        supportsWrite: false,
      });
    });

    it("refuses a plain write with 400, before executing anything", async () => {
      mockRequireSession.mockResolvedValue(writerSession);
      mockDashboardAndConnection();

      const res = await POST(
        makeRequest({
          connectionId: "c1",
          query: "CREATE (n:Test)",
          dashboardId: "d1",
          widgetId: "w1",
        }),
      );

      expect(res.status).toBe(400);
      expect(mockExecuteQuery).not.toHaveBeenCalled();
    });

    it("refuses a form submit too, for the same reason", async () => {
      // A form submit is not gated by can_write (#1831), so if the connector
      // check rode along with that gate this path would slip through. The
      // widget has to really be a form — a non-form widget with no query is
      // rejected by validation at 400 and would pass this test for nothing.
      mockRequireSession.mockResolvedValue(readerSession);
      mockDb.select
        .mockReturnValueOnce(
          makeSelectChain([
            {
              id: "d1",
              tenantId: "tenant-a",
              userId: "user-2",
              layoutJson: {
                version: 2,
                pages: [
                  {
                    id: "p1",
                    title: "Page 1",
                    widgets: [
                      {
                        id: "w-form",
                        chartType: "form",
                        connectionId: "c1",
                        query: "CREATE (n:Test {tag: $param_tag})",
                        settings: {
                          formFields: [
                            {
                              id: "f-tag",
                              label: "Tag",
                              parameterName: "tag",
                              parameterType: "text",
                            },
                          ],
                        },
                      },
                    ],
                    gridLayout: [],
                  },
                ],
              },
            },
          ]),
        )
        .mockReturnValueOnce(makeSelectChain([fakeConnection]));

      const res = await POST(
        makeRequest({
          connectionId: "c1",
          query: "CREATE (n:Test {tag: $param_tag})",
          params: { param_tag: "t" },
          dashboardId: "d1",
          widgetId: "w-form",
        }),
      );

      expect(res.status).toBe(400);
      expect(mockExecuteQuery).not.toHaveBeenCalled();
    });

    it.each([
      ["declares nothing", { type: "fixturedb" }],
      ["is not installed at all", undefined],
    ])("refuses a write when the connector %s", async (_label, connector) => {
      // Fails closed: `supportsWrite` is optional, so a connector that never
      // says it can write must not get to, and neither must a stored
      // connection whose connector has been uninstalled.
      mockGetConnector.mockReturnValue(
        connector as { type: string; supportsWrite: boolean },
      );
      mockRequireSession.mockResolvedValue(writerSession);
      mockDashboardAndConnection();

      const res = await POST(
        makeRequest({
          connectionId: "c1",
          query: "CREATE (n:Test)",
          dashboardId: "d1",
          widgetId: "w1",
        }),
      );

      expect(res.status).toBe(400);
      expect(mockExecuteQuery).not.toHaveBeenCalled();
    });

    it("allows the write when the connector says it can write", async () => {
      mockGetConnector.mockReturnValue({
        type: "fixturedb",
        supportsWrite: true,
      });
      mockRequireSession.mockResolvedValue(writerSession);
      mockDashboardAndConnection();
      mockExecuteQuery.mockResolvedValue({ data: { nodesCreated: 1 } });

      const res = await POST(
        makeRequest({
          connectionId: "c1",
          query: "CREATE (n:Test)",
          dashboardId: "d1",
          widgetId: "w1",
        }),
      );

      expect(res.status).toBe(200);
      expect(mockExecuteQuery).toHaveBeenCalled();
    });
  });
});

// #1963: a body that is not JSON is the caller's mistake — 400, never a 500
// "Query execution failed" logged as a server error.
describe("POST /api/query/write with a body that is not JSON (#1963)", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let POST: (req: Request) => Promise<any>;

  let logError: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    ({ POST } = await import("../route"));
    // The route's own logger instance, from the same module graph.
    const { apiLogger } = await import("@/lib/logger");
    logError = vi.spyOn(apiLogger, "error");
  });

  it("answers 400 VALIDATION_ERROR and runs nothing", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    const res = await POST(
      new Request("http://localhost/api/query/write", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(mockExecuteQuery).not.toHaveBeenCalled();
    // The caller's mistake, not a failed write: nothing at error level.
    expect(logError).not.toHaveBeenCalled();
  });
});

// #1949: a form submit that fails logs the driver's error — and under
// LOG_ANONYMIZE, the value the driver quotes in it must not reach the log.
describe("POST /api/query/write logs a failed write through the error scrub (#1949)", () => {
  const VALUE = "alice@example.com";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let POST: (req: Request) => Promise<any>;
  let written: string;
  const anonymize = process.env.LOG_ANONYMIZE;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mockDb.select.mockReset();
    process.env.LOG_ANONYMIZE = "true";
    ({ POST } = await import("../route"));
    // The route's own logger, its calls replayed into a real pino built from
    // the app's options, so the bytes are the ones that would reach disk.
    const pino = (await import("pino")).default;
    const { apiLogger, buildOptions } = await import("@/lib/logger");
    written = "";
    const sink = pino(buildOptions(), {
      write: (chunk: string) => {
        written += chunk;
      },
    } as unknown as import("pino").DestinationStream);
    vi.spyOn(apiLogger, "error").mockImplementation(((...args: unknown[]) =>
      (sink.error as (...a: unknown[]) => void)(...args)) as never);
  });

  afterEach(() => {
    if (anonymize === undefined) delete process.env.LOG_ANONYMIZE;
    else process.env.LOG_ANONYMIZE = anonymize;
  });

  it("logs write_query_failed with the quoted value replaced", async () => {
    mockRequireSession.mockResolvedValue(writerSession);
    mockDashboardAndConnection();
    mockDecryptJson.mockReturnValue({ uri: "fixturedb://localhost" });
    mockExecuteQuery.mockRejectedValue(
      new Error(`invalid input syntax for type integer: "${VALUE}"`),
    );

    await POST(
      makeRequest({
        connectionId: "c1",
        query: "INSERT INTO t (a) VALUES ($param_a)",
        widgetId: "w1",
        dashboardId: "d1",
      }),
    );

    expect(written).toContain('"event":"write_query_failed"');
    expect(written).toContain('for type integer: \\"[value]\\"');
    expect(written).not.toContain(VALUE);
  });
});
