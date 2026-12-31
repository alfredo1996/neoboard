import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  MIGRATION_LOCK_ID,
  describeMigrationError,
  migrateWithLock,
} from "../migrate.mjs";
import { DrizzleQueryError } from "drizzle-orm/errors";

const MIGRATIONS_FOLDER = path.resolve(
  __dirname,
  "../../../../drizzle/migrations",
);

const journal = JSON.parse(
  readFileSync(path.join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
) as { entries: Array<{ tag: string }> };

/**
 * A migrations folder holding only the first `count` journal entries, so an
 * upgrade test can bring a database to an older version through the migrator
 * itself and have it recorded as applied. Applying the SQL raw would leave
 * drizzle's bookkeeping empty and the later migrate() would start again from
 * 0000.
 */
function migrationsThrough(count: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "nb-migrations-"));
  mkdirSync(path.join(dir, "meta"));
  const entries = journal.entries.slice(0, count);
  for (const { tag } of entries) {
    copyFileSync(
      path.join(MIGRATIONS_FOLDER, `${tag}.sql`),
      path.join(dir, `${tag}.sql`),
    );
  }
  writeFileSync(
    path.join(dir, "meta/_journal.json"),
    JSON.stringify({ ...journal, entries }),
  );
  return dir;
}

describe("describeMigrationError", () => {
  it("keeps a failed statement and its reason, not its parameters (#2862)", () => {
    const text = describeMigrationError(
      new DrizzleQueryError(
        "insert into m values($1)",
        ["zq9-planted"],
        new Error("zq cause"),
      ),
    );
    expect(text).toBe("Failed query: insert into m values($1)\n  zq cause");
  });
});

/**
 * Integration test: verifies that running all Drizzle migrations twice
 * on the same database produces no errors (idempotency).
 *
 * Requires Docker to be running.
 */
describe("Database migrations", () => {
  let container: StartedPostgreSqlContainer;
  let connectionString: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    connectionString = container.getConnectionUri();
  }, 60_000);

  afterAll(async () => {
    if (container) {
      await container.stop();
    }
  });

  function urlOf(name: string) {
    return `postgres://${container.getUsername()}:${container.getPassword()}@${container.getHost()}:${container.getPort()}/${name}`;
  }

  /** A new, empty database on the container, for a test that upgrades in place. */
  async function emptyDatabase(name: string) {
    const admin = postgres(connectionString, { max: 1 });
    await admin`CREATE DATABASE ${admin(name)}`;
    await admin.end();
    return postgres(urlOf(name), { max: 1 });
  }

  it("should run all migrations on a fresh database", async () => {
    const client = postgres(connectionString, { max: 1 });
    const db = drizzle(client);

    await expect(
      migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    ).resolves.not.toThrow();

    await client.end();
  }, 30_000);

  it("should run all migrations a second time without errors (idempotency)", async () => {
    // Runs migrate TWICE itself. It used to rely on the test above having gone
    // first, so running this case alone — or under a shuffled order — silently
    // tested the fresh-database path instead of idempotency (#1630).
    const client = postgres(connectionString, { max: 1 });
    const db = drizzle(client);

    await expect(
      migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    ).resolves.not.toThrow();
    await expect(
      migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    ).resolves.not.toThrow();

    await client.end();
  }, 60_000);

  it("should produce the expected schema after migrations", async () => {
    const client = postgres(connectionString, { max: 1 });
    // Migrate here rather than depending on an earlier test — migrations are
    // idempotent, so this is cheap and makes the case order-independent.
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    const tables = await client`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name
    `;

    const tableNames = tables.map((r) => r.table_name);

    // Core tables created by migrations
    expect(tableNames).toContain("user");
    expect(tableNames).toContain("account");
    expect(tableNames).toContain("session");
    expect(tableNames).toContain("connection");
    expect(tableNames).toContain("dashboard");
    expect(tableNames).toContain("dashboard_share");
    expect(tableNames).toContain("widget_template");

    await client.end();
  }, 60_000);

  it("gives every tenant-scoped table a NOT NULL, indexed tenant_id", async () => {
    // Multi-tenancy is the repo's highest-consequence invariant and it was
    // guarded only by a source-text scan (tenant-scope.test.ts). Nothing
    // asserted the column exists in the schema at all, let alone that it
    // cannot be null or that filtering on it is indexed (#1630).
    const client = postgres(connectionString, { max: 1 });
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    const TENANT_TABLES = [
      "user",
      "connection",
      "dashboard",
      "dashboard_share",
      "widget_template",
      "api_key",
      "sso_provider",
      "audit_log",
      "revoked_session",
      "ontology_term",
      "ontology_concept",
      "ontology_concept_side",
      "settings",
      "model_provider",
      "mcp_tool",
    ];

    const columns = await client`
      SELECT table_name, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id'
    `;
    const byTable = new Map(
      columns.map((r) => [r.table_name as string, r.is_nullable as string]),
    );

    for (const table of TENANT_TABLES) {
      expect(byTable.has(table), `${table} has no tenant_id column`).toBe(true);
      expect(byTable.get(table), `${table}.tenant_id is nullable`).toBe("NO");
    }

    await client.end();
  }, 60_000);

  // ── #1646: tenant_id is indexed, and cross-tenant references are impossible ──

  const TENANT_TABLES_1646 = [
    "user",
    "connection",
    "dashboard",
    "dashboard_share",
    "widget_template",
    "api_key",
    "sso_provider",
    "audit_log",
    "revoked_session",
    "ontology_term",
    "ontology_concept",
    "ontology_concept_side",
    "settings",
    "model_provider",
    "mcp_tool",
  ];

  it("indexes tenant_id as the LEADING column on every tenant-scoped table (#1646)", async () => {
    // Every query on these tables filters by tenant_id (CLAUDE.md). Without
    // an index leading on it, each is a sequential scan whose cost grows with
    // every other tenant's data. A composite that merely *contains* tenant_id
    // after another column (user_email_tenant_unique) does not count.
    const client = postgres(connectionString, { max: 1 });
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    const rows = await client`
      SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'public'
    `;
    const leading = new Set(
      rows
        .filter((r) => /\((tenant_id)[,)]/.test(r.indexdef as string))
        .map((r) => r.tablename as string),
    );
    for (const table of TENANT_TABLES_1646) {
      expect(leading.has(table), `${table}: no index leads on tenant_id`).toBe(
        true,
      );
    }
    await client.end();
  }, 60_000);

  it("references users and dashboards by (tenant_id, id), so a row cannot point across tenants (#1646)", async () => {
    const client = postgres(connectionString, { max: 1 });
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    const cons = await client`
      SELECT conname, contype, array_length(conkey, 1) AS width
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace
    `;
    const byName = new Map(cons.map((c) => [c.conname as string, c]));
    for (const name of [
      "user_tenant_id_unique",
      "dashboard_tenant_id_unique",
      "connection_tenant_id_unique",
      "ontology_concept_tenant_id_unique",
    ]) {
      expect(byName.get(name)?.contype, `${name} missing`).toBe("u");
    }
    for (const name of [
      "connection_tenant_user_fk",
      "dashboard_tenant_user_fk",
      "dashboard_share_tenant_dashboard_fk",
      "dashboard_share_tenant_user_fk",
      "widget_template_tenant_created_by_fk",
      "api_key_tenant_user_fk",
      "ontology_term_tenant_connection_fk",
      "ontology_concept_side_tenant_concept_fk",
      "ontology_concept_side_tenant_connection_fk",
    ]) {
      const c = byName.get(name);
      expect(c?.contype, `${name} missing`).toBe("f");
      expect(Number(c?.width), `${name} is not composite`).toBe(2);
    }
    await client.end();
  }, 60_000);

  it("refuses a term that points at a connection of another tenant (#2415)", async () => {
    const client = postgres(connectionString, { max: 1 });
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await client`INSERT INTO "user" (id, email, tenant_id) VALUES ('u-x', 'x@x', 't1')`;
    await client`INSERT INTO connection (id, "userId", tenant_id, name, type, "configEncrypted")
                 VALUES ('c-x', 'u-x', 't1', 'own', 'neo4j', 'enc')`;
    await expect(
      client`INSERT INTO ontology_term (id, tenant_id, connection_id, kind, key, parent_key)
             VALUES ('ox', 't2', 'c-x', 'entity', 'Person', '')`,
    ).rejects.toMatchObject({ code: "23503" });
    await client`DELETE FROM "user" WHERE id = 'u-x' AND tenant_id = 't1'`;
    await client.end();
  }, 60_000);

  it("keeps one row per term and drops a connection's terms with it (#2415)", async () => {
    const client = postgres(connectionString, { max: 1 });
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await client`INSERT INTO "user" (id, email, tenant_id) VALUES ('u-o', 'o@x', 't1')`;
    await client`INSERT INTO connection (id, "userId", tenant_id, name, type, "configEncrypted")
                 VALUES ('c-o', 'u-o', 't1', 'own', 'neo4j', 'enc')`;
    await client`INSERT INTO ontology_term (id, tenant_id, connection_id, kind, key, parent_key)
                 VALUES ('o1', 't1', 'c-o', 'entity', 'Person', '')`;
    await expect(
      client`INSERT INTO ontology_term (id, tenant_id, connection_id, kind, key, parent_key)
             VALUES ('o2', 't1', 'c-o', 'entity', 'Person', '')`,
    ).rejects.toMatchObject({ code: "23505" });
    await client`DELETE FROM connection WHERE id = 'c-o' AND tenant_id = 't1'`;
    const left =
      await client`SELECT id FROM ontology_term WHERE connection_id = 'c-o' AND tenant_id = 't1'`;
    expect(left).toHaveLength(0);
    await client`DELETE FROM "user" WHERE id = 'u-o' AND tenant_id = 't1'`;
    await client.end();
  }, 60_000);

  it("keeps several sides of a concept on one connection, drops them with the connection, and refuses a foreign tenant (#2484)", async () => {
    const client = postgres(connectionString, { max: 1 });
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await client`INSERT INTO "user" (id, email, tenant_id) VALUES ('u-k', 'k@x', 't1')`;
    await client`INSERT INTO connection (id, "userId", tenant_id, name, type, "configEncrypted")
                 VALUES ('c-k', 'u-k', 't1', 'own', 'neo4j', 'enc')`;
    await client`INSERT INTO ontology_concept (id, tenant_id, name, parameter)
                 VALUES ('k1', 't1', 'Customer', 'customer')`;
    await client`INSERT INTO ontology_concept_side (id, tenant_id, concept_id, connection_id, entity_key, key_property_key)
                 VALUES ('s1', 't1', 'k1', 'c-k', 'customers', 'id'), ('s2', 't1', 'k1', 'c-k', 'orders', 'customer_id')`;
    await expect(
      client`INSERT INTO ontology_concept_side (id, tenant_id, concept_id, connection_id, entity_key, key_property_key)
             VALUES ('s3', 't1', 'k1', 'c-k', 'orders', 'customer_id')`,
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      client`INSERT INTO ontology_concept (id, tenant_id, name, parameter)
             VALUES ('k2', 't1', 'Other', 'customer')`,
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      client`INSERT INTO ontology_concept_side (id, tenant_id, concept_id, connection_id, entity_key, key_property_key)
             VALUES ('s4', 't2', 'k1', 'c-k', 'a', 'b')`,
    ).rejects.toMatchObject({ code: "23503" });
    await client`DELETE FROM connection WHERE id = 'c-k' AND tenant_id = 't1'`;
    const left =
      await client`SELECT id FROM ontology_concept_side WHERE tenant_id = 't1'`;
    expect(left).toHaveLength(0);
    await client`DELETE FROM ontology_concept WHERE id = 'k1' AND tenant_id = 't1'`;
    await client`DELETE FROM "user" WHERE id = 'u-k' AND tenant_id = 't1'`;
    await client.end();
  }, 60_000);

  it("rejects a connection that references a user in another tenant (#1646)", async () => {
    // The structural guarantee itself: before this, nothing but convention
    // stopped tenant A's row from pointing at tenant B's user.
    const client = postgres(connectionString, { max: 1 });
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await client`INSERT INTO "user" (id, email, tenant_id) VALUES ('u-a', 'a@x', 't1'), ('u-b', 'b@x', 't2')`;
    await expect(
      client`INSERT INTO connection (id, "userId", tenant_id, name, type, "configEncrypted")
             VALUES ('c-x', 'u-b', 't1', 'cross', 'neo4j', 'enc')`,
    ).rejects.toMatchObject({ code: "23503" });
    // Same tenant is fine.
    await client`INSERT INTO connection (id, "userId", tenant_id, name, type, "configEncrypted")
                 VALUES ('c-ok', 'u-a', 't1', 'own', 'neo4j', 'enc')`;
    await client`DELETE FROM "user" WHERE id IN ('u-a', 'u-b')`;
    await client.end();
  }, 60_000);

  it("plans a tenant-scoped dashboard list as an index scan, not a table scan (#1646)", async () => {
    // The acceptance criterion, on enough rows that the planner has a real
    // choice: 50 tenants x 100 dashboards; a tenant's list is 2% of the table.
    const client = postgres(connectionString, { max: 1 });
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await client`
      INSERT INTO "user" (id, email, tenant_id)
      SELECT 'u' || t, 'u' || t || '@x', 't' || t FROM generate_series(1, 50) t
    `;
    await client`
      INSERT INTO dashboard (id, "userId", tenant_id, name)
      SELECT 'd' || t || '-' || n, 'u' || t, 't' || t, 'dash ' || n
      FROM generate_series(1, 50) t, generate_series(1, 100) n
    `;
    await client`ANALYZE dashboard`;
    const plan = (
      await client`EXPLAIN SELECT id, name FROM dashboard WHERE tenant_id = 't7' ORDER BY id LIMIT 50`
    )
      .map((r) => r["QUERY PLAN"] as string)
      .join("\n");
    expect(plan, plan).toMatch(/Index/);
    expect(plan, plan).not.toMatch(/Seq Scan on dashboard/);
    await client`DELETE FROM "user" WHERE id LIKE 'u%'`;
    await client.end();
  }, 90_000);

  it("adds the (tenant_id, id) constraints cleanly to a populated single-tenant install (#1646)", async () => {
    // The deployment path is an EXISTING database migrating in place, not a
    // fresh one. Apply the initial migration alone into its own database,
    // populate it the way a single-tenant install looks (every row on the
    // "default" tenant), then let the migrator bring it to head: the uniques
    // and composite FKs must add over live rows, and the rows must survive.
    const client = await emptyDatabase("upgrade_1646");
    // Guards: this test must run in its own, empty database. If either fails,
    // the failure names the cause instead of "type already exists" downstream.
    expect((await client`SELECT current_database() AS db`)[0].db).toBe(
      "upgrade_1646",
    );
    expect(
      (
        await client`SELECT count(*)::int AS n FROM pg_type WHERE typname = 'connection_visibility'`
      )[0].n,
    ).toBe(0);
    // Bring the database to the INITIAL migration only.
    await migrate(drizzle(client), { migrationsFolder: migrationsThrough(1) });
    await client`INSERT INTO "user" (id, email) VALUES ('u1', 'u1@x')`;
    await client`INSERT INTO dashboard (id, "userId", name) VALUES ('d1', 'u1', 'dash')`;
    await client`INSERT INTO connection (id, "userId", name, type, "configEncrypted") VALUES ('c1', 'u1', 'conn', 'neo4j', 'enc')`;
    await client`INSERT INTO dashboard_share (id, "dashboardId", "userId", role) VALUES ('s1', 'd1', 'u1', 'viewer')`;
    await client`INSERT INTO api_key (id, "userId", key_hash, name) VALUES ('k1', 'u1', 'h1', 'key')`;

    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    const fks = await client`
      SELECT count(*)::int AS n FROM pg_constraint
      WHERE contype = 'f' AND array_length(conkey, 1) = 2 AND connamespace = 'public'::regnamespace
    `;
    expect(fks[0].n).toBe(10); // the six of #1646, ontology_term's (#2415), the concept side's two (#2484) and the tool's connection (#2419)
    for (const t of ["dashboard", "connection", "dashboard_share", "api_key"]) {
      const rows = await client.unsafe(`SELECT count(*)::int AS n FROM "${t}"`);
      expect(rows[0].n, `${t} lost rows across the upgrade`).toBe(1);
    }
    await client.end();
  }, 90_000);

  // ── #2001: emails are stored lowercased and trimmed ──

  /** Its own database, brought through 0002: the last migration before the email check. */
  async function databaseAt0002(name: string) {
    const client = await emptyDatabase(name);
    await migrate(drizzle(client), { migrationsFolder: migrationsThrough(3) });
    return client;
  }

  it("normalizes existing emails, whatever the whitespace, and refuses a mixed-case one from then on (#2001)", async () => {
    // Emails were stored as typed, so an existing "Alice@X.com" row could not
    // sign in once login lowercases its input. Postgres trim() strips only
    // spaces, while login's JS trim() also strips \t, \r and \n.
    const client = await databaseAt0002("upgrade_2001");
    await client`
      INSERT INTO "user" (id, email, tenant_id) VALUES
        ('u1', ' Alice@X.com ', 'default'),
        ('u2', ${"admin@x.com\r"}, 'default'),
        ('u3', ${"\tbob@x.com"}, 'default'),
        ('u4', 'ALICE@x.com', 't2')
    `; // u4: the same address in another tenant is not a collision.

    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    const rows = await client`SELECT email FROM "user" ORDER BY id`;
    expect(rows.map((r) => r.email)).toEqual([
      "alice@x.com",
      "admin@x.com",
      "bob@x.com",
      "alice@x.com",
    ]);
    await expect(
      client`INSERT INTO "user" (id, email) VALUES ('u5', 'Bob@x.com')`,
    ).rejects.toMatchObject({
      code: "23514",
      constraint_name: "user_email_normalized",
    });

    // Idempotent as SQL, not only because the migrator skips applied entries:
    // run 0003's statements again by hand, in one transaction as the migrator
    // does (LOCK TABLE refuses to run outside one).
    const { tag } = journal.entries[3];
    expect(tag).toMatch(/^0003_/);
    const statements = readFileSync(
      path.join(MIGRATIONS_FOLDER, `${tag}.sql`),
      "utf8",
    ).split("--> statement-breakpoint");
    await client.begin(async (tx) => {
      for (const statement of statements) await tx.unsafe(statement);
    });
    await expect(
      migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER }),
    ).resolves.not.toThrow();
    await client.end();
  }, 90_000);

  it("refuses an email with a tab around it, which login could never match (#2001)", async () => {
    const client = await emptyDatabase("check_2001");
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await expect(
      client`INSERT INTO "user" (id, email) VALUES ('u1', ${"\talice@x.com"})`,
    ).rejects.toMatchObject({
      code: "23514",
      constraint_name: "user_email_normalized",
    });
    await client.end();
  }, 90_000);

  it("stops the upgrade on case variants in one tenant, naming them, and leaves the database at 0002 (#2001)", async () => {
    // Lowercasing would merge two accounts; that needs a person, not a pick.
    const client = await databaseAt0002("collision_2001");
    await client`INSERT INTO "user" (id, email) VALUES ('u1', 'Alice@X.com'), ('u2', 'alice@x.com')`;

    const error = await migrate(drizzle(client), {
      migrationsFolder: MIGRATIONS_FOLDER,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    // drizzle wraps the statement error; the RAISE text is on `cause`.
    const { message, cause } = error as Error;
    const text = `${message}\n${(cause as Error | undefined)?.message}`;
    expect(text).toContain("Alice@X.com");
    expect(text).toContain("alice@x.com");
    expect(text).toContain("default");
    // `neoboard db migrate` files an error containing any of these under
    // "schema" and advises a reset, which would destroy the rows to merge.
    for (const word of [
      "already exists",
      "does not exist",
      "syntax error",
      "violates",
      "constraint",
    ]) {
      expect(text.toLowerCase()).not.toContain(word);
    }

    const rows = await client`SELECT email FROM "user" ORDER BY id`;
    expect(rows.map((r) => r.email)).toEqual(["Alice@X.com", "alice@x.com"]);
    const [{ n }] =
      await client`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
    expect(n).toBe(3);
    expect(
      await client`SELECT 1 FROM pg_constraint WHERE conname = 'user_email_normalized'`,
    ).toHaveLength(0);
    await client.end();
  }, 90_000);

  // #2565: a run that migrates must be able to say what it did.
  it("migrateWithLock reports how many migrations it applied (#2565)", async () => {
    const client = await emptyDatabase("count_2565");
    const url = urlOf("count_2565");
    const all = journal.entries.length;

    await migrateWithLock(url, migrationsThrough(all - 2));
    await expect(migrateWithLock(url, MIGRATIONS_FOLDER)).resolves.toEqual({
      applied: 2,
      total: all,
    });
    await expect(migrateWithLock(url, MIGRATIONS_FOLDER)).resolves.toEqual({
      applied: 0,
      total: all,
    });
    await client.end();
  }, 90_000);

  it("migrateWithLock counts a fresh database from zero (#2565)", async () => {
    const client = await emptyDatabase("count_fresh_2565");
    await expect(
      migrateWithLock(urlOf("count_fresh_2565"), MIGRATIONS_FOLDER),
    ).resolves.toEqual({
      applied: journal.entries.length,
      total: journal.entries.length,
    });
    await client.end();
  }, 90_000);

  // `neoboard db migrate` runs this script (#2019). The drizzle-kit binary it
  // ran before exited 1 with nothing on stderr, so the CLI had no text to show.
  describe("scripts/db-migrate.mjs (#2019)", () => {
    const ROOT = path.resolve(__dirname, "../../../../..");

    function runScript(name: string, env: Record<string, string> = {}) {
      return new Promise<{
        status: number | null;
        stdout: string;
        stderr: string;
      }>((resolve) => {
        const child = spawn(
          process.execPath,
          [path.join(ROOT, "scripts/db-migrate.mjs")],
          {
            // Not the root or the app dir: the script finds its migrations.
            cwd: tmpdir(),
            env: { ...process.env, DATABASE_URL: urlOf(name), ...env },
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
    }

    it("applies every migration and exits 0", async () => {
      const client = await emptyDatabase("script_fresh_2019");

      const { status, stdout, stderr } = await runScript("script_fresh_2019");

      // The fresh run meets `DROP CONSTRAINT IF EXISTS` and its NOTICE, which
      // postgres.js printed to stdout as a raw object (#2058).
      const all = journal.entries.length;
      expect(stdout).toBe(`Applied ${all} migrations (${all} in total).\n`);
      expect(stderr).toBe("");
      expect(status).toBe(0);
      const [{ n }] =
        await client`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
      expect(n).toBe(journal.entries.length);
      await client.end();
    }, 90_000);

    // The CLI now takes the boot migrator's lock, which drizzle-kit never did:
    // a session stuck holding it must not hang the command with no output.
    it("gives up on a lock another session holds, saying it is a lock timeout", async () => {
      const client = await emptyDatabase("script_lock_2019");
      await client`select pg_advisory_lock(${MIGRATION_LOCK_ID})`;

      const { status, stderr } = await runScript("script_lock_2019", {
        MIGRATION_LOCK_TIMEOUT_MS: "500",
      });

      expect(status).toBe(1);
      expect(stderr).toContain("lock timeout");
      await client.end();
    }, 90_000);

    it("exits 1 and prints a migration's own RAISE text", async () => {
      const client = await databaseAt0002("script_raise_2019");
      await client`INSERT INTO "user" (id, email) VALUES ('u1', 'Alice@X.com'), ('u2', 'alice@x.com')`;
      await client.end();

      const { status, stderr } = await runScript("script_raise_2019");

      expect(status).toBe(1);
      expect(stderr).toContain("Upgrade stopped (#2001)");
      expect(stderr).toContain("Alice@X.com");
    }, 90_000);
  });

  // ── #2259: one share per (tenant, dashboard, user) ──

  it("dedupes existing shares keeping the newest, then refuses a duplicate, and re-runs as SQL (#2259)", async () => {
    const client = await emptyDatabase("upgrade_2259");
    await migrate(drizzle(client), { migrationsFolder: migrationsThrough(5) });
    await client`INSERT INTO "user" (id, email) VALUES ('u1', 'u1@x'), ('u2', 'u2@x'), ('u3', 'u3@x'), ('u4', 'u4@x')`;
    await client`INSERT INTO dashboard (id, "userId", name) VALUES ('d1', 'u1', 'dash')`;
    await client`
      INSERT INTO dashboard_share (id, "dashboardId", "userId", role, "createdAt") VALUES
        ('old', 'd1', 'u2', 'viewer', '2026-01-01'),
        ('new', 'd1', 'u2', 'editor', '2026-02-01'),
        ('dated', 'd1', 'u3', 'viewer', '2026-01-01'),
        ('nulled', 'd1', 'u3', 'editor', NULL),
        ('tie-a', 'd1', 'u4', 'viewer', '2026-03-01'),
        ('tie-b', 'd1', 'u4', 'editor', '2026-03-01')`;

    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    const rows = await client`SELECT id, role FROM dashboard_share ORDER BY id`;
    // newest wins; a NULL createdAt counts as oldest; a tie keeps the higher id
    expect(rows.map((r) => [r.id, r.role])).toEqual([
      ["dated", "viewer"],
      ["new", "editor"],
      ["tie-b", "editor"],
    ]);
    await expect(
      client`INSERT INTO dashboard_share (id, "dashboardId", "userId", role) VALUES ('dup', 'd1', 'u2', 'viewer')`,
    ).rejects.toMatchObject({
      code: "23505",
      constraint_name: "dashboard_share_tenant_dashboard_user_unique",
    });

    const { tag } = journal.entries[5];
    expect(tag).toMatch(/^0005_/);
    const statements = readFileSync(
      path.join(MIGRATIONS_FOLDER, `${tag}.sql`),
      "utf8",
    ).split("--> statement-breakpoint");
    await client.begin(async (tx) => {
      for (const statement of statements) await tx.unsafe(statement);
    });
    await client.end();
  }, 90_000);

  it("removes the old pageSize: 10 from saved table widgets and templates, keeps chosen sizes, and re-runs as SQL (#2356)", async () => {
    const client = await emptyDatabase("upgrade_2356");
    await migrate(drizzle(client), { migrationsFolder: migrationsThrough(7) });
    const widget = (id: string, chartType: string, pageSize: number) => ({
      id,
      chartType,
      connectionId: "c",
      query: "",
      settings: { chartOptions: { pageSize, enablePagination: true } },
    });
    const layout = {
      version: 2,
      pages: [
        {
          id: "p1",
          title: "P1",
          widgets: [
            widget("t10", "table", 10),
            widget("t8", "table", 8),
            widget("bar10", "bar", 10),
          ],
          gridLayout: [],
        },
        { id: "p2", title: "P2", widgets: [widget("t10b", "table", 10)] },
      ],
    };
    await client`INSERT INTO "user" (id, email) VALUES ('u1', 'u1@x')`;
    await client`INSERT INTO dashboard (id, "userId", name, "layoutJson") VALUES ('d1', 'u1', 'dash', ${JSON.stringify(layout)}::jsonb)`;
    await client`INSERT INTO widget_template (id, name, "chartType", "createdBy", settings) VALUES
      ('tpl10', 'a', 'table', 'u1', ${JSON.stringify({ chartOptions: { pageSize: 10, x: 1 } })}::jsonb),
      ('tpl8', 'b', 'table', 'u1', ${JSON.stringify({ chartOptions: { pageSize: 8 } })}::jsonb),
      ('tplbar', 'c', 'bar', 'u1', ${JSON.stringify({ chartOptions: { pageSize: 10 } })}::jsonb)`;

    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    const check = async () => {
      const [d] =
        await client`SELECT "layoutJson" AS l FROM dashboard WHERE id = 'd1'`;
      const opts = (pi: number, wi: number) =>
        d.l.pages[pi].widgets[wi].settings.chartOptions;
      expect(opts(0, 0)).toEqual({ enablePagination: true });
      expect(opts(0, 1)).toEqual({ pageSize: 8, enablePagination: true });
      expect(opts(0, 2)).toEqual({ pageSize: 10, enablePagination: true });
      expect(opts(1, 0)).toEqual({ enablePagination: true });
      expect(d.l.pages[0].gridLayout).toEqual([]);
      const t =
        await client`SELECT id, settings FROM widget_template ORDER BY id`;
      expect(t.map((r) => [r.id, r.settings.chartOptions])).toEqual([
        ["tpl10", { x: 1 }],
        ["tpl8", { pageSize: 8 }],
        ["tplbar", { pageSize: 10 }],
      ]);
    };
    await check();

    const { tag } = journal.entries[7];
    expect(tag).toMatch(/^0007_/);
    const statements = readFileSync(
      path.join(MIGRATIONS_FOLDER, `${tag}.sql`),
      "utf8",
    ).split("--> statement-breakpoint");
    await client.begin(async (tx) => {
      for (const statement of statements) await tx.unsafe(statement);
    });
    await check();
    await client.end();
  }, 90_000);

  it("re-runs the ontology migrations as SQL on a migrated database (#2534)", async () => {
    // migrate() skips what it has recorded, so a second migrate() proves
    // nothing about a statement that is not safe to repeat: 0008 dropped
    // connection_tenant_id_unique, which the composite FKs depend on (2BP01).
    const client = await emptyDatabase("replay_2534");
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    for (const tag of [
      "0008_ontology_terms",
      "0009_ontology_concepts",
      "0010_ontology_orphans",
    ]) {
      const statements = readFileSync(
        path.join(MIGRATIONS_FOLDER, `${tag}.sql`),
        "utf8",
      ).split("--> statement-breakpoint");
      await client.begin(async (tx) => {
        for (const statement of statements) await tx.unsafe(statement);
      });
    }
    // Replayed, not doubled: one unique, and the FKs still stand on it.
    const [{ n }] = await client`
      SELECT count(*)::int AS n FROM pg_constraint
      WHERE conname IN ('connection_tenant_id_unique', 'ontology_term_tenant_connection_fk')`;
    expect(n).toBe(2);
    await client.end();
  }, 90_000);

  it("gives a database already at 0009 the index and the trigger when it runs to head (#2534)", async () => {
    const client = await emptyDatabase("upgrade_2534");
    const at0009 = journal.entries.findIndex(
      (e) => e.tag === "0009_ontology_concepts",
    );
    await migrate(drizzle(client), {
      migrationsFolder: migrationsThrough(at0009 + 1),
    });
    const before = await client`SELECT count(*)::int AS n FROM pg_trigger
      WHERE tgname = 'ontology_concept_side_orphan'`;
    expect(before[0].n).toBe(0);
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    const names = (
      await client`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`
    ).map((r) => r.indexname);
    expect(names).toContain("ontology_concept_side_tenant_connection_idx");
    expect(names).not.toContain("connection_tenant_id_idx");
    const after = await client`SELECT count(*)::int AS n FROM pg_trigger
      WHERE tgname = 'ontology_concept_side_orphan'`;
    expect(after[0].n).toBe(1);
    await client.end();
  }, 90_000);

  it("indexes a side by connection once, and no longer twice by (tenant_id, id) on connection (#2534)", async () => {
    const client = await emptyDatabase("indexes_2534");
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    const rows =
      await client`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`;
    const names = rows.map((r) => r.indexname);
    expect(names).toContain("ontology_concept_side_tenant_connection_idx");
    expect(names).not.toContain("connection_tenant_id_idx");
    expect(names).toContain("connection_tenant_id_unique");
    await client.end();
  }, 60_000);

  it("deletes a concept when its last side goes, whichever way, but not while a save swaps the sides, and never touches another tenant's (#2534)", async () => {
    const client = await emptyDatabase("orphans_2534");
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await client`INSERT INTO "user" (id, email, tenant_id) VALUES ('u', 'u@x', 't1'), ('u2', 'u2@x', 't2')`;
    await client`INSERT INTO connection (id, "userId", tenant_id, name, type, "configEncrypted")
                 VALUES ('c1', 'u', 't1', 'a', 'neo4j', 'enc'), ('c2', 'u', 't1', 'b', 'neo4j', 'enc'),
                        ('ct', 'u2', 't2', 'a', 'neo4j', 'enc')`;
    await client`INSERT INTO ontology_concept (id, tenant_id, name, parameter)
                 VALUES ('k1', 't1', 'One', 'one'), ('k2', 't1', 'Two', 'two'), ('k3', 't1', 'Three', 'three'),
                        ('kt', 't2', 'One', 'one')`;
    await client`INSERT INTO ontology_concept_side (id, tenant_id, concept_id, connection_id, entity_key, key_property_key)
                 VALUES ('s1', 't1', 'k1', 'c1', 'e', 'k'), ('s2', 't1', 'k2', 'c1', 'e', 'k'),
                        ('s3', 't1', 'k2', 'c2', 'e', 'k'), ('s4', 't1', 'k3', 'c2', 'e', 'k'),
                        ('st', 't2', 'kt', 'ct', 'e', 'k')`;
    // a save: delete the sides, insert the new ones, in one transaction
    await client.begin(async (tx) => {
      await tx`DELETE FROM ontology_concept_side WHERE tenant_id = 't1' AND concept_id = 'k3'`;
      await tx`INSERT INTO ontology_concept_side (id, tenant_id, concept_id, connection_id, entity_key, key_property_key)
               VALUES ('s5', 't1', 'k3', 'c2', 'e2', 'k')`;
    });
    await client`DELETE FROM connection WHERE tenant_id = 't1' AND id = 'c1'`;
    const left =
      await client`SELECT id FROM ontology_concept WHERE tenant_id = 't1' ORDER BY id`;
    // k1 lost its only side; k2 keeps the one on c2; k3 was swapped, not emptied
    expect(left.map((r) => r.id)).toEqual(["k2", "k3"]);
    // the other tenant's concept stays, and so does it when 0010's one-off
    // cleanup of sideless concepts runs again over the whole table
    const cleanup = readFileSync(
      path.join(MIGRATIONS_FOLDER, "0010_ontology_orphans.sql"),
      "utf8",
    )
      .split("--> statement-breakpoint")
      .at(-1) as string;
    await client.unsafe(cleanup);
    const other =
      await client`SELECT id FROM ontology_concept WHERE tenant_id = 't2'`;
    expect(other.map((r) => r.id)).toEqual(["kt"]);
    await client`DELETE FROM "user" WHERE tenant_id = 't1' AND id = 'u'`;
    expect(
      await client`SELECT id FROM ontology_concept WHERE tenant_id = 't1'`,
    ).toHaveLength(0);
    expect(
      await client`SELECT id FROM ontology_concept WHERE tenant_id = 't2'`,
    ).toHaveLength(1);
    await client.end();
  }, 60_000);

  it("keeps a concept that a concurrent writer gave a side while its last side's connection was being deleted (#2534)", async () => {
    const t1 = await emptyDatabase("race_2534");
    const t2 = postgres(urlOf("race_2534"), { max: 1 });
    await migrate(drizzle(t1), { migrationsFolder: MIGRATIONS_FOLDER });
    await t1`INSERT INTO "user" (id, email, tenant_id) VALUES ('u', 'u@x', 't1'), ('u2', 'u2@x', 't2')`;
    await t1`INSERT INTO connection (id, "userId", tenant_id, name, type, "configEncrypted")
             VALUES ('x', 'u', 't1', 'a', 'neo4j', 'enc'), ('y', 'u', 't1', 'b', 'neo4j', 'enc'),
                    ('z', 'u2', 't2', 'a', 'neo4j', 'enc')`;
    await t1`INSERT INTO ontology_concept (id, tenant_id, name, parameter)
             VALUES ('c', 't1', 'C', 'c'), ('cz', 't2', 'C', 'c')`;
    await t1`INSERT INTO ontology_concept_side (id, tenant_id, concept_id, connection_id, entity_key, key_property_key)
             VALUES ('sy', 't1', 'c', 'y', 'e', 'k'), ('sz', 't2', 'cz', 'z', 'e', 'k')`;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    // T2: what an import does to an existing concept: update it, add a side on x.
    const writer = t2.begin(async (tx) => {
      await tx`UPDATE ontology_concept SET description = 'd' WHERE tenant_id = 't1' AND id = 'c'`;
      await tx`INSERT INTO ontology_concept_side (id, tenant_id, concept_id, connection_id, entity_key, key_property_key)
               VALUES ('sx', 't1', 'c', 'x', 'e', 'k')`;
      locked();
      await held;
    });
    await lockTaken;
    // T1: delete the connection holding the old side; it waits on T2's row lock.
    const deleter =
      t1`DELETE FROM connection WHERE tenant_id = 't1' AND id = 'y'`.execute();
    await new Promise((r) => setTimeout(r, 500));
    release();
    await writer;
    await deleter;
    const sides =
      await t1`SELECT id FROM ontology_concept_side WHERE tenant_id = 't1' AND concept_id = 'c'`;
    expect(sides.map((r) => r.id)).toEqual(["sx"]);
    expect(
      await t1`SELECT id FROM ontology_concept WHERE tenant_id = 't1'`,
    ).toHaveLength(1);
    await t1`DELETE FROM connection WHERE tenant_id = 't1' AND id = 'x'`;
    expect(
      await t1`SELECT id FROM ontology_concept WHERE tenant_id = 't1'`,
    ).toHaveLength(0);
    // the other tenant's concept, with its own side, is untouched
    expect(
      await t1`SELECT id FROM ontology_concept WHERE tenant_id = 't2'`,
    ).toHaveLength(1);
    await t2.end();
    await t1.end();
  }, 60_000);

  it("gives a database at 0013 the tools table and the option, and re-running the SQL changes nothing (#2419)", async () => {
    const client = await emptyDatabase("upgrade_2419");
    const at0013 = journal.entries.findIndex(
      (e) => e.tag === "0013_model_provider",
    );
    await migrate(drizzle(client), {
      migrationsFolder: migrationsThrough(at0013 + 1),
    });
    await client`INSERT INTO "user" (id, email) VALUES ('u1', 'a@b.c')`;
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    const [user] = await client`SELECT can_manage_tools FROM "user"`;
    expect(user.can_manage_tools).toBe(false);
    // The SQL itself, a second time on top of the first: no error, no change.
    const sql = readFileSync(
      path.join(MIGRATIONS_FOLDER, "0014_mcp_tools.sql"),
      "utf8",
    );
    for (const statement of sql.split("--> statement-breakpoint")) {
      await client.unsafe(statement);
    }
    const tables = await client`SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'mcp_tool'`;
    expect(tables).toHaveLength(1);
    await client.end();
  }, 60_000);
});
