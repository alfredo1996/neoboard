import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../lib/docker-env.js", () => ({
  ensureDockerEnvFile: vi.fn(() => "/project/docker/.env"),
}));

// Fake TCP socket for the local-mode fallback (#1091): "connect" fires when
// the port should read as open, "error" when it should read as closed.
const { netConnectMock } = vi.hoisted(() => ({ netConnectMock: vi.fn() }));
vi.mock("node:net", () => ({ createConnection: netConnectMock }));

vi.mock("../../lib/exec.js", () => ({
  run: vi.fn(),
  runOrNull: vi.fn(),
  dockerExec: vi.fn(),
  runFile: vi.fn(),
}));

vi.mock("../../lib/config.js", () => ({
  assertCheckout: vi.fn(),
  paths: {
    root: "/project",
    dockerDir: "/project/docker",
  },
  readProjectConfig: vi.fn(() => ({
    ports: { app: 3000, postgres: 5432, neo4j_http: 7474, neo4j_bolt: 7687 },
    postgres: { user: "neoboard", password: "neoboard", database: "neoboard" },
    neo4j: { user: "neo4j", password: "neoboard123" },
    seed: {
      script: "scripts/seed-demo.mjs",
      neo4j_cypher: "docker/neo4j/init.cypher",
    },
  })),
  getMode: vi.fn(() => "docker"),
  isStandalone: vi.fn(() => false),
}));

const { warnMock } = vi.hoisted(() => ({ warnMock: vi.fn() }));
vi.mock("../../lib/output.js", () => ({ warn: warnMock, info: vi.fn() }));

vi.mock("../../lib/assets.js", () => ({
  stageStandaloneCompose: vi.fn(),
}));

import {
  run,
  runOrNull,
  dockerExec as execInContainer,
  runFile,
} from "../../lib/exec.js";
import { getMode, readProjectConfig, isStandalone } from "../../lib/config.js";
import { stageStandaloneCompose } from "../../lib/assets.js";
import {
  isDockerRunning,
  composeFile,
  composeUp,
  composeDown,
  composePs,
  isPgReady,
  isNeo4jReady,
  isAppReady,
} from "../../lib/docker.js";

const mockRun = vi.mocked(run);
const mockRunOrNull = vi.mocked(runOrNull);
const mockDockerExec = vi.mocked(execInContainer);
const mockRunFile = vi.mocked(runFile);

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps an implementation a test installed; with shuffled
  // tests that answer would reach the next test (#2607).
  mockRun.mockReset();
  mockRunOrNull.mockReset();
  mockDockerExec.mockReset();
  mockRunFile.mockReset();
});

describe("isDockerRunning", () => {
  it("returns true when docker info succeeds", () => {
    mockRunOrNull.mockReturnValue("some output");
    expect(isDockerRunning()).toBe(true);
  });

  it("returns false when docker info fails", () => {
    mockRunOrNull.mockReturnValue(null);
    expect(isDockerRunning()).toBe(false);
  });
});

describe("composeFile", () => {
  it("returns dev compose file by default", () => {
    expect(composeFile()).toBe("/project/docker/docker-compose.yml");
  });

  it("returns full compose file when full=true", () => {
    expect(composeFile(true)).toBe("/project/docker/docker-compose.full.yml");
  });
});

describe("composeUp", () => {
  it("runs docker compose up with dev file", () => {
    composeUp();
    expect(mockRun).toHaveBeenCalledWith(
      'docker compose -f "/project/docker/docker-compose.yml" up -d --build',
      expect.objectContaining({ cwd: "/project" }),
    );
  });

  it("uses full compose file with the generated env-file when full=true (#970)", () => {
    composeUp({ full: true });
    expect(mockRun).toHaveBeenCalledWith(
      'docker compose -f "/project/docker/docker-compose.full.yml" --env-file "/project/docker/.env" up -d --build',
      expect.objectContaining({ cwd: "/project" }),
    );
  });

  // The production docs tell operators to export NEOBOARD_IMAGE. In a checkout
  // that would make `start --full` build from source and tag the dev build as
  // the release (#1314 review).
  it("keeps a checkout on its own build whatever NEOBOARD_IMAGE the shell has", () => {
    process.env.NEOBOARD_IMAGE = "ghcr.io/alfredo1996/neoboard:1.9.2";
    composeUp({ full: true });
    delete process.env.NEOBOARD_IMAGE;
    const opts = mockRun.mock.calls[0][1] as { env: NodeJS.ProcessEnv };
    expect(opts.env.NEOBOARD_IMAGE).toBe("neoboard:local");
  });

  describe("standalone install (#1314)", () => {
    beforeEach(() => vi.mocked(isStandalone).mockReturnValue(true));
    afterEach(() => vi.mocked(isStandalone).mockReturnValue(false));

    it("stages the packaged compose and starts it without building", () => {
      composeUp({ full: true });
      expect(stageStandaloneCompose).toHaveBeenCalledWith("/project/docker");
      // No source tree to build from: the pinned image is pulled, and a failed
      // pull must not fall back to building from the install directory.
      expect(mockRun).toHaveBeenCalledWith(
        'docker compose -f "/project/docker/docker-compose.full.yml" --env-file "/project/docker/.env" up -d --no-build',
        expect.objectContaining({ cwd: "/project" }),
      );
    });

    // Every command that names a compose file must find it on disk: the
    // ready banner tells the user to run `neoboard stop` and `neoboard logs`.
    it.each([
      ["composeFile", () => composeFile()],
      ["composeDown", () => composeDown()],
      ["composePs", () => composePs()],
      ["composeUp, databases only", () => composeUp({ full: false })],
      [
        "composeUp, --expose-host",
        () => composeUp({ full: true, exposeHost: true }),
      ],
    ])("stages the compose files before %s reads them", (_n, call) => {
      call();
      expect(stageStandaloneCompose).toHaveBeenCalledWith("/project/docker");
    });

    it("starts the databases-only stack without building", () => {
      composeUp({ full: false });
      expect(mockRun).toHaveBeenCalledWith(
        'docker compose -f "/project/docker/docker-compose.yml" up -d --no-build',
        expect.objectContaining({ cwd: "/project" }),
      );
    });

    it("does not let a shell NEOBOARD_IMAGE override the pin in docker/.env", () => {
      // Compose gives shell variables precedence over --env-file, so an
      // exported one would start a different release than the recorded pin.
      process.env.NEOBOARD_IMAGE = "from-the-shell";
      composeUp({ full: true });
      delete process.env.NEOBOARD_IMAGE;
      const opts = mockRun.mock.calls[0][1] as { env: NodeJS.ProcessEnv };
      expect(opts.env).not.toHaveProperty("NEOBOARD_IMAGE");
    });

    it("stages nothing in a checkout, which has the files already", () => {
      vi.mocked(isStandalone).mockReturnValue(false);
      composeUp({ full: true });
      composeDown();
      expect(stageStandaloneCompose).not.toHaveBeenCalled();
    });
  });

  // Reaching a database on the HOST is opt-in per run (#1346): most installs
  // do not need it — a database in the same compose network is reached by its
  // service name — and it punches a route from the container to the host's
  // network, so it should not be on by default for everyone.
  describe("--expose-host overlay (#1346)", () => {
    const cmd = (n = 0) => vi.mocked(run).mock.calls[n][0] as string;

    it("is absent unless asked for", () => {
      composeUp({ full: true });
      expect(cmd()).not.toContain("expose-host");
    });

    it.each([[false], [true]])(
      "adds the overlay when requested (full=%s)",
      (full) => {
        composeUp({ full, exposeHost: true });
        expect(cmd()).toContain("docker-compose.expose-host.yml");
      },
    );

    it("layers the overlay AFTER the base file", () => {
      // Compose merges left to right; an overlay listed first would be
      // overridden by the base and silently do nothing.
      composeUp({ full: true, exposeHost: true });
      const c = cmd();
      expect(c.indexOf("docker-compose.full.yml")).toBeLessThan(
        c.indexOf("docker-compose.expose-host.yml"),
      );
    });

    it("keeps the generated env-file for the full stack", () => {
      // The overlay must not displace the per-install secrets (#970).
      composeUp({ full: true, exposeHost: true });
      expect(cmd()).toContain('--env-file "/project/docker/.env"');
    });
  });

  // The configured ports were consumed by every readiness probe, the generated
  // DATABASE_URL and the banner URLs — but NOT by the thing that binds them.
  // `neoboard config set ports.app 4000` published on 3000, polled 4000, and
  // reported "NeoBoard app failed to start" for a stack that was up (#1313).
  describe("configured host ports (#1313)", () => {
    const DEFAULT_CONFIG = {
      ports: { app: 3000, postgres: 5432, neo4j_http: 7474, neo4j_bolt: 7687 },
      postgres: {
        user: "neoboard",
        password: "neoboard",
        database: "neoboard",
      },
      neo4j: { user: "neo4j", password: "neoboard123" },
      seed: { script: "s.mjs", neo4j_cypher: "i.cypher" },
    };
    // mockReturnValue, not Once: clearAllMocks does not drain a queued Once,
    // so a value the code under test never consumes leaks into the next test.
    // That is what happened on the red run here.
    const withPorts = (ports: Record<string, number>) =>
      vi.mocked(readProjectConfig).mockReturnValue({
        ...DEFAULT_CONFIG,
        ports,
      } as ReturnType<typeof readProjectConfig>);
    afterEach(() =>
      vi
        .mocked(readProjectConfig)
        .mockReturnValue(
          DEFAULT_CONFIG as ReturnType<typeof readProjectConfig>,
        ),
    );

    const envOfFirstRun = () => vi.mocked(run).mock.calls[0][1]?.env;

    it.each([[false], [true]])(
      "passes them into the compose environment (full=%s)",
      (full) => {
        withPorts({
          app: 4000,
          postgres: 55432,
          neo4j_http: 7475,
          neo4j_bolt: 7688,
        });
        composeUp({ full });
        expect(envOfFirstRun()).toMatchObject({
          NEOBOARD_PORT_APP: "4000",
          NEOBOARD_PORT_POSTGRES: "55432",
          NEOBOARD_PORT_NEO4J_HTTP: "7475",
          NEOBOARD_PORT_NEO4J_BOLT: "7688",
        });
      },
    );

    it("points NEXTAUTH_URL at the configured app port", () => {
      // Hardcoded to localhost:3000 in docker-compose.full.yml — on a remapped
      // install the auth callback URL no longer matches where the app is.
      withPorts({
        app: 4000,
        postgres: 5432,
        neo4j_http: 7474,
        neo4j_bolt: 7687,
      });
      composeUp({ full: true });
      expect(envOfFirstRun()).toMatchObject({
        NEXTAUTH_URL: "http://localhost:4000",
      });
    });

    it("keeps the ambient environment so OS overrides still win", () => {
      composeUp();
      expect(envOfFirstRun()).toMatchObject({ PATH: process.env.PATH });
    });
  });
});

describe("composeDown", () => {
  it("runs docker compose down", () => {
    composeDown();
    expect(mockRun).toHaveBeenCalledWith(
      'docker compose -f "/project/docker/docker-compose.yml" down --remove-orphans',
      { cwd: "/project" },
    );
  });

  it("adds -v flag when volumes=true", () => {
    composeDown({ volumes: true });
    expect(mockRun).toHaveBeenCalledWith(
      'docker compose -f "/project/docker/docker-compose.yml" down --remove-orphans -v',
      { cwd: "/project" },
    );
  });
});

describe("composePs", () => {
  it("parses newline-delimited json output into container info (older Compose)", () => {
    mockRunOrNull.mockReturnValue(
      '{"Name":"neoboard-postgres","State":"running","Status":"Up 5 minutes"}\n' +
        '{"Name":"neoboard-neo4j","State":"running","Status":"Up 5 minutes"}',
    );
    const result = composePs();
    expect(result).toEqual([
      { name: "neoboard-postgres", state: "running", status: "Up 5 minutes" },
      { name: "neoboard-neo4j", state: "running", status: "Up 5 minutes" },
    ]);
  });

  // Current Compose emits a SINGLE line holding a JSON array. The old
  // newline-only parser JSON.parse'd that array as one "object" — valid JSON,
  // so no throw — and `.map` returned exactly ONE entry whose `Name` was
  // undefined. Hence "running (1 containers)" for any number of them (#1369).
  describe("single-line JSON array (current Compose, #1369)", () => {
    it("returns one entry PER container, fields populated", () => {
      mockRunOrNull.mockReturnValue(
        '[{"ID":"ce158cea1f92","Name":"neoboard-app","State":"running","Status":"Up 36 minutes (healthy)"},' +
          '{"ID":"a1","Name":"neoboard-neo4j","State":"running","Status":"Up 36 minutes"},' +
          '{"ID":"b2","Name":"neoboard-postgres","State":"running","Status":"Up 36 minutes"}]',
      );
      expect(composePs()).toEqual([
        {
          name: "neoboard-app",
          state: "running",
          status: "Up 36 minutes (healthy)",
        },
        { name: "neoboard-neo4j", state: "running", status: "Up 36 minutes" },
        {
          name: "neoboard-postgres",
          state: "running",
          status: "Up 36 minutes",
        },
      ]);
    });

    it("treats an empty array as no containers, not one blank one", () => {
      mockRunOrNull.mockReturnValue("[]");
      expect(composePs()).toEqual([]);
    });

    it("parses a lone container in an array", () => {
      mockRunOrNull.mockReturnValue(
        '[{"Name":"neoboard-app","State":"running","Status":"Up"}]',
      );
      expect(composePs()).toEqual([
        { name: "neoboard-app", state: "running", status: "Up" },
      ]);
    });
  });

  it("parses a single json object on one line", () => {
    mockRunOrNull.mockReturnValue(
      '{"Name":"neoboard-app","State":"running","Status":"Up"}',
    );
    expect(composePs()).toEqual([
      { name: "neoboard-app", state: "running", status: "Up" },
    ]);
  });

  it("returns empty array when command fails", () => {
    mockRunOrNull.mockReturnValue(null);
    expect(composePs()).toEqual([]);
  });

  it("returns empty array on empty output", () => {
    mockRunOrNull.mockReturnValue("");
    expect(composePs()).toEqual([]);
  });

  it("returns empty array on invalid json", () => {
    mockRunOrNull.mockReturnValue("not json");
    expect(composePs()).toEqual([]);
  });

  it("returns empty array — no throw — when a line among valid ones is malformed", () => {
    mockRunOrNull.mockReturnValue(
      '{"Name":"neoboard-app","State":"running","Status":"Up"}\nnot json',
    );
    expect(() => composePs()).not.toThrow();
    expect(composePs()).toEqual([]);
  });

  it("quotes the -f compose-file path so spaced checkout paths work (#MEDIUM)", () => {
    mockRunOrNull.mockReturnValue(null);
    composePs();
    expect(mockRunOrNull).toHaveBeenCalledWith(
      expect.stringContaining('-f "/project/docker/docker-compose.yml"'),
      expect.any(Object),
    );
  });
});

describe("isPgReady", () => {
  it("returns true when pg_isready succeeds", async () => {
    mockDockerExec.mockReturnValue("accepting connections");
    expect(await isPgReady()).toBe(true);
  });

  it("returns false when pg_isready fails", async () => {
    mockDockerExec.mockImplementation(() => {
      throw new Error("not ready");
    });
    expect(await isPgReady()).toBe(false);
  });

  it("rejects a postgres.user with shell metacharacters before probing (#MEDIUM)", async () => {
    vi.mocked(readProjectConfig).mockReturnValueOnce({
      ports: { app: 3000, postgres: 5432, neo4j_http: 7474, neo4j_bolt: 7687 },
      postgres: { user: "x; rm -rf ~", password: "p", database: "neoboard" },
      neo4j: { user: "neo4j", password: "p" },
      seed: { script: "s.mjs", neo4j_cypher: "" },
    });
    await expect(isPgReady()).rejects.toThrow(/Invalid PostgreSQL identifier/);
    expect(mockDockerExec).not.toHaveBeenCalled();
  });
});

describe("isPgReady — local mode (#1091)", () => {
  const fakeSocket = (event: "connect" | "error") => {
    const handlers: Record<string, () => void> = {};
    const sock = {
      on: (ev: string, cb: () => void) => {
        handlers[ev] = cb;
        if (ev === event) setTimeout(() => handlers[ev](), 0);
        return sock;
      },
      destroy: vi.fn(),
    };
    return sock;
  };

  beforeEach(() => {
    vi.mocked(getMode).mockReturnValue("local");
  });

  afterEach(() => {
    vi.mocked(getMode).mockReturnValue("docker");
  });

  it("uses pg_isready when the binary exists", async () => {
    mockRunOrNull.mockImplementation((cmd: string) =>
      cmd.startsWith("command -v") ? "/usr/bin/pg_isready" : "accepting",
    );
    expect(await isPgReady()).toBe(true);
    expect(netConnectMock).not.toHaveBeenCalled();
  });

  it("falls back to a TCP probe when pg_isready is missing and the port is open", async () => {
    mockRunOrNull.mockReturnValue(null); // command -v fails → binary missing
    netConnectMock.mockImplementation(() => fakeSocket("connect"));
    expect(await isPgReady()).toBe(true);
  });

  it("reports not-ready when the binary is missing and the port is closed", async () => {
    mockRunOrNull.mockReturnValue(null);
    netConnectMock.mockImplementation(() => fakeSocket("error"));
    expect(await isPgReady()).toBe(false);
  });
});

describe("isNeo4jReady", () => {
  it("returns true when docker inspect reports healthy", () => {
    mockRunOrNull.mockReturnValue("healthy");
    expect(isNeo4jReady()).toBe(true);
  });

  it("returns false when docker inspect reports starting", () => {
    mockRunOrNull.mockReturnValue("starting");
    expect(isNeo4jReady()).toBe(false);
  });
});

describe("isAppReady", () => {
  it("returns true when /api/health returns 200", () => {
    mockRunOrNull.mockReturnValue("200");
    expect(isAppReady()).toBe(true);
    expect(mockRunOrNull).toHaveBeenCalledWith(
      expect.stringContaining("http://localhost:3000/api/health"),
    );
  });

  it("returns false when /api/health returns 503", () => {
    mockRunOrNull.mockReturnValue("503");
    expect(isAppReady()).toBe(false);
  });

  it("returns false when curl fails (network error)", () => {
    mockRunOrNull.mockReturnValue(null);
    expect(isAppReady()).toBe(false);
  });

  it("uses the configured app port", () => {
    mockRunOrNull.mockReturnValue("200");
    isAppReady();
    expect(mockRunOrNull).toHaveBeenCalledWith(
      expect.stringContaining(":3000/api/health"),
    );
  });
});

// The CLI's stack used to be project `docker` (the folder's name), so any
// other stack in a folder of that name shared it. Its containers are removed
// once, by name AND project, before `up` and `down` (#2599).
describe("old project-docker cleanup (#2599)", () => {
  const OLD_FILTER = "label=com.docker.compose.project=docker";
  // The mock applies the label filter itself, so a name-only implementation
  // (no filter in the command) sees other stacks' rows and removes them.
  const ps = (rows: [string, string][]) =>
    mockRunOrNull.mockImplementation((cmd) => {
      if (!cmd.startsWith("docker ps")) return "";
      const kept = cmd.includes(OLD_FILTER)
        ? rows.filter(([, project]) => project === "docker")
        : rows;
      return kept.map(([name]) => name).join("\n");
    });
  const rm = () =>
    mockRun.mock.calls.map(([c]) => c).filter((c) => c.startsWith("docker rm"));

  it("removes NeoBoard's own names under project docker, and nothing else", () => {
    ps([
      ["neoboard-postgres", "docker"],
      ["neoboard-neo4j", "docker"],
      ["neoboard-app", "docker"],
      ["neoboard-postgres", "other"],
      ["other-postgres", "docker"],
      ["hastings-neo4j", "docker"],
    ]);
    composeDown();
    expect(rm()).toEqual([
      "docker rm -f neoboard-postgres neoboard-neo4j neoboard-app",
    ]);
  });

  it("removes nothing when only other stacks are there", () => {
    ps([
      ["neoboard-postgres", "neoboard"],
      ["other-postgres", "docker"],
    ]);
    composeUp();
    expect(rm()).toEqual([]);
  });

  // `start` after `demo` must not kill the running app: only the databases
  // are recreated by the databases-only file.
  it("composeUp without full leaves a running neoboard-app alone", () => {
    ps([
      ["neoboard-postgres", "docker"],
      ["neoboard-app", "docker"],
    ]);
    composeUp();
    expect(rm()).toEqual(["docker rm -f neoboard-postgres"]);
  });

  // A plain `start` recreates the databases on the new project's network; the
  // app from before the upgrade stays on `docker_default` and loses them (#2613).
  describe("reconnecting the old app (#2613)", () => {
    // The connect goes through argv, never a shell string: the network name is
    // read from `docker inspect`, so it is a value from outside.
    const connects = () => mockRunFile.mock.calls;
    const OLD_APP: [string, string] = ["neoboard-app", "docker"];
    // `docker inspect <name>` answers with that container's networks as JSON.
    const withNetworks = (
      rows: [string, string][],
      nets: Record<string, string[]>,
    ) => {
      ps(rows);
      const answerPs = mockRunOrNull.getMockImplementation()!;
      mockRunOrNull.mockImplementation((cmd, opts) => {
        if (!cmd.startsWith("docker inspect ")) return answerPs(cmd, opts);
        const found = nets[cmd.split(" ")[2]];
        return found
          ? JSON.stringify(Object.fromEntries(found.map((n) => [n, {}])))
          : null;
      });
    };

    it("connects the old app to the network of the new database, after up", () => {
      withNetworks([OLD_APP], {
        "neoboard-postgres": ["custom_default"],
        "neoboard-app": ["docker_default"],
      });
      const order: string[] = [];
      mockRun.mockImplementation((c) => {
        if (c.includes("up -d")) order.push("up");
        return "";
      });
      mockRunFile.mockImplementation((f, a) => {
        order.push([f, ...a].join(" "));
        return "";
      });
      composeUp();
      expect(order).toEqual([
        "up",
        "docker network connect custom_default neoboard-app",
      ]);
    });

    it("passes a network name with shell metacharacters as one argument", () => {
      const evil = "x; touch /tmp/pwned #";
      withNetworks([OLD_APP], {
        "neoboard-postgres": [evil],
        "neoboard-app": ["docker_default"],
      });
      composeUp();
      expect(mockRunFile).toHaveBeenCalledWith("docker", [
        "network",
        "connect",
        evil,
        "neoboard-app",
      ]);
      expect(mockRun.mock.calls.some(([c]) => c.includes(evil))).toBe(false);
    });

    it.each([
      ["--full replaces the app", [OLD_APP], () => composeUp({ full: true })],
      ["there is no old app", [], () => composeUp()],
      [
        "the app belongs to another stack",
        [["neoboard-app", "other"] as [string, string]],
        () => composeUp(),
      ],
    ])("does not connect when %s", (_n, rows, call) => {
      withNetworks(rows, { "neoboard-postgres": ["neoboard_default"] });
      call();
      expect(connects()).toEqual([]);
    });

    it("does not connect an app already on that network", () => {
      withNetworks([OLD_APP], {
        "neoboard-postgres": ["neoboard_default"],
        "neoboard-app": ["docker_default", "neoboard_default"],
      });
      composeUp();
      expect(connects()).toEqual([]);
    });

    it("does not fail start when the connect fails, and says what to do", () => {
      withNetworks([OLD_APP], {
        "neoboard-postgres": ["neoboard_default"],
        "neoboard-app": ["docker_default"],
      });
      mockRunFile.mockImplementation(() => {
        throw new Error("denied");
      });
      expect(() => composeUp()).not.toThrow();
      expect(warnMock).toHaveBeenCalledWith(
        expect.stringContaining("neoboard start --full"),
      );
    });

    it.each([
      ["is not known", null],
      ["is not JSON", "not json"],
    ])("warns when the database's network %s", (_n, answer) => {
      withNetworks([OLD_APP], {});
      if (answer) {
        const answerInspect = mockRunOrNull.getMockImplementation()!;
        mockRunOrNull.mockImplementation((cmd, opts) =>
          cmd.startsWith("docker inspect neoboard-postgres")
            ? answer
            : answerInspect(cmd, opts),
        );
      }
      composeUp();
      expect(connects()).toEqual([]);
      expect(warnMock).toHaveBeenCalledWith(
        expect.stringContaining("neoboard start --full"),
      );
    });
  });

  it("fails loudly when the old containers cannot be removed", () => {
    ps([["neoboard-app", "docker"]]);
    mockRun.mockImplementation((c) => {
      if (c.startsWith("docker rm")) throw new Error("rm failed");
      return "";
    });
    expect(() => composeDown()).toThrow("rm failed");
    expect(mockRun.mock.calls.some(([c]) => c.includes(" down "))).toBe(false);
  });

  it.each([
    ["composeUp", () => composeUp(), "up -d"],
    ["composeDown", () => composeDown(), "down"],
  ])("%s cleans up before its compose command", (_n, call, verb) => {
    ps([["neoboard-postgres", "docker"]]);
    const order: string[] = [];
    mockRun.mockImplementation((c) => {
      if (c.startsWith("docker rm")) order.push("rm");
      else if (c.includes(verb)) order.push("compose");
      return "";
    });
    call();
    expect(order).toEqual(["rm", "compose"]);
  });

  // A failed build or pull must not leave the install stopped (#2599 review).
  it.each([
    [false, 'docker compose -f "/project/docker/docker-compose.yml" build'],
    [true, 'docker compose -f "/project/docker/docker-compose.yml" pull'],
  ])(
    "composeUp prepares images before removing (standalone=%s)",
    (standalone, prep) => {
      vi.mocked(isStandalone).mockReturnValue(standalone);
      ps([["neoboard-postgres", "docker"]]);
      const order: string[] = [];
      mockRun.mockImplementation((c) => {
        if (c === prep) order.push("prepare");
        else if (c.startsWith("docker rm")) order.push("rm");
        else if (c.includes("up -d")) order.push("up");
        return "";
      });
      composeUp();
      vi.mocked(isStandalone).mockReturnValue(false);
      expect(order).toEqual(["prepare", "rm", "up"]);
    },
  );

  it("composeUp keeps a failed build from removing anything", () => {
    ps([["neoboard-postgres", "docker"]]);
    mockRun.mockImplementation((c) => {
      if (c.endsWith(" build")) throw new Error("build failed");
      return "";
    });
    expect(() => composeUp()).toThrow("build failed");
    expect(rm()).toEqual([]);
  });

  describe("down --volumes", () => {
    const vols = (names: string) =>
      mockRunOrNull.mockImplementation((c) =>
        c.startsWith("docker volume ls") ? names : "",
      );
    const volRm = () =>
      mockRun.mock.calls
        .map(([c]) => c)
        .filter((c) => c.startsWith("docker volume rm"));

    // Compose 5.7+ skips a volume labelled for another project in `down -v`.
    it("removes the two data volumes still labelled project docker, after down", () => {
      vols("docker_neoboard_pgdata\nfoo_data\ndocker_neoboard_neo4jdata");
      const order: string[] = [];
      mockRun.mockImplementation((c) => {
        if (c.includes("down")) order.push("down");
        if (c.startsWith("docker volume rm")) order.push("rm");
        return "";
      });
      composeDown({ volumes: true });
      expect(volRm()).toEqual([
        "docker volume rm docker_neoboard_pgdata docker_neoboard_neo4jdata",
      ]);
      expect(order).toEqual(["down", "rm"]);
    });

    it("lists by the project label, so another stack's volume is never touched", () => {
      vols("");
      composeDown({ volumes: true });
      const ls = mockRunOrNull.mock.calls
        .map(([c]) => c)
        .find((c) => c.startsWith("docker volume ls"));
      expect(ls).toContain("label=com.docker.compose.project=docker");
      expect(volRm()).toEqual([]);
    });

    it("leaves volumes alone without --volumes", () => {
      vols("docker_neoboard_pgdata");
      composeDown();
      expect(volRm()).toEqual([]);
    });
  });
});
