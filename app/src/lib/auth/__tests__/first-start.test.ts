/**
 * What the first start reads and checks before anything is created (#2692).
 * No database: `readFirstStart` takes the environment and a folder.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// What the calls were, and what the real logger would have printed for them.
const { logged, lines } = vi.hoisted(() => ({
  logged: [] as Array<{ level: string; obj: Record<string, unknown> }>,
  lines: [] as string[],
}));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/logger", async () => {
  const { default: pino } = await import("pino");
  const { buildOptions } =
    await vi.importActual<typeof import("@/lib/logger")>("@/lib/logger");
  const real = pino(
    { ...buildOptions(), level: "info" },
    { write: (line: string) => lines.push(line) },
  );
  const make =
    (level: "info" | "warn" | "error") =>
    (obj: Record<string, unknown>, message: string) => {
      logged.push({ level, obj });
      real[level](obj, message);
    };
  const child = {
    info: make("info"),
    warn: make("warn"),
    error: make("error"),
  };
  return { logger: child, authLogger: child };
});
// A connector whose own fields collide with the app's two variables.
vi.mock("@/lib/connector/connection-adapter", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/connector/connection-adapter")
  >("@/lib/connector/connection-adapter");
  const fake = {
    type: "fake-db",
    label: "Fake",
    queryLanguage: "sql",
    fields: ["type", "name"].map((key) => ({
      key,
      label: key,
      type: "text",
      group: "connection",
    })),
  };
  return {
    ...actual,
    getConnector: (type: string) =>
      type === fake.type ? fake : actual.getConnector(type),
  };
});

import { readFirstStart } from "../first-start";
import { firstStartVariables } from "../first-start-variables";
import { getConnector } from "@/lib/connector/connection-adapter";
import { validateConnectionConfig } from "@/lib/connector/connection-config";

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
  lines.length = 0;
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

  it.each(["neo4j", "postgresql"])(
    "prints no part of any %s field's value",
    async (type) => {
      const variables = getConnector(type)!.fields.map(
        (field) =>
          [
            `BOOTSTRAP_CONNECTION_${field.key.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()}`,
            field,
          ] as const,
      );
      for (const uri of [
        // A scheme no connector takes: the validator's message quotes it.
        "myvalue-marker://marker-user:marker-pw@marker-host",
        // Not a URL at all, with credentials in it.
        "bolt://marker-user:marker-pw@[marker-host",
        "bolt:/marker-path",
      ]) {
        logged.length = 0;
        lines.length = 0;
        const env = Object.fromEntries(
          variables.map(([variable, field]) => [
            variable,
            field.type === "uri" ? uri : `marker-${field.key}`,
          ]),
        );

        const failure = await readFirstStart({
          ...env,
          BOOTSTRAP_CONNECTION_TYPE: type,
        }).catch((error: Error) => error.message);

        expect(failure).toContain("BOOTSTRAP_CONNECTION_URI");
        expect(failure).toContain("BOOTSTRAP_CONNECTION_CONNECTION_TIMEOUT");
        expect(lines.join("")).toContain("first_start_config_invalid");
        expect(lines.join("") + String(failure)).not.toMatch(/marker/i);
      }
    },
  );

  it("says what a URI must look like, from the connector's own list", async () => {
    await expect(
      readFirstStart({
        ...relational(),
        BOOTSTRAP_CONNECTION_URI: "myvalue://db",
      }),
    ).rejects.toThrow();

    expect(logged[0].obj.problems).toEqual([
      {
        variable: "BOOTSTRAP_CONNECTION_URI",
        problem:
          "is not a valid URI, which takes a host and one of: postgresql: postgres:",
      },
    ]);
  });

  it.each([
    ["nothing optional", {}, {}],
    [
      "a timeout equal to the default",
      { BOOTSTRAP_CONNECTION_CONNECTION_TIMEOUT: "30000" },
      { connectionTimeout: 30000 },
    ],
  ])(
    "stores what the connection form would save, with %s",
    async (_case, env, extra) => {
      const typed = {
        uri: "bolt://graph:7687",
        username: "reader",
        password: " s3cret-value ",
      };

      const plan = await readFirstStart({ ...graph(), ...env });

      expect(plan.connection.config).toStrictEqual({ ...typed, ...extra });
      expect(validateConnectionConfig("neo4j", { ...typed, ...extra })).toEqual(
        {
          success: true,
          config: plan.connection.config,
        },
      );
    },
  );

  it("refuses a connector field that would share the app's own variable", async () => {
    await expect(
      readFirstStart({
        BOOTSTRAP_CONNECTION_TYPE: "fake-db",
        BOOTSTRAP_CONNECTION_NAME: "Mine",
      }),
    ).rejects.toThrow(/BOOTSTRAP_CONNECTION_TYPE, BOOTSTRAP_CONNECTION_NAME/);

    expect(logged[0].obj.problems).toEqual(
      ["type", "name"].map((key) => ({
        variable: `BOOTSTRAP_CONNECTION_${key.toUpperCase()}`,
        problem: `is NeoBoard's own, so it cannot hold the Fake field "${key}": create this connection in the app`,
      })),
    );
  });

  it("reads a file with a byte order mark, an upper-case extension, and takes names in name order", async () => {
    put("a.json", `\uFEFF${JSON.stringify(neodash("First"))}`);
    put("B.JSON", neodash("Second"));

    const plan = await readFirstStart({
      ...graph(),
      BOOTSTRAP_DASHBOARDS_DIR: dir,
    });

    expect(plan.dashboards.map((d) => d.file.dashboard.name)).toEqual([
      "First",
      "Second",
    ]);
  });

  it("ignores a link to a folder, as it ignores a folder", async () => {
    mkdirSync(path.join(dir, "real"));
    symlinkSync(path.join(dir, "real"), path.join(dir, "linked.json"));

    const plan = await readFirstStart({
      ...graph(),
      BOOTSTRAP_DASHBOARDS_DIR: dir,
    });

    expect(plan.dashboards).toEqual([]);
    expect(logged.map((l) => l.obj.event)).toEqual([
      "first_start_no_dashboard_files",
    ]);
  });

  it("says how many widgets of a file are left without a connection", async () => {
    const file = exported("postgresql");
    file.layout.pages[0].widgets.push({
      id: "text",
      chartType: "markdown",
      connectionId: "",
      query: "",
      settings: {},
    });
    put("export.json", file);

    await readFirstStart({ ...relational(), BOOTSTRAP_DASHBOARDS_DIR: dir });

    expect(logged).toEqual([
      {
        level: "warn",
        obj: {
          event: "first_start_widgets_unassigned",
          file: "export.json",
          widgets: 1,
        },
      },
    ]);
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
