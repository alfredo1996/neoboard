// Plain JavaScript so the repo's `scripts/db-migrate.mjs` can run it with bare node,
// outside the Next build: `neoboard db migrate` and the server's boot migration
// share one migrator, one lock and one error text (#2019).
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

/**
 * Application-wide advisory lock key for schema migrations. Concurrent
 * replicas booting at the same time serialize here: the first runs the
 * migrations, the rest wait and then no-op (drizzle skips applied entries).
 */
export const MIGRATION_LOCK_ID = 772002001;

/**
 * Without this, postgres.js console.logs every notice as a multi-line object,
 * in the middle of the JSON log (#2058). A NOTICE here comes from idempotent
 * DDL ("does not exist, skipping") and tells an operator nothing, so it is
 * dropped; a WARNING still reaches stderr, as one line.
 *
 * @param {{ severity: string; message: string }} notice
 */
function onnotice(notice) {
  if (notice.severity === "WARNING") {
    process.stderr.write(`migration warning: ${notice.message}\n`);
  }
}

/**
 * Rows in drizzle's bookkeeping table; 0 before the first migration creates it.
 *
 * @param {import("postgres").Sql} client
 */
async function countMigrations(client) {
  const [found] =
    await client`select to_regclass('drizzle.__drizzle_migrations') as t`;
  if (!found?.t) return 0;
  const [row] =
    await client`select count(*)::int as n from drizzle.__drizzle_migrations`;
  return row.n;
}

/**
 * Apply pending schema migrations using drizzle's programmatic migrator,
 * serialized across replicas via a Postgres advisory lock.
 *
 * `lockTimeoutMs` bounds the wait for the lock, and only that wait: the
 * migration's own statements keep Postgres's default. A booting replica
 * passes none and waits for the one that migrates; `neoboard db migrate`
 * passes one, so a session stuck holding the lock fails it with
 * "lock timeout" instead of hanging it (#2019).
 *
 * @param {string} url
 * @param {string} migrationsFolder
 * @param {{ lockTimeoutMs?: number }} [options]
 * Resolves with how many migrations this run applied and how many the
 * database has now (#2565): drizzle's migrate() returns nothing, so the count
 * is read from its bookkeeping table, inside the lock, before and after.
 *
 * @returns {Promise<{ applied: number, total: number }>}
 */
export async function migrateWithLock(url, migrationsFolder, options = {}) {
  const { lockTimeoutMs } = options;
  const client = postgres(url, { max: 1, onnotice });
  try {
    if (lockTimeoutMs) {
      await client`select set_config('lock_timeout', ${String(lockTimeoutMs)}, false)`;
    }
    await client`select pg_advisory_lock(${MIGRATION_LOCK_ID})`;
    if (lockTimeoutMs) {
      // Back to what the role or database sets, not 0, which would lift that
      // limit for every migration statement.
      await client`reset lock_timeout`;
    }
    try {
      const before = await countMigrations(client);
      await migrate(drizzle(client), { migrationsFolder });
      const total = await countMigrations(client);
      return { applied: total - before, total };
    } finally {
      await client`select pg_advisory_unlock(${MIGRATION_LOCK_ID})`;
    }
  } finally {
    await client.end();
  }
}

/**
 * What an operator needs from a failed migration. drizzle wraps the
 * database's error, so its own message names only the statement; the reason,
 * a migration's RAISE text included, is on `cause` (#2001).
 *
 * @param {unknown} err
 * @returns {string}
 */
export function describeMigrationError(err) {
  if (!(err instanceof Error)) return String(err);
  const cause =
    /** @type {{ message?: string; detail?: string } | undefined} */ (
      err.cause
    );
  // drizzle's error writes the statement's parameters into its message (#2862).
  const { query, params } =
    /** @type {{ query?: unknown; params?: unknown }} */ (err);
  const message =
    typeof query === "string" && Array.isArray(params)
      ? `Failed query: ${query}`
      : err.message;
  return [message, cause?.message, cause?.detail].filter(Boolean).join("\n  ");
}
