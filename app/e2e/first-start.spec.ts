/**
 * A first start with a connection and a folder of dashboards (#2692), on the
 * production build the other specs use: its own database, empty, and its own
 * server, so nothing seeded is touched.
 */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import postgres from "postgres";
import { test, expect, TEST_NEO4J_BOLT_URL, uid } from "./fixtures";
import { isPortFree, waitForServer, PICK_MIN, PICK_SPAN } from "./server-port";

const ADMIN = { email: "owner@first-start.test", password: "first-start-1" };
const database = `first_start_${uid()}`;

let server: ChildProcess | undefined;
let baseURL: string;

/** The run's PostgreSQL, on its maintenance database. */
const maintenance = () => postgres(process.env.DATABASE_URL!, { max: 1 });

function freePort(): number {
  for (let i = 0; i < 100; i++) {
    const port = PICK_MIN + Math.floor(Math.random() * PICK_SPAN);
    if (isPortFree(port)) return port;
  }
  throw new Error("No free port for the first-start server");
}

test.beforeAll(async () => {
  test.setTimeout(90_000);
  const sql = maintenance();
  await sql`CREATE DATABASE ${sql(database)}`;
  await sql.end();

  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${database}`;
  const port = freePort();
  baseURL = `http://localhost:${port}`;
  const appDir = path.resolve(__dirname, "..");
  server = spawn(
    process.execPath,
    [require.resolve("next/dist/bin/next"), "start", "--port", String(port)],
    {
      cwd: appDir,
      stdio: "pipe",
      env: {
        ...process.env,
        NODE_V8_COVERAGE: undefined,
        DATABASE_URL: url.href,
        NEXTAUTH_URL: baseURL,
        MIGRATE_ON_START: "1",
        TENANT_ID: "",
        BOOTSTRAP_ADMIN_EMAIL: ADMIN.email,
        BOOTSTRAP_ADMIN_PASSWORD: ADMIN.password,
        BOOTSTRAP_CONNECTION_TYPE: "neo4j",
        BOOTSTRAP_CONNECTION_NAME: "Shipped graph",
        BOOTSTRAP_CONNECTION_URI: TEST_NEO4J_BOLT_URL,
        BOOTSTRAP_CONNECTION_USERNAME: "neo4j",
        BOOTSTRAP_CONNECTION_PASSWORD: "neoboard123",
        BOOTSTRAP_DASHBOARDS_DIR: path.join(__dirname, "fixtures", "bootstrap"),
      },
    },
  );
  let output = "";
  for (const stream of [server.stdout, server.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      output = (output + chunk).slice(-4000);
    });
  }
  await waitForServer(
    port,
    server,
    () => output,
    60_000,
    () => output.includes("Ready in"),
  );
});

test.afterAll(async () => {
  server?.kill();
  const sql = maintenance();
  await sql`DROP DATABASE IF EXISTS ${sql(database)} WITH (FORCE)`;
  await sql.end();
});

test("a fresh install shows both dashboards, and a widget on one returns rows", async ({
  page,
}) => {
  await page.goto(`${baseURL}/login`);
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(page.getByText("Shipped People", { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await page.getByText("Shipped Movies", { exact: true }).click();

  await expect(
    page.getByTestId("widget-card").getByText("The Matrix", { exact: true }),
  ).toBeVisible({ timeout: 20_000 });
});
