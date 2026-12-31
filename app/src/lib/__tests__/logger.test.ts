import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

describe("logger", () => {
  const original = {
    LOG_LEVEL: process.env.LOG_LEVEL,
    LOG_FORMAT: process.env.LOG_FORMAT,
    LOG_ANONYMIZE: process.env.LOG_ANONYMIZE,
    NODE_ENV: process.env.NODE_ENV,
  };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(original)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  /** Build a logger from the app's options, writing into a capture buffer. */
  async function capture(
    emit: (log: import("pino").Logger) => void,
  ): Promise<string> {
    const pino = (await import("pino")).default;
    const { buildOptions } = await import("../logger");
    let written = "";
    const sink = {
      write(chunk: string) {
        written += chunk;
      },
    };
    emit(
      pino(buildOptions(), sink as unknown as import("pino").DestinationStream),
    );
    return written;
  }

  it("exports root, query, auth, and api loggers", async () => {
    const mod = await import("../logger");
    expect(typeof mod.logger.info).toBe("function");
    expect(typeof mod.queryLogger.info).toBe("function");
    expect(typeof mod.authLogger.info).toBe("function");
    expect(typeof mod.apiLogger.info).toBe("function");
  });

  it("defaults to info level when LOG_LEVEL is unset", async () => {
    delete process.env.LOG_LEVEL;
    const { logger } = await import("../logger");
    expect(logger.level).toBe("info");
  });

  it("respects LOG_LEVEL env var", async () => {
    process.env.LOG_LEVEL = "debug";
    const { logger } = await import("../logger");
    expect(logger.level).toBe("debug");
  });

  it("falls back to info for an unknown LOG_LEVEL", async () => {
    process.env.LOG_LEVEL = "yelling";
    const { logger } = await import("../logger");
    expect(logger.level).toBe("info");
  });

  it("a level changed in Settings reaches the root and all three children (#2416)", async () => {
    delete process.env.LOG_LEVEL;
    const { logger, queryLogger, authLogger, apiLogger } =
      await import("../logger");
    const { applySettingRows } = await import("../settings/core");
    applySettingRows([
      { key: "LOG_LEVEL", value: "debug", updatedBy: null, updatedAt: null },
    ]);
    expect(
      [logger, queryLogger, authLogger, apiLogger].map((l) => l.level),
    ).toEqual(["debug", "debug", "debug", "debug"]);
    applySettingRows([]);
    expect(apiLogger.level).toBe("info");
  });

  it("two copies of the module both follow a level change (#2416, #1888)", async () => {
    delete process.env.LOG_LEVEL;
    const first = await import("../logger");
    vi.resetModules();
    const second = await import("../logger");
    expect(second.logger).not.toBe(first.logger);
    const { applySettingRows } = await import("../settings/core");
    applySettingRows([
      { key: "LOG_LEVEL", value: "debug", updatedBy: null, updatedAt: null },
    ]);
    expect([first.queryLogger.level, second.queryLogger.level]).toEqual([
      "debug",
      "debug",
    ]);
    applySettingRows([]);
  });

  it("child loggers inherit the configured level", async () => {
    process.env.LOG_LEVEL = "warn";
    const { queryLogger, logger } = await import("../logger");
    expect(logger.level).toBe("warn");
    expect(queryLogger.level).toBe("warn");
  });

  it("accepts uppercase LOG_LEVEL values", async () => {
    process.env.LOG_LEVEL = "DEBUG";
    const { logger } = await import("../logger");
    expect(logger.level).toBe("debug");
  });

  describe("LOG_ANONYMIZE hook installation", () => {
    // Pino uses SonicBoom which writes directly to fd 1 in production
    // mode, bypassing process.stdout.write — we can't cleanly capture
    // stdout in-process. Instead we spy on the anonymizer module and
    // verify the hook routes calls through it when LOG_ANONYMIZE=true.

    it("does NOT call the anonymizer when LOG_ANONYMIZE is unset", async () => {
      delete process.env.LOG_ANONYMIZE;
      const spy = vi.fn((o: Record<string, unknown>) => o);
      vi.doMock("@/lib/log-anonymizer", () => ({
        anonymizeLogRecord: spy,
        hashValue: (v: string) => v,
        maskUri: (v: string) => v,
      }));
      const { logger } = await import("../logger");
      logger.info({ userId: "user-42" }, "test");
      expect(spy).not.toHaveBeenCalled();
      vi.doUnmock("@/lib/log-anonymizer");
    });

    it("does NOT call the anonymizer when LOG_ANONYMIZE is 'false'", async () => {
      process.env.LOG_ANONYMIZE = "false";
      const spy = vi.fn((o: Record<string, unknown>) => o);
      vi.doMock("@/lib/log-anonymizer", () => ({
        anonymizeLogRecord: spy,
        hashValue: (v: string) => v,
        maskUri: (v: string) => v,
      }));
      const { logger } = await import("../logger");
      logger.info({ userId: "user-42" }, "test");
      expect(spy).not.toHaveBeenCalled();
      vi.doUnmock("@/lib/log-anonymizer");
    });

    it("routes every log call through the anonymizer when LOG_ANONYMIZE='true'", async () => {
      process.env.LOG_ANONYMIZE = "true";
      const spy = vi.fn((o: Record<string, unknown>) => ({
        ...o,
        stamped: true,
      }));
      vi.doMock("@/lib/log-anonymizer", () => ({
        anonymizeLogRecord: spy,
        hashValue: (v: string) => v,
        maskUri: (v: string) => v,
      }));
      const { logger } = await import("../logger");
      logger.info({ userId: "user-42" }, "test");
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-42" }),
      );
      vi.doUnmock("@/lib/log-anonymizer");
    });

    it("accepts uppercase LOG_ANONYMIZE='TRUE'", async () => {
      process.env.LOG_ANONYMIZE = "TRUE";
      const spy = vi.fn((o: Record<string, unknown>) => o);
      vi.doMock("@/lib/log-anonymizer", () => ({
        anonymizeLogRecord: spy,
        hashValue: (v: string) => v,
        maskUri: (v: string) => v,
      }));
      const { logger } = await import("../logger");
      logger.info({ userId: "u1" }, "test");
      expect(spy).toHaveBeenCalled();
      vi.doUnmock("@/lib/log-anonymizer");
    });

    it("child loggers also run through the anonymizer", async () => {
      process.env.LOG_ANONYMIZE = "true";
      const spy = vi.fn((o: Record<string, unknown>) => o);
      vi.doMock("@/lib/log-anonymizer", () => ({
        anonymizeLogRecord: spy,
        hashValue: (v: string) => v,
        maskUri: (v: string) => v,
      }));
      const { queryLogger } = await import("../logger");
      queryLogger.info({ userId: "u1", email: "a@b.c" }, "test");
      expect(spy).toHaveBeenCalled();
      vi.doUnmock("@/lib/log-anonymizer");
    });
  });

  describe("secret redaction is on by DEFAULT", () => {
    // These drive a real pino instance built from the app's own options and
    // capture the exact bytes that would hit stdout. Every assertion looks
    // for the secret STRING anywhere in the line — a `password` key going
    // missing proves nothing when the same value rides along in a URI, a
    // driver message or a stack frame.
    const SECRET = "Tr0ub4dor-hunter2";

    beforeEach(() => {
      delete process.env.LOG_ANONYMIZE;
      delete process.env.LOG_QUERY_TEXT;
    });

    // #1934, end to end. The earlier redaction tests asserted over
    // `JSON.stringify(connectorError)`, which calls `toJSON()` — and the
    // logger never calls it. Only the real output shows what reaches disk.
    it("logs a wrapped driver error without its row data or a nested credential", async () => {
      const { wrapError } = await import("@neoboard/connector-sdk");
      const ROW_VALUE = "alice@example.com";
      const driverErr = Object.assign(
        new Error(
          `duplicate key via postgresql://app:${SECRET}@db.internal:5432/prod`,
        ),
        {
          code: "23505",
          detail: `Key (email)=(${ROW_VALUE}) already exists.`,
          where: `INSERT INTO users(email) VALUES ('${ROW_VALUE}')`,
        },
      );
      const out = await capture((l) => {
        l.error({ err: wrapError(driverErr) }, "api_error");
        // The bare form: pino files a lone Error under `err` itself.
        l.error(wrapError(driverErr));
      });
      expect(out).not.toContain(ROW_VALUE);
      expect(out).not.toContain(SECRET);
      // Still a log someone can debug with.
      expect(out).toContain("23505");
      expect(out).toContain("db.internal");
    });

    it("scrubs a connection URI password with LOG_ANONYMIZE unset", async () => {
      const out = await capture((l) =>
        l.info(
          { uri: `postgresql://neoboard:${SECRET}@db.internal:5432/analytics` },
          "connection_configured",
        ),
      );
      expect(out).not.toContain(SECRET);
      expect(out).toContain("db.internal");
    });

    describe("err is always an object (#2468)", () => {
      const errOf = async (fields: Record<string, unknown>) =>
        JSON.parse(await capture((l) => l.error(fields, "x"))).err;

      it.each([
        ["a string", "b", { message: "b" }],
        ["a number", 42, { message: "42" }],
      ])("wraps %s as { message }", async (_n, err, expected) => {
        expect(await errOf({ err })).toEqual(expected);
      });

      it("adds no err key when err is undefined", async () => {
        const line = JSON.parse(
          await capture((l) => l.error({ err: undefined }, "x")),
        );
        expect("err" in line).toBe(false);
      });

      it("keeps an Error's type, message and stack", async () => {
        const err = await errOf({ err: new TypeError("bad") });
        expect(err).toMatchObject({ type: "TypeError", message: "bad" });
        expect(typeof err.stack).toBe("string");
      });

      it("still redacts credentials in a string err", async () => {
        const out = await capture((l) =>
          l.error({ err: `failed postgresql://u:${SECRET}@h/d` }, "x"),
        );
        expect(out).not.toContain(SECRET);
        expect(JSON.parse(out).err.message).toContain("postgresql://u:***@h/d");
      });
    });

    it("scrubs a URI held under an unlisted key name", async () => {
      const out = await capture((l) =>
        l.info(
          { config: { whateverKey: `bolt://neo4j:${SECRET}@graph:7687` } },
          "loaded",
        ),
      );
      expect(out).not.toContain(SECRET);
    });

    it("scrubs a secret carried by a thrown driver error", async () => {
      const err = new Error(
        `password authentication failed for postgresql://neoboard:${SECRET}@db.internal:5432/analytics`,
      );
      (err as Error & { code?: string }).code = "28P01";
      const out = await capture((l) => l.error({ err }, "query_failed"));
      expect(out).not.toContain(SECRET);
      expect(out).toContain("28P01");
      expect(out).toContain("password authentication failed");
      // Redaction must not cost the ELK pipeline its error shape.
      expect(out).toContain('"type":"Error"');
      expect(out).toContain('"stack":');
    });

    it("scrubs a secret hidden in an Error cause chain", async () => {
      const root = new Error(`bad creds: neo4j://neo4j:${SECRET}@graph:7687`);
      const err = new Error("Connection test failed", { cause: root });
      const out = await capture((l) => l.error({ err }, "connection_failed"));
      expect(out).not.toContain(SECRET);
      expect(out).toContain("Connection test failed");
    });

    it("scrubs the message string itself", async () => {
      const out = await capture((l) =>
        l.info({}, `connecting to postgresql://u:${SECRET}@h:5432/d`),
      );
      expect(out).not.toContain(SECRET);
    });

    it("scrubs a bare Error logged with no message argument", async () => {
      const out = await capture((l) =>
        l.error(new Error(`connect failed: postgresql://u:${SECRET}@h:5432/d`)),
      );
      expect(out).not.toContain(SECRET);
    });

    it("scrubs the message pino takes from `{ err }` logged with none", async () => {
      const out = await capture((l) =>
        l.error({
          err: new Error(`connect failed: postgresql://u:${SECRET}@h:5432/d`),
        }),
      );
      expect(out).not.toContain(SECRET);
      expect(out).toContain('"msg":"connect failed: postgresql://u:***@h');
    });

    it("scrubs secrets logged through a child logger", async () => {
      const out = await capture((l) =>
        l.child({ module: "query" }).warn({ password: SECRET }, "oops"),
      );
      expect(out).not.toContain(SECRET);
      expect(out).toContain('"module":"query"');
    });

    it("still emits query text by default", async () => {
      const out = await capture((l) =>
        l.info({ query: "MATCH (n) RETURN n" }, "query_executed"),
      );
      expect(out).toContain("MATCH (n) RETURN n");
    });
  });

  // #1949, end to end: the value a driver quotes in its message reaches disk
  // through `message`, `stack` and — for a bare error — `msg`.
  describe("LOG_ANONYMIZE scrubs the values a driver error quotes", () => {
    const VALUE = "alice@example.com";
    const MESSAGE = `Node(12) already exists with label \`User\` and property \`email\` = '${VALUE}'`;

    async function logWrapped(): Promise<Record<string, unknown>[]> {
      const { wrapError } = await import("@neoboard/connector-sdk");
      const out = await capture((l) => {
        l.error({ err: wrapError(new Error(MESSAGE)) }, "api_error");
        l.error(wrapError(new Error(MESSAGE)));
        // No message either: pino takes `msg` from `err.message`.
        l.error({ err: wrapError(new Error(MESSAGE)) });
      });
      return out
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row) as Record<string, unknown>);
    }

    it("replaces the value in message, stack and msg, keeping the schema names", async () => {
      process.env.LOG_ANONYMIZE = "true";
      const rows = await logWrapped();
      expect(JSON.stringify(rows)).not.toContain(VALUE);
      for (const row of rows) {
        const err = row.err as Record<string, string>;
        expect(err.message).toContain("`email` = '[value]'");
        expect(err.stack).toContain("`email` = '[value]'");
      }
      expect(rows[1].msg).toContain("label `User`");
      expect(rows[2].msg).toContain("label `User`");
    });

    it("logs the message unchanged with LOG_ANONYMIZE unset", async () => {
      delete process.env.LOG_ANONYMIZE;
      const rows = await logWrapped();
      expect((rows[0].err as Record<string, string>).message).toBe(MESSAGE);
      expect(rows[1].msg).toBe(MESSAGE);
      expect(rows[2].msg).toBe(MESSAGE);
    });
  });

  it.each(["false", "true"])(
    "writes no parameter of a failed statement, LOG_ANONYMIZE=%s (#2862)",
    async (anonymize) => {
      process.env.LOG_ANONYMIZE = anonymize;
      const { DrizzleQueryError } = await import("drizzle-orm/errors");
      const err = new DrizzleQueryError(
        "select $1",
        ["planted.zq9@example.test"],
        new Error("zq cause"),
      );
      const out = await capture((log) => {
        log.error({ err }, "with_message");
        // The two shapes where pino takes the message from the error itself.
        log.error({ err });
        log.error(err);
        log.child({ module: "x" }).warn({ err }, "child");
      });
      expect(out.trim().split("\n")).toHaveLength(4);
      expect(out).not.toContain("planted.zq9");
      expect(out).toContain("Failed query: select $1");
      expect(out).toContain("zq cause");
    },
  );
});
