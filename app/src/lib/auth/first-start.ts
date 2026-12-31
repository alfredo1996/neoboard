/**
 * The first connection and the first dashboards, from the environment (#2692).
 * Runs only on a database with no users, inside the first admin's transaction:
 * everything is read and checked first, and a mistake creates nothing.
 *
 *   BOOTSTRAP_CONNECTION_TYPE    — which connector
 *   BOOTSTRAP_CONNECTION_NAME    — optional, default the connector's label
 *   BOOTSTRAP_CONNECTION_<FIELD> — one per field the connector declares
 *   BOOTSTRAP_DASHBOARDS_DIR     — a folder of NeoDash or NeoBoard *.json
 *   BOOTSTRAP_DASHBOARDS_PUBLIC  — "true" shows them to the whole workspace
 *
 * A log line names variables, files and dashboards, never a value. The registry
 * and the drivers behind it are loaded only when these variables are used.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { bootstrapAdmin, type AdminStep } from "@/lib/auth/bootstrap";
import { authLogger } from "@/lib/logger";
import { randomId } from "@/lib/random-id";
import type { AuditEntry } from "@/lib/audit/audit";
import type { ConnectorField } from "@neoboard/connector-sdk";
import type { DashboardLayoutV2 } from "@/lib/db/schema";

type Env = Record<string, string | undefined>;
type Problem = { variable: string; problem: string };

const PREFIX = "BOOTSTRAP_CONNECTION_";
const TYPE = `${PREFIX}TYPE`;
const NAME = `${PREFIX}NAME`;
const DIR = "BOOTSTRAP_DASHBOARDS_DIR";
const PUBLIC = "BOOTSTRAP_DASHBOARDS_PUBLIC";

const SWITCH = new Map([
  ["", false],
  ["false", false],
  ["0", false],
  ["true", true],
  ["1", true],
]);

/**
 * The connection and folder variables that hold a value. Blank is unset:
 * compose passes every listed variable, empty when the operator set none.
 */
export function firstStartVariables(env: Env = process.env): string[] {
  return Object.keys(env).filter(
    (key) => (key.startsWith(PREFIX) || key === DIR) && env[key]?.trim(),
  );
}

/** `connectionTimeout` is read from BOOTSTRAP_CONNECTION_CONNECTION_TIMEOUT. */
const variableOf = (key: string) =>
  PREFIX + key.replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();

/** The connector's fields as the variables hold them, still text. */
function fieldValues(fields: ConnectorField[], env: Env) {
  return Object.fromEntries(
    fields.map((field) => {
      const text = env[variableOf(field.key)];
      const flag =
        field.type === "boolean" ? text?.trim().toLowerCase() : undefined;
      const value =
        flag === "true" || flag === "false" ? flag === "true" : text;
      return [field.key, value];
    }),
  );
}

async function readConnection(env: Env, problems: Problem[]) {
  const { getConnector } = await import("@/lib/connector/connection-adapter");
  const type = env[TYPE]?.trim() ?? "";
  const connector = getConnector(type);
  if (!connector) {
    problems.push({
      variable: TYPE,
      problem: type
        ? "names no installed connector"
        : "is required for a first connection or a dashboards folder",
    });
    return undefined;
  }

  const known = new Set([
    TYPE,
    NAME,
    ...connector.fields.map((field) => variableOf(field.key)),
  ]);
  for (const variable of firstStartVariables(env)) {
    if (variable.startsWith(PREFIX) && !known.has(variable)) {
      authLogger.warn(
        { event: "first_start_unknown_variable", variable },
        "first_start_unknown_variable",
      );
    }
  }

  const { formToConfig } = await import("@/lib/connector/connection-form");
  const { validateConfig } = await import("@neoboard/connector-sdk");
  const { config, errors } = validateConfig(
    connector,
    formToConfig(connector.fields, fieldValues(connector.fields, env)),
  );
  for (const [key, problem] of Object.entries(errors)) {
    problems.push({ variable: variableOf(key), problem });
  }
  return {
    id: randomId(),
    name: env[NAME]?.trim() || connector.label,
    type,
    queryLanguage: connector.queryLanguage,
    config,
  };
}

type Connection = NonNullable<Awaited<ReturnType<typeof readConnection>>>;

const skip = (file: string, reason: string) => {
  authLogger.warn(
    { event: "first_start_file_skipped", file, reason },
    "first_start_file_skipped",
  );
  return undefined;
};

/** One file's dashboard on the new connection, or `undefined` and a warning. */
async function readDashboard(
  fileName: string,
  text: string,
  connection: Connection,
) {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    // The parser's message quotes the file.
    return skip(fileName, "not valid JSON");
  }
  const { readImportFile } = await import("@/lib/dashboard/import-core");
  const { applyConnectionMapping } =
    await import("@/lib/dashboard/dashboard-import");
  let read: ReturnType<typeof readImportFile>;
  try {
    read = readImportFile(payload, connection.id);
  } catch {
    return skip(fileName, "could not be converted");
  }
  if (!read.ok) {
    // The path and not the message: a message can quote a value.
    const field = read.error.issues[0]?.path.join(".");
    return skip(
      fileName,
      `neither a NeoDash nor a NeoBoard dashboard (field: ${field || "the file"})`,
    );
  }
  if (read.isNeoDash && connection.queryLanguage !== "cypher") {
    return skip(fileName, "a NeoDash file needs a connection that runs Cypher");
  }

  let layout = read.file.layout as DashboardLayoutV2;
  if (!read.isNeoDash) {
    // As Import does: the file's keys of this connector's type take the new
    // connection, the others are left unassigned.
    const mapping = Object.fromEntries(
      Object.entries(read.file.connections).map(([key, { type }]) => [
        key,
        type === connection.type ? connection.id : "",
      ]),
    );
    layout = applyConnectionMapping(layout, mapping);
  }
  return { fileName, file: read.file, layout, notes: read.notes.length };
}

/** Every `*.json` in the folder, not in its subfolders, in name order. */
async function readFolder(dir: string, problems: Problem[]) {
  const unreadable = (error: unknown, what: string) => {
    // The code and not the message: the message quotes the path.
    const { code } = error as NodeJS.ErrnoException;
    problems.push({ variable: DIR, problem: `${what} (${code})` });
  };
  let names: string[];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    // Not `isFile()`: a mounted volume may hold its files as symlinks.
    names = entries
      .filter((e) => !e.isDirectory() && e.name.endsWith(".json"))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    unreadable(error, "the folder cannot be read");
    return [];
  }
  if (names.length === 0) {
    authLogger.warn(
      { event: "first_start_no_dashboard_files" },
      "first_start_no_dashboard_files",
    );
  }
  const files: Array<{ name: string; text: string }> = [];
  for (const name of names) {
    try {
      files.push({ name, text: await readFile(path.join(dir, name), "utf8") });
    } catch (error) {
      unreadable(error, `${name} cannot be read`);
    }
  }
  return files;
}

/**
 * Everything the first start will create, checked. Throws, after logging every
 * variable at fault, when anything is wrong.
 */
export async function readFirstStart(env: Env = process.env) {
  const problems: Problem[] = [];
  const isPublic = SWITCH.get(env[PUBLIC]?.trim().toLowerCase() ?? "");
  if (isPublic === undefined) {
    problems.push({ variable: PUBLIC, problem: "must be true or false" });
  }
  const connection = await readConnection(env, problems);
  const dir = env[DIR]?.trim();
  const files = dir ? await readFolder(dir, problems) : [];

  if (!connection || problems.length > 0) {
    authLogger.error(
      { event: "first_start_config_invalid", problems },
      "first_start_config_invalid",
    );
    const variables = [...new Set(problems.map((p) => p.variable))].join(", ");
    throw new Error(
      `The first start is misconfigured (${variables}): nothing was created`,
    );
  }

  const read = await Promise.all(
    files.map(({ name, text }) => readDashboard(name, text, connection)),
  );
  return {
    connection,
    dashboards: read.filter((d) => d !== undefined),
    isPublic: isPublic === true,
  };
}

/** Save what {@link readFirstStart} read, as the new admin's own. */
async function writeFirstStart(
  tx: Parameters<AdminStep>[0],
  { userId, tenantId }: Parameters<AdminStep>[1],
  plan: Awaited<ReturnType<typeof readFirstStart>>,
) {
  const { connections } = await import("@/lib/db/schema");
  const { encryptJson } = await import("@/lib/crypto/crypto");
  const { addressFor } = await import("@/lib/connector/connection-config");
  const { insertImportedDashboard } =
    await import("@/lib/dashboard/import-core");

  const { id, name, type, config } = plan.connection;
  await tx.insert(connections).values({
    id,
    userId,
    tenantId,
    name,
    type,
    configEncrypted: encryptJson(config),
    displayAddress: addressFor(type, config),
  });
  const audits: AuditEntry[] = [
    {
      tenantId,
      userId,
      action: "connection.create",
      resourceType: "connection",
      resourceId: id,
      details: { name, connectorType: type },
    },
  ];

  const imported: Array<Record<string, unknown>> = [];
  for (const { fileName, file, layout, notes } of plan.dashboards) {
    let saved: Awaited<ReturnType<typeof insertImportedDashboard>>;
    try {
      saved = await insertImportedDashboard(tx, {
        file,
        layout,
        userId,
        tenantId,
        isPublic: plan.isPublic,
      });
    } catch (err) {
      // The database's error does not say which file it was.
      authLogger.error(
        { event: "first_start_dashboard_rejected", file: fileName },
        "first_start_dashboard_rejected",
      );
      throw err;
    }
    imported.push({
      file: fileName,
      dashboard: saved.name,
      conversionNotes: notes,
    });
    audits.push({
      tenantId,
      userId,
      action: "dashboard.import",
      resourceType: "dashboard",
      resourceId: saved.created.id,
      details: { name: saved.name },
    });
  }
  return { audits, imported };
}

/** The first admin, with a connection and dashboards when the env asks. */
export async function bootstrapFirstStart(credentials: {
  email: string;
  password: string;
}) {
  if (firstStartVariables().length === 0) {
    return bootstrapAdmin(credentials);
  }
  let written: Awaited<ReturnType<typeof writeFirstStart>> | undefined;
  await bootstrapAdmin(credentials, async () => {
    const plan = await readFirstStart();
    return async (tx, owner) => {
      written = await writeFirstStart(tx, owner, plan);
    };
  });
  if (!written) return;
  // After the commit, so nothing reports what was rolled back; the audit log
  // also has its own connection.
  for (const dashboard of written.imported) {
    authLogger.info(
      { event: "first_start_dashboard_imported", ...dashboard },
      "first_start_dashboard_imported",
    );
  }
  const { auditLog } = await import("@/lib/audit/audit");
  written.audits.forEach(auditLog);
}
