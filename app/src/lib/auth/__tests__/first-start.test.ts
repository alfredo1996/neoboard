/**
 * What the first start reads and checks before anything is created (#2692).
 * No database: `readFirstStart` takes the environment and a folder.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const logged: Array<{ level: string; obj: Record<string, unknown> }> = [];

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/logger", () => {
  const make = (level: string) => (obj: Record<string, unknown>) =>
    logged.push({ level, obj });
  const child = {
    info: make("info"),
    warn: make("warn"),
    error: make("error"),
  };
  return { logger: child, authLogger: child };
});

import { readFirstStart, firstStartVariables } from "../first-start";

const neodash = (title: string) => ({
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
      ],
    },
  ],
});

const exported = (type: string) => ({
  formatVersion: 1,
  exportedAt: "2026-12-31T00:00:00.000Z",
  dashboard: { name: "Exported" },
  connections: {
    a: { name: "A", type },
    b: { name: "B", type: "something-else" },
  },
  layout: {
    version: 2,
    pages: [
      {
        id: "p",
        title: "P",
        widgets: ["a", "b"].map((connectionId) => ({
          id: connectionId,
          chartType: "table",
          connectionId,
          query: "x",
          settings: {},
        })),
        gridLayout: [],
      },
    ],
  },
});

let dir: string;
const put = (name: string, content: unknown) =>
  writeFileSync(
    path.join(dir, name),
    typeof content === "string" ? content : JSON.stringify(content),
  );

const graph = () => ({
  BOOTSTRAP_CONNECTION_TYPE: "neo4j",
  BOOTSTRAP_CONNECTION_URI: "bolt://graph:7687",
  BOOTSTRAP_CONNECTION_USERNAME: "reader",
  BOOTSTRAP_CONNECTION_PASSWORD: " s3cret-value ",
});
const relational = () => ({
  BOOTSTRAP_CONNECTION_TYPE: "postgresql",
  BOOTSTRAP_CONNECTION_URI: "postgresql://db:5432",
  BOOTSTRAP_CONNECTION_USERNAME: "reader",
  BOOTSTRAP_CONNECTION_PASSWORD: "s3cret-value",
  BOOTSTRAP_CONNECTION_DATABASE: "movies",
});

beforeEach(() => {
  logged.length = 0;
  dir = mkdtempSync(path.join(tmpdir(), "nb-first-start-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("readFirstStart", () => {
  it("reads one variable per field the connector declares, typed", async () => {
    const plan = await readFirstStart({
      ...relational(),
      BOOTSTRAP_CONNECTION_CONNECTION_TIMEOUT: "5000",
      BOOTSTRAP_CONNECTION_SSL_REJECT_UNAUTHORIZED: "FALSE",
      // Compose passes every listed variable, blank when unset.
      BOOTSTRAP_CONNECTION_NAME: "",
    });

    expect(plan.connection).toMatchObject({
      name: "PostgreSQL",
      type: "postgresql",
      config: {
        uri: "postgresql://db:5432",
        database: "movies",
        connectionTimeout: 5000,
        sslRejectUnauthorized: false,
      },
    });
    expect(plan.dashboards).toEqual([]);
    expect(plan.isPublic).toBe(false);
    expect(logged.filter((l) => l.level === "warn")).toEqual([]);
  });

  it("keeps a password exactly as set, and takes the given name", async () => {
    const plan = await readFirstStart({
      ...graph(),
      BOOTSTRAP_CONNECTION_NAME: "Movies",
    });

    expect(plan.connection.name).toBe("Movies");
    expect(plan.connection.config.password).toBe(" s3cret-value ");
  });

  it("warns about a variable no field of the connector reads", async () => {
    await readFirstStart({ ...graph(), BOOTSTRAP_CONNECTION_PASWORD: "oops" });

    expect(logged).toContainEqual({
      level: "warn",
      obj: {
        event: "first_start_unknown_variable",
        variable: "BOOTSTRAP_CONNECTION_PASWORD",
      },
    });
    expect(JSON.stringify(logged)).not.toContain("oops");
  });

  it.each([
    [
      "a folder and no connection",
      () => ({ BOOTSTRAP_DASHBOARDS_DIR: dir }),
      "BOOTSTRAP_CONNECTION_TYPE",
    ],
    [
      "a type no connector has",
      () => ({ ...graph(), BOOTSTRAP_CONNECTION_TYPE: "nope-db" }),
      "BOOTSTRAP_CONNECTION_TYPE",
    ],
    [
      "a required field left blank",
      () => ({ ...graph(), BOOTSTRAP_CONNECTION_PASSWORD: "" }),
      "BOOTSTRAP_CONNECTION_PASSWORD",
    ],
    [
      "a URI with a typo",
      () => ({ ...graph(), BOOTSTRAP_CONNECTION_URI: "bolt:/graph" }),
      "BOOTSTRAP_CONNECTION_URI",
    ],
    [
      "a number that is not one",
      () => ({
        ...graph(),
        BOOTSTRAP_CONNECTION_CONNECTION_TIMEOUT: "soon",
      }),
      "BOOTSTRAP_CONNECTION_CONNECTION_TIMEOUT",
    ],
    [
      "a public switch that is neither true nor false",
      () => ({ ...graph(), BOOTSTRAP_DASHBOARDS_PUBLIC: "ture" }),
      "BOOTSTRAP_DASHBOARDS_PUBLIC",
    ],
    [
      "a folder that is not there",
      () => ({
        ...graph(),
        BOOTSTRAP_DASHBOARDS_DIR: path.join(dir, "absent"),
      }),
      "BOOTSTRAP_DASHBOARDS_DIR",
    ],
  ])("refuses %s, naming the variable", async (_case, env, variable) => {
    const values = env() as Record<string, string>;

    await expect(readFirstStart(values)).rejects.toThrow(/nothing was created/);

    const [error] = logged.filter((l) => l.level === "error");
    expect(error.obj.event).toBe("first_start_config_invalid");
    expect(error.obj.problems).toContainEqual(
      expect.objectContaining({ variable }),
    );
    const text = JSON.stringify(logged);
    for (const value of [
      "s3cret-value",
      "bolt:/graph",
      "nope-db",
      "soon",
      "ture",
      dir,
    ]) {
      expect(text).not.toContain(value);
    }
  });

  it("reads every *.json in the folder, in name order, and skips what it cannot import", async () => {
    put("b.json", neodash("Second"));
    put("a.json", neodash("First"));
    put("broken.json", '{"title": "file-content-marker", ');
    put("neither.json", { hello: "file-content-marker" });
    put("notes.txt", neodash("Not a JSON file"));
    mkdirSync(path.join(dir, "nested.json"));

    const plan = await readFirstStart({
      ...graph(),
      BOOTSTRAP_DASHBOARDS_DIR: dir,
      BOOTSTRAP_DASHBOARDS_PUBLIC: "true",
    });

    expect(plan.dashboards.map((d) => d.file.dashboard.name)).toEqual([
      "First",
      "Second",
    ]);
    expect(plan.dashboards[0].layout.pages[0].widgets[0].connectionId).toBe(
      plan.connection.id,
    );
    expect(plan.isPublic).toBe(true);
    expect(
      logged
        .filter((l) => l.obj.event === "first_start_file_skipped")
        .map((l) => l.obj.file),
    ).toEqual(["broken.json", "neither.json"]);
    expect(JSON.stringify(logged)).not.toContain("file-content-marker");
  });

  it("skips a NeoDash file when the connection does not speak Cypher, and maps an export's keys of its own type", async () => {
    put("dash.json", neodash("Graph only"));
    put("export.json", exported("postgresql"));

    const plan = await readFirstStart({
      ...relational(),
      BOOTSTRAP_DASHBOARDS_DIR: dir,
    });

    expect(plan.dashboards.map((d) => d.fileName)).toEqual(["export.json"]);
    expect(
      plan.dashboards[0].layout.pages[0].widgets.map((w) => w.connectionId),
    ).toEqual([plan.connection.id, ""]);
    expect(logged.map((l) => l.obj.file)).toContain("dash.json");
  });

  it("warns about a folder with no JSON file in it", async () => {
    await readFirstStart({ ...graph(), BOOTSTRAP_DASHBOARDS_DIR: dir });

    expect(logged.map((l) => l.obj.event)).toContain(
      "first_start_no_dashboard_files",
    );
  });
});

describe("firstStartVariables", () => {
  it("lists the connection and folder variables that hold a value", () => {
    expect(
      firstStartVariables({
        BOOTSTRAP_CONNECTION_TYPE: "",
        BOOTSTRAP_CONNECTION_URI: "  ",
        BOOTSTRAP_DASHBOARDS_PUBLIC: "true",
      }),
    ).toEqual([]);
    expect(
      firstStartVariables({
        BOOTSTRAP_CONNECTION_URI: "bolt://graph",
        BOOTSTRAP_DASHBOARDS_DIR: "/dashboards",
        BOOTSTRAP_ADMIN_EMAIL: "a@b.c",
      }),
    ).toEqual(["BOOTSTRAP_CONNECTION_URI", "BOOTSTRAP_DASHBOARDS_DIR"]);
  });
});
