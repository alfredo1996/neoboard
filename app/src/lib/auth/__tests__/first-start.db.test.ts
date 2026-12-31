/**
 * The whole first start against a real PostgreSQL (#2692): one transaction, so
 * a mistake or a rejected row leaves nothing behind.
 *
 * Requires Docker.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import postgres from "postgres";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrateWithLock } from "@/lib/db/migrate.mjs";

const logLines: string[] = [];

vi.mock("@/lib/logger", () => {
  const write = (...args: unknown[]) =>
    logLines.push(
      JSON.stringify(args, (_key, value: unknown) =>
        value instanceof Error
          ? { message: value.message, stack: value.stack, cause: value.cause }
          : value,
      ),
    );
  const child = { info: write, warn: write, error: write, debug: write };
  return { logger: child, authLogger: child, queryLogger: child };
});
// The real audit log, watched: a row written for a rolled-back start would
// arrive on its own connection, after any count made here.
const audited = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/audit/audit", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/audit/audit")>(
      "@/lib/audit/audit",
    );
  return {
    ...actual,
    auditLog: (entry: Parameters<typeof actual.auditLog>[0]) => {
      audited.push(entry.action);
      actual.auditLog(entry);
    },
  };
});
vi.mock("@/lib/settings/store", () => ({
  startSettingsRefresh: async () => {},
}));
vi.mock("@/lib/query/middleware/bootstrap", () => ({
  bootstrapQueryMiddleware: () => {},
}));
vi.mock("@/lib/query/scheduler-metrics", () => ({
  startSchedulerMetricsEmitter: () => {},
}));

// A real database, and the instrumentation graph compiled on first use.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const PASSWORD = "graph-s3cret-value";
const fixture = (title: string, unsupported?: string) =>
  JSON.stringify({
    title,
    version: "2.4",
    pages: [
      {
        title: "Overview",
        reports: [
          {
            id: "r1",
            title: "Count",
            type: "value",
            query: "MATCH (n) RETURN count(n)",
            x: 0,
            y: 0,
            width: 6,
            height: 4,
            settings: {},
          },
          ...(unsupported
            ? [{ id: "r2", title: "Map", type: unsupported, query: "x" }]
            : []),
        ],
      },
    ],
  });

let container: StartedPostgreSqlContainer;
let sql: ReturnType<typeof postgres>;
let dir: string;

const count = async (table: "user" | "connection" | "dashboard") =>
  Number((await sql`SELECT count(*) AS n FROM ${sql(table)}`)[0].n);
const counts = async () => ({
  users: await count("user"),
  connections: await count("connection"),
  dashboards: await count("dashboard"),
});
const NOTHING = { users: 0, connections: 0, dashboards: 0 };

/** A server's cold start, as Next runs it. */
async function start(env: Record<string, string>) {
  vi.unstubAllEnvs();
  const all = {
    NEXT_RUNTIME: "nodejs",
    SKIP_ENV_VALIDATION: "1",
    MIGRATE_ON_START: "0",
    DATABASE_URL: container.getConnectionUri(),
    ENCRYPTION_KEY: "ab".repeat(32),
    BOOTSTRAP_ADMIN_EMAIL: "admin@example.com",
    BOOTSTRAP_ADMIN_PASSWORD: "admin-pass-1",
    ...env,
  };
  for (const [key, value] of Object.entries(all)) vi.stubEnv(key, value);
  const { register } = await import("@/instrumentation");
  await register();
}

const vars = () => ({
  BOOTSTRAP_CONNECTION_TYPE: "neo4j",
  BOOTSTRAP_CONNECTION_URI: "bolt://graph:7687",
  BOOTSTRAP_CONNECTION_USERNAME: "reader",
  BOOTSTRAP_CONNECTION_PASSWORD: PASSWORD,
  BOOTSTRAP_DASHBOARDS_DIR: dir,
});

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:16-alpine").start();
  await migrateWithLock(
    container.getConnectionUri(),
    path.resolve(__dirname, "../../../../drizzle/migrations"),
  );
  sql = postgres(container.getConnectionUri(), { onnotice: () => {} });
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await sql?.end();
  await container?.stop();
});

beforeEach(async () => {
  logLines.length = 0;
  audited.length = 0;
  // DELETE, not TRUNCATE: the last test's audit writes may still be running.
  // Connections and dashboards go with their owner.
  await sql`DELETE FROM "user"`;
  await sql`DELETE FROM "audit_log"`;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), "nb-first-start-db-"));
  // One report NeoBoard cannot show, so this file converts with one note.
  writeFileSync(path.join(dir, "one.json"), fixture("One", "treemap"));
  writeFileSync(path.join(dir, "two.json"), fixture("Two"));
});

describe("first start on an empty database", () => {
  it("creates the admin, one encrypted connection and a private dashboard per file, then never again", async () => {
    await start({ ...vars(), TENANT_ID: "acme" });

    const [admin] = await sql`SELECT * FROM "user"`;
    const [connection, ...more] = await sql`SELECT * FROM "connection"`;
    const boards = await sql`SELECT * FROM "dashboard" ORDER BY name`;
    expect(more).toEqual([]);
    expect(admin).toMatchObject({ role: "admin", tenant_id: "acme" });
    expect(connection).toMatchObject({
      userId: admin.id,
      tenant_id: "acme",
      name: "Neo4j",
      type: "neo4j",
      visibility: "private",
      display_address: "bolt://graph:7687",
    });
    expect(connection.configEncrypted).not.toContain(PASSWORD);
    const { decryptJson } = await import("@/lib/crypto/crypto");
    expect(decryptJson(connection.configEncrypted)).toMatchObject({
      password: PASSWORD,
    });
    expect(boards.map((b) => [b.name, b.isPublic, b.userId])).toEqual([
      ["One", false, admin.id],
      ["Two", false, admin.id],
    ]);
    expect(boards[0].layoutJson.pages[0].widgets[0].connectionId).toBe(
      connection.id,
    );
    await vi.waitFor(async () => {
      const audit = await sql`
        SELECT action, details FROM "audit_log" WHERE user_id = ${admin.id}
        ORDER BY action, details->>'name'`;
      const imported = (name: string) => ({
        action: "dashboard.import",
        details: { name, widgetCount: 1, source: "neodash" },
      });
      // Exact, so no connection setting and no credential is in any of them.
      expect([...audit]).toEqual([
        {
          action: "connection.create",
          details: { name: "Neo4j", connectorType: "neo4j" },
        },
        imported("One"),
        imported("Two"),
      ]);
    });
    expect(
      logLines
        .filter((l) => l.includes('"event":"first_start_dashboard_imported"'))
        .map((l) => (JSON.parse(l) as [Record<string, unknown>])[0]),
    ).toEqual([
      {
        event: "first_start_dashboard_imported",
        file: "one.json",
        dashboard: "One",
        conversionNotes: 1,
      },
      {
        event: "first_start_dashboard_imported",
        file: "two.json",
        dashboard: "Two",
        conversionNotes: 0,
      },
    ]);
    expect(logLines.join("\n")).not.toContain(PASSWORD);

    // A second start, its folder gone: nothing changes and nothing complains.
    rmSync(dir, { recursive: true, force: true });
    logLines.length = 0;
    await start(vars());
    expect(await counts()).toEqual({
      users: 1,
      connections: 1,
      dashboards: 2,
    });
    expect(logLines.join("\n")).not.toContain("first_start");
  });

  it("says so when there is no admin to own the connection", async () => {
    await start({ ...vars(), BOOTSTRAP_ADMIN_PASSWORD: "" });

    expect(await counts()).toEqual(NOTHING);
    expect(logLines.join("\n")).toContain("first_start_needs_admin_variables");
  });

  it("creates only the admin without the variables", async () => {
    await start({});
    expect(await counts()).toEqual({ ...NOTHING, users: 1 });
  });

  it("creates nothing on a typo, names the variable and not its value, and works once fixed", async () => {
    await start({
      ...vars(),
      BOOTSTRAP_CONNECTION_URI: "bolt:/graph-typo",
    });

    expect(await counts()).toEqual(NOTHING);
    const log = logLines.join("\n");
    expect(log).toContain("BOOTSTRAP_CONNECTION_URI");
    expect(log).not.toContain("graph-typo");
    expect(log).not.toContain(PASSWORD);

    await start(vars());
    expect(await counts()).toEqual({
      users: 1,
      connections: 1,
      dashboards: 2,
    });
  });

  it("creates nothing and starts anyway for a type no connector has", async () => {
    await expect(
      start({ ...vars(), BOOTSTRAP_CONNECTION_TYPE: "nope-db" }),
    ).resolves.toBeUndefined();

    expect(await counts()).toEqual(NOTHING);
    expect(logLines.join("\n")).toContain("BOOTSTRAP_CONNECTION_TYPE");
    expect(logLines.join("\n")).not.toContain("nope-db");
  });

  it.each([
    ["with a connection", () => ({ ...vars(), BOOTSTRAP_DASHBOARDS_DIR: "" })],
    ["on its own", () => ({})],
  ])(
    "warns, %s, about a misspelt folder variable and a public switch with no folder",
    async (_case, env) => {
      const set = {
        ...env(),
        BOOTSTRAP_DASHBOARD_DIR: "/misspelt-value",
        BOOTSTRAP_DASHBOARDS_PUBLIC: "true",
      };
      await start(set);

      const log = logLines.join("\n");
      expect(log).toContain(
        '{"event":"first_start_unknown_variable","variable":"BOOTSTRAP_DASHBOARD_DIR"}',
      );
      expect(log).toContain('{"event":"first_start_public_without_folder"}');
      expect(log).not.toContain("misspelt-value");
      expect((await counts()).users).toBe(1);

      // Only a first start reads them.
      logLines.length = 0;
      await start(set);
      expect(logLines.join("\n")).not.toContain("first_start");
    },
  );

  it("rolls the admin and the connection back when the database refuses a dashboard", async () => {
    // PostgreSQL text cannot hold a NUL, and the file passes every check.
    writeFileSync(path.join(dir, "two.json"), fixture("nul\u0000title"));

    await start(vars());

    expect(await counts()).toEqual(NOTHING);
    expect(audited).toEqual([]);
    const log = logLines.join("\n");
    expect(log).toContain("admin_bootstrap_failed");
    // The file to fix is named, and nothing claims it was imported.
    expect(log).toContain('"file":"two.json"');
    expect(log).not.toContain("first_start_dashboard_imported");
    // The database's reason, without the statement's parameters.
    const failure = logLines.find((l) => l.includes("admin_bootstrap_failed"));
    expect(failure).toContain("invalid byte sequence");
    expect(failure).not.toContain("params:");
    expect(log).not.toContain(PASSWORD);
  });

  it("commits nothing until the last dashboard is in, so a process that dies leaves nothing", async () => {
    // The dashboard insert waits for a lock this test holds.
    await sql.unsafe(`
      CREATE FUNCTION hold() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(42); RETURN NEW; END $$;
      CREATE TRIGGER hold BEFORE INSERT ON "dashboard"
        FOR EACH ROW EXECUTE FUNCTION hold();`);
    const holder = await sql.reserve();
    try {
      await holder`SELECT pg_advisory_lock(42)`;
      const running = start(vars());
      await vi.waitFor(
        async () => {
          const waiting = await sql`
            SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
          expect(waiting).toHaveLength(1);
        },
        { timeout: 30_000 },
      );
      // The admin and the connection are inserted by now, and nobody else sees
      // them: a killed process ends its session, and PostgreSQL rolls back.
      expect(await counts()).toEqual(NOTHING);
      await holder`SELECT pg_advisory_unlock(42)`;
      await running;
      expect(await counts()).toEqual({
        users: 1,
        connections: 1,
        dashboards: 2,
      });
    } finally {
      holder.release();
      await sql.unsafe(
        `DROP TRIGGER hold ON "dashboard"; DROP FUNCTION hold();`,
      );
    }
  });

  it("creates one of each when two servers start at once", async () => {
    await Promise.all([start(vars()), start(vars())]);

    expect(await counts()).toEqual({
      users: 1,
      connections: 1,
      dashboards: 2,
    });
  });

  it("makes the dashboards public when asked to", async () => {
    await start({ ...vars(), BOOTSTRAP_DASHBOARDS_PUBLIC: "true" });

    const boards = await sql`SELECT "isPublic" FROM "dashboard"`;
    expect(boards.map((b) => b.isPublic)).toEqual([true, true]);
  });
});
