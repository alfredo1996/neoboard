import { createConnection } from "node:net";
import {
  run,
  runOrNull,
  runFile,
  dockerExec as execInContainer,
} from "./exec.js";
import { paths, readProjectConfig, getMode, isStandalone } from "./config.js";
import { stageStandaloneCompose } from "./assets.js";
import { ensureDockerEnvFile } from "./docker-env.js";
import { warn } from "./output.js";
import { join } from "node:path";

export function isDockerRunning(): boolean {
  return runOrNull("docker info") !== null;
}

/**
 * Reject a Postgres identifier that isn't a bare unquoted name before it is
 * interpolated into a shell command. `config set` doesn't validate string
 * values, so a `postgres.user` like `x; rm -rf ~` would otherwise reach the
 * shell via the readiness probe. Mirrors the guards in `db reset` / `db dump`
 * at their own shell boundaries. (#MEDIUM)
 */
function assertPgIdentifier(value: string, label: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`Invalid PostgreSQL identifier for ${label}: "${value}"`);
  }
}

/**
 * The compose file a command will read. A standalone install has none on disk
 * until the binary writes them, so every caller (up, down, ps, logs, and the
 * expose-host overlay beside it) routes through here and gets them staged
 * first (#1314). A checkout has the files already.
 */
export function composeFile(full = false): string {
  if (isStandalone()) stageStandaloneCompose(paths.dockerDir);
  const name = full ? "docker-compose.full.yml" : "docker-compose.yml";
  return join(paths.dockerDir, name);
}

/**
 * Host-port bindings for compose, read from the project config on every
 * invocation (#1313).
 *
 * The configured ports already drove every readiness probe, the generated
 * DATABASE_URL and the banner URLs — but not the thing that actually binds
 * them, which was hardcoded in the compose files. So `neoboard config set
 * ports.app 4000` published on 3000, polled 4000, and reported "NeoBoard app
 * failed to start" for a stack that was up and healthy. The advertised remedy
 * for a busy port made the install worse than leaving it alone.
 *
 * Passed in the process env rather than the --env-file, for two reasons: the
 * env file is written once and never regenerated (it holds per-install
 * secrets), so a later `config set` would not reach it; and the DB-only
 * compose has no --env-file at all. Process env also outranks --env-file in
 * compose's precedence, which keeps the CI override working.
 *
 * Only the HOST side is configurable — container ports stay fixed, since
 * service-to-service URLs inside the compose network depend on them.
 */
function composeEnv(): NodeJS.ProcessEnv {
  const { ports } = readProjectConfig();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NEOBOARD_PORT_APP: String(ports.app),
    NEOBOARD_PORT_POSTGRES: String(ports.postgres),
    NEOBOARD_PORT_NEO4J_HTTP: String(ports.neo4j_http),
    NEOBOARD_PORT_NEO4J_BOLT: String(ports.neo4j_bolt),
    // Must follow the app port or auth callbacks break on a remapped install.
    NEXTAUTH_URL: `http://localhost:${ports.app}`,
    // A checkout builds its own image. NEOBOARD_IMAGE is the variable the
    // production docs tell operators to export; left to the shell it would
    // tag the dev build as that release (#1314).
    ...(isStandalone() ? {} : { NEOBOARD_IMAGE: "neoboard:local" }),
  };
  // Compose lets a shell variable beat --env-file, so in a standalone install
  // an exported NEOBOARD_IMAGE would override the recorded pin in docker/.env,
  // which only NEOBOARD_VERSION moves (#1314).
  if (isStandalone()) delete env.NEOBOARD_IMAGE;
  return env;
}

/**
 * Overlay that lets the app container reach databases on the HOST (#1346).
 *
 * Opt-in per run rather than baked into the base compose files: most installs
 * do not need it — a database in the same compose network is reached by its
 * service name, a remote one by its hostname — and it routes from the
 * container to the host's network, which is not something to enable for
 * everyone by default.
 *
 * Layered AFTER the base file: compose merges left to right, so an overlay
 * listed first would be overridden by the base and silently do nothing.
 */
function exposeHostFlag(exposeHost: boolean | undefined): string {
  return exposeHost
    ? ` -f "${join(paths.dockerDir, "docker-compose.expose-host.yml")}"`
    : "";
}

const OLD_PROJECT = "label=com.docker.compose.project=docker";
const OLD_DB_CONTAINERS = ["neoboard-postgres", "neoboard-neo4j"];
const OLD_CONTAINERS = [...OLD_DB_CONTAINERS, "neoboard-app"];
const OLD_VOLUMES = ["docker_neoboard_pgdata", "docker_neoboard_neo4jdata"];

/**
 * One-time cleanup (#2599). The stack was once Compose project `docker`, the
 * name of its folder; it is now `neoboard`. These are its old containers among
 * `names`, matched by name AND project (the label filter), so `up` does not hit
 * "name already in use" and `down` stops them too. Another stack in a folder
 * named `docker` is left alone. Best-effort: a failed listing finds nothing,
 * and the compose command that follows then reports a real conflict.
 */
function oldContainers(names: string[]): string[] {
  const found = new Set(
    (
      runOrNull(`docker ps -a --filter ${OLD_PROJECT} --format "{{.Names}}"`) ??
      ""
    ).split("\n"),
  );
  return names.filter((n) => found.has(n));
}

// Loud: a container left behind would make `down` report a stack it did not stop.
function removeContainers(names: string[]): void {
  if (names.length) run(`docker rm -f ${names.join(" ")}`);
}

// Build (checkout) or pull (standalone) first: a failure there must leave the
// running stack up, and only then are its old containers removed. Skipped when
// there is nothing to remove, so a normal `up` costs nothing extra.
function prepareThenRemove(
  base: string,
  stale: string[],
  env: NodeJS.ProcessEnv,
): void {
  if (!stale.length) return;
  run(`${base} ${isStandalone() ? "pull" : "build"}`, { cwd: paths.root, env });
  removeContainers(stale);
}

const LOST_APP =
  "The neoboard-app container from before the upgrade cannot reach the databases: run neoboard start --full to replace it.";

function containerNetworks(name: string): string[] | null {
  const out = runOrNull(
    `docker inspect ${name} --format "{{json .NetworkSettings.Networks}}"`,
  );
  try {
    return out ? Object.keys(JSON.parse(out)) : null;
  } catch {
    return null;
  }
}

/**
 * The compose files name no network, so it follows the project: the old app
 * kept on `docker_default` while the recreated databases joined the new one,
 * and its `postgres`/`neo4j` names stopped resolving (#2613). Best-effort:
 * a failure warns and never fails `start`.
 */
function reconnectOldApp(): void {
  if (!oldContainers(["neoboard-app"]).length) return;
  const network = containerNetworks("neoboard-postgres")?.[0];
  if (!network) return warn(LOST_APP);
  if (containerNetworks("neoboard-app")?.includes(network)) return;
  try {
    // argv, not a shell string: the name comes from `docker inspect`.
    runFile("docker", ["network", "connect", network, "neoboard-app"]);
  } catch {
    warn(LOST_APP);
  }
}

/**
 * Compose 5.7+ keeps a volume labelled for another project in `down -v`, and
 * the data volumes of an install made before the rename are labelled `docker`.
 */
function removeOldVolumes(): void {
  const labelled = new Set(
    (runOrNull(`docker volume ls -q --filter ${OLD_PROJECT}`) ?? "").split(
      "\n",
    ),
  );
  const stale = OLD_VOLUMES.filter((v) => labelled.has(v));
  if (stale.length) run(`docker volume rm ${stale.join(" ")}`);
}

export function composeUp(opts?: {
  full?: boolean;
  exposeHost?: boolean;
}): void {
  const file = composeFile(opts?.full);
  const overlay = exposeHostFlag(opts?.exposeHost);
  const env = composeEnv();
  // Without --full only the databases are recreated: a running app from `demo`
  // stays until the next `down` removes it, and is reconnected to the new
  // network after the `up` (#2613).
  const stale = oldContainers(opts?.full ? OLD_CONTAINERS : OLD_DB_CONTAINERS);
  // No source tree to build from: a pinned image that cannot be pulled must
  // fail, not fall back to building from the install directory (#1314).
  const buildFlag = isStandalone() ? " --no-build" : " --build";
  if (opts?.full) {
    // The full stack needs per-install secrets (#970); generated once,
    // reused forever. OS env still overrides --env-file values (CI).
    const envFile = ensureDockerEnvFile();
    prepareThenRemove(
      `docker compose -f "${file}" --env-file "${envFile}"`,
      stale,
      env,
    );
    // A standalone install has no source tree: it starts the pinned image
    // (NEOBOARD_IMAGE in docker/.env) from the compose files it carries
    // (#1314), and compose pulls what is missing instead of building.
    run(
      `docker compose -f "${file}"${overlay} --env-file "${envFile}" up -d${buildFlag}`,
      { cwd: paths.root, env },
    );
    return;
  }
  prepareThenRemove(`docker compose -f "${file}"`, stale, env);
  run(`docker compose -f "${file}"${overlay} up -d${buildFlag}`, {
    cwd: paths.root,
    env,
  });
  reconnectOldApp();
}

export function composeDown(opts?: { volumes?: boolean }): void {
  const file = composeFile();
  const flags = opts?.volumes ? " -v" : "";
  removeContainers(oldContainers(OLD_CONTAINERS));
  // --remove-orphans sweeps containers that belong to the project but
  // aren't in this compose file — e.g. the app container started by the
  // full stack (`demo`/`setup --full`), which the DB-only file otherwise
  // leaves orphaned (#992).
  run(`docker compose -f "${file}" down --remove-orphans${flags}`, {
    cwd: paths.root,
  });
  if (opts?.volumes) removeOldVolumes();
}

export interface ContainerInfo {
  name: string;
  state: string;
  status: string;
}

/** A row of `docker compose ps --format json`, either casing. */
type ComposePsRow = Partial<
  Record<"Name" | "name" | "State" | "state" | "Status" | "status", string>
>;

/**
 * `docker compose ps --format json` emits either shape depending on version
 * (#1369): current Compose prints a single line holding a JSON ARRAY, older
 * versions print one JSON object per line.
 *
 * Only the per-line shape was handled, and it failed silently on the other:
 * an array is valid JSON, so `JSON.parse` of the whole line succeeded, `.map`
 * over the single "line" returned exactly ONE entry, and `Name`/`State`/
 * `Status` were `undefined` on an array — so status always read
 * "running (1 containers)" with empty fields, whatever was actually up.
 */
function parseComposePs(out: string): ComposePsRow[] {
  try {
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
}

export function composePs(): ContainerInfo[] {
  const file = composeFile();
  // Quote the path — a checkout under a directory with a space (e.g.
  // "/Users/John Doe/neoboard") otherwise splits the -f argument, the command
  // fails, and status/orphan-sweep silently report "no containers". (#MEDIUM)
  const out = runOrNull(`docker compose -f "${file}" ps --format json`, {
    cwd: paths.root,
  });
  if (!out) return [];
  try {
    return parseComposePs(out).map((row) => ({
      name: row.Name ?? row.name ?? "",
      state: row.State ?? row.state ?? "",
      status: row.Status ?? row.status ?? "",
    }));
  } catch {
    return [];
  }
}

/** Check if a TCP port is accepting connections. */
export function isTcpReady(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port, timeout: 2000 });
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

export async function isPgReady(): Promise<boolean> {
  const config = readProjectConfig();
  assertPgIdentifier(config.postgres.user, "postgres.user");
  const mode = getMode();
  if (mode === "local") {
    // Prefer the real protocol check when the client binary exists; fall
    // back to a TCP probe when the host lacks pg_isready (#1091) — a
    // missing binary must not read as "DB down" and dead-end the bootstrap.
    // `command -v` is POSIX-only: on Windows (cmd/PowerShell) this probe
    // itself fails, so the TCP fallback engages — the intended degradation
    // there too, not an error path.
    if (runOrNull("command -v pg_isready") !== null) {
      return (
        runOrNull(
          `pg_isready -h localhost -p ${config.ports.postgres} -U ${config.postgres.user}`,
        ) !== null
      );
    }
    return isTcpReady("localhost", config.ports.postgres);
  }
  try {
    execInContainer(
      "neoboard-postgres",
      `pg_isready -U ${config.postgres.user}`,
    );
    return true;
  } catch {
    return false;
  }
}

export function isNeo4jReady(): boolean {
  const config = readProjectConfig();
  const mode = getMode();
  if (mode === "local") {
    const out = runOrNull(
      `curl -s -o /dev/null -w "%{http_code}" http://localhost:${config.ports.neo4j_http}`,
    );
    return out === "200";
  }
  // Use Docker's built-in health status — much faster than spawning
  // cypher-shell (JVM startup) on every poll.
  const status = runOrNull(
    "docker inspect --format={{.State.Health.Status}} neoboard-neo4j",
  );
  return status?.trim() === "healthy";
}

/**
 * Probes the Next.js app's /api/health endpoint. Returns true on HTTP 200.
 * Used after the full-stack docker compose so the CLI can signal "ready"
 * to the user instead of going silent while the app container boots.
 */
export function isAppReady(): boolean {
  const config = readProjectConfig();
  const out = runOrNull(
    `curl -s -o /dev/null -w "%{http_code}" http://localhost:${config.ports.app}/api/health`,
  );
  return out === "200";
}
