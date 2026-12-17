#!/usr/bin/env node

/**
 * Seed demo connectors and dashboards into the NeoBoard database.
 *
 * Idempotent — checks by name before inserting. Safe to run multiple times.
 *
 * Usage:
 *   node scripts/seed-demo.mjs
 *   node scripts/seed-demo.mjs --only=chart-gallery,click-actions
 *   node scripts/seed-demo.mjs --reset
 *
 * Called by `neoboard demo seed` / `neoboard demo reset` (cli/).
 */

import { createRequire } from "module";
import { randomBytes, createCipheriv, randomUUID } from "crypto";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import {
  generateAll as generateEcommerceData,
  insertAll as insertEcommerceData,
} from "./demo/ecommerce-data.mjs";
import {
  SHOWCASES,
  parseOnlyFlag,
  buildConnectionMap,
} from "./demo/showcases.mjs";
import { importShowcase } from "./demo/import-dashboard.mjs";
import { importOntology, resetOntology } from "./demo/import-ontology.mjs";
import { resolveSeedHosts } from "./lib/seed-hosts.mjs";
import {
  demoConnectionInsert,
  demoConnectionUpdate,
  demoAddresses,
  demoNeo4jConfig,
  demoPgConfigs,
  grantDemoRoles,
} from "./lib/demo-connection.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(__dirname, "../app/") + "/");
const postgres = require("postgres");
const bcrypt = require("bcryptjs");

// ─── Helpers ─────────────────────────────────────────────────────────

/** Parse a .env file into a key-value map (no shell expansion). */
function parseEnvFile(filePath) {
  const content = readFileSync(filePath, "utf8");
  const env = {};
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    // Strip surrounding quotes
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

/** AES-256-GCM encrypt matching app/src/lib/crypto.ts */
function encryptJson(data, keyHex) {
  const key = Buffer.from(keyHex, "hex");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(data), "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return [
    iv.toString("base64"),
    authTag.toString("base64"),
    encrypted.toString("base64"),
  ].join(":");
}

function uuid() {
  return randomUUID();
}

// ─── Argv parsing (for --only and --reset) ───────────────────────────

/**
 * Parses top-level script args. Accepts:
 *   --only=<keys>   Comma-separated showcase keys
 *   --reset         Delete showcase state instead of seeding
 */
function parseArgs(argv) {
  let only;
  let reset = false;
  for (const arg of argv.slice(2)) {
    if (arg === "--reset") {
      reset = true;
    } else if (arg.startsWith("--only=")) {
      only = arg.slice("--only=".length);
    }
  }
  return { only, reset };
}

// ─── Ecommerce schema management ─────────────────────────────────────

const DEMO_SCHEMA = "neoboard_demo_public";

/** Guard against dropping anything that isn't an isolated demo schema. */
function assertDemoSchema(name) {
  if (!/^neoboard_demo_[a-z_]+$/.test(name)) {
    throw new Error(
      `Refusing to drop schema "${name}" — only neoboard_demo_* schemas may be reset.`,
    );
  }
}

/** Drops the demo schema and recreates it from ecommerce-schema.sql. */
async function recreateEcommerceSchema(sql) {
  assertDemoSchema(DEMO_SCHEMA);
  const ddl = readFileSync(
    resolve(__dirname, "demo/ecommerce-schema.sql"),
    "utf8",
  );
  console.log(`    Dropping + recreating schema ${DEMO_SCHEMA}...`);
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${DEMO_SCHEMA} CASCADE`);
  await sql.unsafe(ddl);
}

/** Inserts deterministic synthetic rows into the demo schema. */
async function seedEcommerceData(sql) {
  const data = generateEcommerceData();
  console.log(
    `    Inserting ${data.customers.length} customers, ${data.products.length} products, ${data.orders.length} orders...`,
  );
  await insertEcommerceData(sql, data);
}

/**
 * Deletes showcase dashboards by name, the models they seed, and drops the demo Postgres schema.
 * Called by `neoboard demo reset` — intentionally destructive but scoped.
 */
async function resetDemo(sql, adminId) {
  // First: the model is found through the connections, which reset keeps.
  for (const { ontologyPath } of SHOWCASES) {
    if (ontologyPath) await resetOntology({ ontologyPath, adminId, sql });
  }
  const names = SHOWCASES.map((s) => s.label);
  if (names.length > 0) {
    const deleted = await sql`
      DELETE FROM "dashboard"
      WHERE "userId" = ${adminId}
        AND name IN ${sql(names)}
      RETURNING id
    `;
    console.log(`    Deleted ${deleted.length} showcase dashboard(s).`);
  }
  assertDemoSchema(DEMO_SCHEMA);
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${DEMO_SCHEMA} CASCADE`);
  console.log(`    Dropped schema ${DEMO_SCHEMA}.`);
}

// Marker lines the CLI parses (cli/src/commands/db/seed.ts, #1863).
const MARKER_ACCOUNT = "NEOBOARD_DEMO_ACCOUNT";
const MARKER_OWNER = "NEOBOARD_DEMO_OWNER";

/**
 * Whether the demo account's stored hash still matches the demo default:
 * "default", "changed", or "absent" when no such account exists (#1863).
 */
async function demoAccountStatus(sql, email, password) {
  const rows = await sql`
    SELECT "passwordHash" FROM "user" WHERE email = ${email} LIMIT 1
  `;
  if (rows.length === 0) return "absent";
  const stored = rows[0].passwordHash;
  return stored && bcrypt.compareSync(password, stored) ? "default" : "changed";
}

// ─── Main ────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv);

  // Validate --only against the manifest early so we fail fast on typos
  let onlyKeys;
  try {
    onlyKeys = parseOnlyFlag(args.only);
  } catch (err) {
    console.error(`    ${err.message}`);
    process.exit(1);
  }

  // Secrets come from the process env first (the CLI passes them in Docker
  // mode, sourced from docker/.env so host seed and container agree on the
  // ENCRYPTION_KEY), then fall back to app/.env.local (local mode).
  let env = {};
  const envPath = resolve(__dirname, "../app/.env.local");
  try {
    env = parseEnvFile(envPath);
  } catch {
    // No .env.local — rely on process env (Docker mode).
  }

  const databaseUrl = process.env.DATABASE_URL || env.DATABASE_URL;
  const encryptionKey = process.env.ENCRYPTION_KEY || env.ENCRYPTION_KEY;

  if (!databaseUrl || !encryptionKey) {
    // Exit NON-ZERO so the caller fails loudly instead of printing a
    // "ready!" banner with credentials for a user that was never created
    // (#969). Silent skip was the default fresh-clone Docker path.
    console.error(
      "    ERROR: DATABASE_URL / ENCRYPTION_KEY not found in process env or " +
        "app/.env.local — cannot seed. The demo admin was NOT created.",
    );
    process.exit(1);
  }

  const sql = postgres(databaseUrl, {
    max: 1,
    // Suppress verbose NOTICE logs (schema-does-not-exist, drop cascades, etc.)
    // that clutter the seed output without indicating real problems.
    onnotice: () => {},
  });

  try {
    // 1. Ensure admin user exists. The showcases belong to the oldest user,
    // which is the demo admin only on a fresh install (#1863).
    const users = await sql`
      SELECT id, email FROM "user" ORDER BY "createdAt" ASC LIMIT 1
    `;

    const accounts = [];
    let adminId;
    if (users.length === 0) {
      console.log(
        "    Creating admin user (admin@neoboard.local / admin123)...",
      );
      adminId = uuid();
      const hash = bcrypt.hashSync("admin123", 10);
      await sql`
        INSERT INTO "user" (id, name, email, "passwordHash", role, "createdAt")
        VALUES (${adminId}, ${"Admin"}, ${"admin@neoboard.local"}, ${hash}, ${"admin"}, NOW())
      `;
      accounts.push(["admin", "admin@neoboard.local", "created"]);
      console.log(`${MARKER_OWNER}=admin@neoboard.local`);
    } else {
      adminId = users[0].id;
      console.log(`    Using existing user ${adminId}`);
      accounts.push([
        "admin",
        "admin@neoboard.local",
        await demoAccountStatus(sql, "admin@neoboard.local", "admin123"),
      ]);
      console.log(`${MARKER_OWNER}=${users[0].email}`);
    }

    // 1b. Demo personas for role-based testing (#921) — idempotent by email.
    // Matches the admin/creator/reader taxonomy; reader is read-only.
    const personas = [
      ["Creator", "creator@neoboard.local", "creator123", "creator", true],
      ["Reader", "reader@neoboard.local", "reader123", "reader", false],
    ];
    for (const [name, email, password, role, canWrite] of personas) {
      const existing = await sql`
        SELECT id FROM "user" WHERE email = ${email} LIMIT 1
      `;
      if (existing.length === 0) {
        console.log(`    Creating ${role} user (${email} / ${password})...`);
        const personaHash = bcrypt.hashSync(password, 10);
        await sql`
          INSERT INTO "user" (id, name, email, "passwordHash", role, "can_write", "createdAt")
          VALUES (${uuid()}, ${name}, ${email}, ${personaHash}, ${role}, ${canWrite}, NOW())
        `;
        accounts.push([role, email, "created"]);
      } else {
        accounts.push([
          role,
          email,
          await demoAccountStatus(sql, email, password),
        ]);
      }
    }
    // Read by the CLI banner (cli/src/commands/db/seed.ts). Status only,
    // never a password or hash.
    for (const [role, email, status] of accounts) {
      console.log(`${MARKER_ACCOUNT}=${role},${email},${status}`);
    }

    // `--reset` short-circuits: delete showcase dashboards + drop demo schema.
    if (args.reset) {
      await resetDemo(sql, adminId);
      console.log("    Demo reset complete.");
      return;
    }

    // 2. Create connectors (idempotent by name)
    // The host baked into each connection URI must match where the *app* runs:
    // in Docker full-stack mode the app is inside the `neoboard-app` container,
    // where `localhost` is the container itself (connections refused) and the
    // DBs are reachable only via the compose service hostnames. The CLI's
    // `buildSeedEnv` passes those as PG_HOST / NEO4J_HOST in Docker mode and
    // leaves them unset in local mode (→ localhost). See ./lib/seed-hosts.mjs
    // for why a single hardcoded host can't serve both modes, and #898 for the
    // footgun this deliberately avoids.
    //
    // To target other hosts, edit the connections in the Connections UI.
    const { pgHost, neo4jHost } = resolveSeedHosts(process.env);
    const neo4jConfig = demoNeo4jConfig(neo4jHost);
    const addresses = demoAddresses(pgHost, neo4jHost);
    // Least-privilege logins, never the superuser: see ./lib/demo-connection.mjs.
    const pgConfigs = demoPgConfigs(pgHost);

    const neo4jConnId = await upsertConnector(
      sql,
      adminId,
      "Neo4j Movies",
      "neo4j",
      neo4jConfig,
      encryptionKey,
      addresses.neo4j,
    );
    const pgConnId = await upsertConnector(
      sql,
      adminId,
      "PostgreSQL Movies",
      "postgresql",
      pgConfigs.movies,
      encryptionKey,
      addresses.movies,
    );

    // Demo e-commerce connections — point at the isolated
    // `neoboard_demo_public` schema on the `neoboard` config DB.
    const ecommerceReadConnId = await upsertConnector(
      sql,
      adminId,
      "PostgreSQL Ecommerce (demo, read)",
      "postgresql",
      pgConfigs.ecommerceRead,
      encryptionKey,
      addresses.ecommerceRead,
    );
    const ecommerceWriteConnId = await upsertConnector(
      sql,
      adminId,
      "PostgreSQL Ecommerce (demo, write)",
      "postgresql",
      pgConfigs.ecommerceWrite,
      encryptionKey,
      addresses.ecommerceWrite,
    );

    console.log(`    Neo4j connector:      ${neo4jConnId}`);
    console.log(`    PostgreSQL connector:  ${pgConnId}`);
    console.log(`    Ecommerce (read):      ${ecommerceReadConnId}`);
    console.log(`    Ecommerce (write):     ${ecommerceWriteConnId}`);

    // 3. Recreate the demo e-commerce schema + deterministic data, then grant
    //    the demo roles the connections above log in as.
    await recreateEcommerceSchema(sql);
    await seedEcommerceData(sql);
    const moviesUrl = new URL(databaseUrl);
    moviesUrl.pathname = "/movies";
    const movies = postgres(moviesUrl.href, { max: 1, onnotice: () => {} });
    try {
      await grantDemoRoles(sql, movies);
    } finally {
      await movies.end();
    }

    // 4. Showcase JSON import
    const connectionMap = buildConnectionMap({
      neo4j: neo4jConnId,
      postgresMovies: pgConnId,
      ecommerceRead: ecommerceReadConnId,
      ecommerceWrite: ecommerceWriteConnId,
    });
    const targets = onlyKeys
      ? SHOWCASES.filter((s) => onlyKeys.includes(s.key))
      : SHOWCASES;
    for (const showcase of targets) {
      try {
        if (showcase.ontologyPath) {
          await importOntology({
            ontologyPath: showcase.ontologyPath,
            connectionMap,
            sql,
          });
        }
        await importShowcase({
          jsonPath: showcase.jsonPath,
          adminId,
          connectionMap,
          upsertDashboard,
          patchGridIds,
          sql,
        });
        console.log(`    Showcase "${showcase.label}" imported.`);
      } catch (err) {
        console.error(`    Failed to import ${showcase.key}: ${err.message}`);
        throw err;
      }
    }
  } finally {
    await sql.end();
  }
}

// ─── Insert helpers ──────────────────────────────────────────────────

function patchGridIds(layout) {
  for (const page of layout.pages) {
    for (let idx = 0; idx < page.gridLayout.length; idx++) {
      if (idx < page.widgets.length) {
        page.gridLayout[idx].i = page.widgets[idx].id;
      }
    }
  }
}

async function upsertConnector(
  sql,
  userId,
  name,
  type,
  config,
  encryptionKey,
  displayAddress,
) {
  const existing = await sql`
    SELECT id FROM "connection" WHERE name = ${name} AND "userId" = ${userId}
  `;
  const configEncrypted = encryptJson(config, encryptionKey);
  if (existing.length > 0) {
    await sql`
      UPDATE "connection"
      SET ${sql(demoConnectionUpdate(configEncrypted, displayAddress))}, "updatedAt" = NOW()
      WHERE id = ${existing[0].id}
    `;
    return existing[0].id;
  }

  const id = uuid();
  await sql`
    INSERT INTO "connection" ${sql(
      demoConnectionInsert({
        id,
        userId,
        name,
        type,
        configEncrypted,
        displayAddress,
      }),
    )}
  `;
  return id;
}

async function upsertDashboard(
  sql,
  userId,
  name,
  description,
  layout,
  isPublic = false,
) {
  const existing = await sql`
    SELECT id FROM "dashboard" WHERE name = ${name} AND "userId" = ${userId}
  `;
  if (existing.length > 0) {
    // Update existing dashboard layout so re-running refreshes the demo data.
    // Set updated_by so seeded dashboards show "by {name}" like edited ones (#1048).
    await sql`
      UPDATE "dashboard"
      SET "layoutJson" = ${sql.json(layout)}, "isPublic" = ${isPublic}, "updatedAt" = NOW(), "updated_by" = ${userId}
      WHERE id = ${existing[0].id}
    `;
    console.log(`    Dashboard "${name}" already exists — layout updated.`);
    return existing[0].id;
  }

  const id = uuid();
  // Populate updated_by so the card attribution ("by {name}") renders for
  // seeded dashboards, not just user-edited ones (#1048).
  await sql`
    INSERT INTO "dashboard" (id, "userId", tenant_id, name, description, "layoutJson", "isPublic", "createdAt", "updatedAt", "updated_by")
    VALUES (${id}, ${userId}, ${"default"}, ${name}, ${description}, ${sql.json(layout)}, ${isPublic}, NOW(), NOW(), ${userId})
  `;
  console.log(`    Dashboard "${name}" created.`);
  return id;
}

main().catch((err) => {
  console.error("    Seed failed:", err.message);
  process.exit(1);
});
