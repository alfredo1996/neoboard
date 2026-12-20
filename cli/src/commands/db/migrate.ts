import { existsSync, readFileSync } from "node:fs";
import { parse as parseEnv } from "dotenv";
import { run, ExecError } from "../../lib/exec.js";
import { paths, readProjectConfig, getMode } from "../../lib/config.js";
import { dockerDatabaseUrl } from "../../lib/docker-env.js";
import {
  info,
  success,
  warn,
  error as logError,
  createSpinner,
} from "../../lib/output.js";

/**
 * Resolve the DATABASE_URL for migrations.
 * Docker mode: the process env, else the configured port. `.env.local` is not
 * read: it keeps the port setup wrote, and goes stale when the port moves
 * (#2598). Local mode: 1) .env.local  2) built from neoboard.config.json.
 */
function resolveDatabaseUrl(): string {
  if (getMode() === "docker") return dockerDatabaseUrl(readProjectConfig());
  // Check .env.local first — user may have a custom DB host. dotenv.parse
  // handles quoted values, so no manual quote-stripping is needed.
  if (existsSync(paths.envFile)) {
    const url = parseEnv(readFileSync(paths.envFile, "utf-8")).DATABASE_URL;
    if (url) return url;
  }
  // Fallback: build from config (assumes DB is on localhost via Docker port mapping)
  const config = readProjectConfig();
  const user = encodeURIComponent(config.postgres.user);
  const pass = encodeURIComponent(config.postgres.password);
  const db = encodeURIComponent(config.postgres.database);
  return `postgresql://${user}:${pass}@localhost:${config.ports.postgres}/${db}`;
}

interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

interface Journal {
  version: string;
  entries: JournalEntry[];
}

function readJournal(): Journal | null {
  if (!existsSync(paths.journalPath)) return null;
  try {
    return JSON.parse(readFileSync(paths.journalPath, "utf-8"));
  } catch {
    return null;
  }
}

export function showMigrationStatus(): void {
  const journal = readJournal();
  if (!journal) {
    warn("No migration journal found.");
    return;
  }

  info(`Migrations: ${journal.entries.length} available`);
  for (const entry of journal.entries) {
    const date = new Date(entry.when).toISOString().slice(0, 10);
    info(`  ${entry.idx}: ${entry.tag} (${date})`);
  }
}

export function showDryRun(): void {
  const journal = readJournal();
  if (!journal) {
    warn("No migration journal found.");
    return;
  }
  info(`Would apply ${journal.entries.length} migration(s):`);
  for (const entry of journal.entries) {
    info(`  - ${entry.tag}`);
  }
}

/**
 * Applies pending migrations. Returns true on success (or for the
 * informational --status / --dry-run modes), false when a migration fails —
 * so callers like `runStart`/`runDbReset` can abort instead of seeding against
 * a schema-less database and reporting a false "ready". (#MEDIUM)
 */
export async function runDbMigrate(opts: {
  status?: boolean;
  to?: string;
  dryRun?: boolean;
}): Promise<boolean> {
  if (opts.status) {
    showMigrationStatus();
    return true;
  }

  if (opts.dryRun) {
    showDryRun();
    return true;
  }

  info("Tip: Run 'neoboard db dump' to backup before migrating");

  if (opts.to) {
    warn(
      `--to ${opts.to}: every pending migration is applied. Version validation is not yet supported.`,
    );
  }

  const spinner = createSpinner("Running migrations...");
  spinner.start();

  // Which URL, and why per mode: see the `resolveDatabaseUrl` docblock.
  const dbUrl = resolveDatabaseUrl();
  // The app's own migrator, the one the server runs at boot: same advisory
  // lock, and it prints the database's error, where the drizzle-kit binary
  // exited 1 with nothing on stderr (#2019).
  let summary: string;
  try {
    summary = run("node scripts/db-migrate.mjs", {
      cwd: paths.root,
      env: { ...process.env, DATABASE_URL: dbUrl },
    });
  } catch (err) {
    spinner.fail("Migration failed");
    reportMigrateFailure(err);
    process.exitCode = 1;
    return false;
  }

  // The migrator prints one line: how many it applied, or that none were due.
  // On stdout (success), not in the spinner: ora writes to stderr, and a pipe
  // or a log file would lose it.
  // Neutral: the line below says whether any were applied.
  spinner.succeed("Migration check complete");
  success(summary || "Database is up to date");
  return true;
}

type MigrateErrorKind = "connection" | "lock" | "data" | "schema" | "unknown";

/**
 * Classify a migration failure by inspecting the text the migrator printed.
 * Kept simple on purpose — the goal is to point the user at the right
 * troubleshooting bucket, not to be exhaustive.
 */
export function classifyMigrateError(stderr: string): MigrateErrorKind {
  const s = stderr.toLowerCase();
  if (
    s.includes("econnrefused") ||
    s.includes("connection refused") ||
    s.includes("password authentication failed") ||
    s.includes("no pg_hba.conf entry") ||
    s.includes("getaddrinfo") ||
    s.includes("connect etimedout") ||
    s.includes("self signed certificate") ||
    s.includes("ssl")
  ) {
    return "connection";
  }
  if (
    s.includes("advisory lock") ||
    s.includes("could not obtain lock") ||
    s.includes("lock timeout") ||
    s.includes("deadlock detected")
  ) {
    return "lock";
  }
  // A constraint the stored rows break is not drift, and `db reset` would
  // delete the rows to get past it (#2019).
  if (s.includes("violates") || s.includes("duplicate key")) {
    return "data";
  }
  if (
    s.includes("already exists") ||
    s.includes("does not exist") ||
    s.includes("syntax error")
  ) {
    return "schema";
  }
  return "unknown";
}

/**
 * Strip credential-bearing patterns from stderr before surfacing it to the
 * user (CLI output is commonly pasted into issues / shared logs).
 * Covers postgres DSNs and `password=...` / `access_token=...` query patterns.
 */
export function redactSensitiveDetails(text: string): string {
  return text
    .replace(/(postgres(?:ql)?:\/\/[^:\s]+:)([^@\s]+)(@)/gi, "$1***$3")
    .replace(/(\b(?:password|access_token)\s*=\s*)(\S+)/gi, "$1***");
}

function extractStderr(err: unknown): string {
  if (err instanceof ExecError) return err.stderr;
  if (err instanceof Error) return err.message;
  return String(err);
}

function reportMigrateFailure(err: unknown): void {
  const stderr = extractStderr(err);
  const kind = classifyMigrateError(stderr);

  switch (kind) {
    case "connection":
      logError("Database connection problem detected.");
      logError("  • Confirm DATABASE_URL points at a reachable server.");
      logError(
        "  • If using Docker: `docker compose ps` — is postgres running and healthy?",
      );
      logError(
        "  • If using `neoboard start`: wait a few seconds for the DB to finish booting, then retry.",
      );
      logError(
        "  • Check credentials in .env.local match neoboard.config.json.",
      );
      break;
    case "lock":
      logError("Migration is blocked by another process holding the lock.");
      logError(
        "  • Another `neoboard db migrate` may be running — wait for it to finish.",
      );
      logError(
        "  • If nothing else is running, an earlier crash may have left a stale lock; restart postgres or contact your DBA.",
      );
      break;
    case "data":
      logError("The data already stored breaks a rule this migration adds.");
      logError(
        "  • The migration runs in one transaction, so nothing was applied.",
      );
      logError(
        "  • Fix the rows named below, then run `neoboard db migrate` again.",
      );
      break;
    case "schema":
      logError("Schema conflict: the migration cannot apply cleanly.");
      logError(
        "  • NeoBoard migrations are forward-only — manual schema edits cause drift.",
      );
      logError(
        "  • Pre-launch only: `neoboard db reset` wipes data and re-applies all migrations.",
      );
      logError(
        "  • Production: revert manual changes, or write a new migration that reconciles the drift.",
      );
      break;
    case "unknown":
      logError("Migration failed. The database's error is below:");
      logError(
        "  • A migration that stops an upgrade says why, and what to fix, in its last line.",
      );
      break;
  }

  // Always surface the underlying message so users have something to grep / paste in issues.
  if (stderr.trim()) {
    logError("");
    logError("Underlying error:");
    logError(redactSensitiveDetails(stderr.trim()));
  }
}
