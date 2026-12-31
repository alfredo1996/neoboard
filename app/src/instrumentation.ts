/**
 * Next.js instrumentation hook — runs once on cold start before any request.
 * Used to bootstrap the first admin user when the database is empty.
 *
 * Configure via environment variables:
 *   BOOTSTRAP_ADMIN_EMAIL    — email of the initial admin user
 *   BOOTSTRAP_ADMIN_PASSWORD — password (min 6 chars) of the initial admin user
 *
 * If either var is absent the bootstrap step is skipped; the
 * BOOTSTRAP_CONNECTION_* and BOOTSTRAP_DASHBOARDS_* variables
 * (lib/auth/first-start.ts) need both, and say so in the log.
 * Once any user exists in the database the function is permanently a no-op.
 */

import type { Logger } from "pino";

/**
 * Load the admin-set runtime settings (#2416) and refresh them every 30 s so
 * other replicas follow a change. Before the first load, env and defaults
 * apply; a failure is logged and boot goes on.
 */
async function startSettings(logger: Pick<Logger, "warn" | "error">) {
  try {
    const { startSettingsRefresh } = await import("@/lib/settings/store");
    await startSettingsRefresh((err) =>
      logger.warn({ err }, "settings_refresh_failed"),
    );
  } catch (err) {
    logger.error(
      { event: "settings_start_failed", err },
      "settings_start_failed",
    );
  }
}

/**
 * Bootstrap the first admin user when the database is empty, with the first
 * connection and dashboards when the env asks (#2692).
 */
async function bootstrapAdminStep(authLogger: Pick<Logger, "warn" | "error">) {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL;
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;

  if (!email || !password) {
    // A connection belongs to the admin, so without one there is no owner.
    const { firstStartVariables } =
      await import("@/lib/auth/first-start-variables");
    const variables = firstStartVariables();
    if (variables.length > 0) {
      authLogger.warn(
        { event: "first_start_needs_admin_variables", variables },
        "first_start_needs_admin_variables",
      );
    }
    return;
  }

  try {
    // Inside the `try`: loading it opens the database module.
    const { bootstrapFirstStart } = await import("@/lib/auth/first-start");
    await bootstrapFirstStart({ email, password });
  } catch (err) {
    // Log but never crash the server — a missing DB at startup is recoverable.
    // The database's reason, not drizzle's wrapper: its message lists the
    // statement's parameters, a password hash or a dashboard among them.
    authLogger.error(
      {
        event: "admin_bootstrap_failed",
        err: (err as Error).cause ?? err,
      },
      "admin_bootstrap_failed",
    );
  }
}

export async function register() {
  // Only run in the Node.js runtime (not in the Edge runtime)
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Fail fast on missing/invalid required env vars (ENCRYPTION_KEY,
  // NEXTAUTH_SECRET, DATABASE_URL). Previously these only surfaced at
  // request time as cryptic decryption / JWT errors. Escape hatch:
  // SKIP_ENV_VALIDATION=1 for one-off scripts and build pipelines.
  if (process.env.SKIP_ENV_VALIDATION !== "1") {
    const { validateEnvConfig } = await import("@/lib/env-config");
    const result = validateEnvConfig();
    if (result.status === "error") {
      // Write to stderr directly — the structured logger may not be
      // configured yet, and we want this to be the first thing operators
      // see when the container fails to start.
      process.stderr.write(
        "\n✗ NeoBoard cannot start — required environment variables are missing or invalid:\n\n",
      );
      for (const issue of result.errors) {
        process.stderr.write(`  • ${issue.message}\n`);
      }
      process.stderr.write(
        "\nFix the values above (see app/.env.example) and restart.\n" +
          "To bypass for build/migration scripts: SKIP_ENV_VALIDATION=1\n\n",
      );
      process.exit(1);
    }
  }

  // Apply pending schema migrations before anything touches the database
  // (admin bootstrap below needs the tables to exist). Opt-in via
  // MIGRATE_ON_START — set by the production Docker image, which has no
  // other way to migrate. A failed migration must not serve traffic.
  const { logger, authLogger } = await import("@/lib/logger");
  {
    const { shouldMigrateOnBoot, migrateOnBoot } =
      await import("@/lib/db/migrate-on-boot");
    const { describeMigrationError } = await import("@/lib/db/migrate.mjs");
    if (shouldMigrateOnBoot()) {
      try {
        const { applied, total } = await migrateOnBoot();
        logger.info(
          { event: "migrations_applied", applied, total },
          "migrations_applied",
        );
      } catch (err) {
        process.stderr.write(
          `\n✗ NeoBoard cannot start — database migration failed:\n\n  ${describeMigrationError(
            err,
          )}\n\nFix the database (see logs above) and restart. To boot without\nmigrating (emergency debugging only): MIGRATE_ON_START=0\n\n`,
        );
        process.exit(1);
      }
    }
  }

  await startSettings(logger);

  // Register built-in query middleware (audit logging, etc.) before any
  // query route has a chance to run. Runs once per cold start.
  try {
    const { bootstrapQueryMiddleware } =
      await import("@/lib/query/middleware/bootstrap");
    bootstrapQueryMiddleware();
  } catch (err) {
    logger.error(
      { event: "query_middleware_bootstrap_failed", err },
      "query_middleware_bootstrap_failed",
    );
  }

  // Start the periodic scheduler metrics emitter. Idle schedulers are
  // skipped so there's no log spam when the server is quiet.
  try {
    const { startSchedulerMetricsEmitter } =
      await import("@/lib/query/scheduler-metrics");
    startSchedulerMetricsEmitter();
  } catch (err) {
    logger.error(
      { event: "scheduler_metrics_start_failed", err },
      "scheduler_metrics_start_failed",
    );
  }

  // Dev-only: warn about seeded connections that reference unreachable hosts.
  // Fire-and-forget; startup never waits on DNS. Common cause: seed ran inside
  // the docker-app container (where the seed's host variables resolved to
  // container names) and the dev server later runs on the host where those
  // names don't resolve. #899
  if (process.env.NODE_ENV === "development") {
    void (async () => {
      try {
        const { verifyConnectionHosts } =
          await import("@/lib/dev/verify-connection-hosts");
        await verifyConnectionHosts();
      } catch {
        // Never let the check crash startup.
      }
    })();
  }

  await bootstrapAdminStep(authLogger);
}
