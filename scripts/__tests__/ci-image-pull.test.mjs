import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// #1922: one Docker Hub connection reset during the E2E job's image pre-pull
// failed a whole shard before any test ran. Every pull now goes through a
// `pull()` helper that retries. Textual, like release-workflow.test.mjs: the
// repo has no YAML parser, and the helper is plain shell inside a `run:` block.

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const WORKFLOWS = join(ROOT, ".github/workflows");
const CI = readFileSync(join(WORKFLOWS, "ci.yml"), "utf8");

/** The `pull() { … }` function as written in scripts/docker-pull.sh, dedented. */
function pullHelper() {
  const file = join(ROOT, "scripts/docker-pull.sh");
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => /^\s*pull\(\) \{\s*$/.test(l));
  if (start === -1) return null;
  const indent = lines[start].match(/^\s*/)[0];
  const end = lines.findIndex((l, i) => i > start && l === `${indent}}`);
  return lines
    .slice(start, end + 1)
    .map((l) => l.slice(indent.length))
    .join("\n");
}

/**
 * Run the helper with `docker` failing `failures` times before it succeeds
 * (Infinity: never) and `sleep` stubbed out. Returns the exit status, how many
 * pulls it tried and what it printed.
 */
function runPull(failures) {
  const script = `
    tries=0
    docker() { tries=$((tries + 1)); [ "$tries" -gt ${failures === Infinity ? 999 : failures} ]; }
    sleep() { :; }
    ${pullHelper()}
    pull neo4j:5.26-community
    status=$?
    echo "TRIES=$tries"
    exit $status
  `;
  const { status, stdout } = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
  });
  return {
    status,
    tries: Number(stdout.match(/TRIES=(\d+)/)?.[1]),
    stdout,
  };
}

// #2587: the unit job's connection tests started images that Testcontainers
// pulled mid-test, once, with no retry. Both sides are read from the files.

/** The lines of one job in ci.yml. */
function job(name) {
  const lines = CI.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  const end = lines.findIndex((l, i) => i > start && /^ {2}[a-z0-9-]+:$/.test(l));
  return lines.slice(start, end === -1 ? undefined : end);
}

/** Every image a connection test starts: `Container("image:tag")`. */
function testImages() {
  const dir = join(ROOT, "connection/__tests__");
  const files = readdirSync(dir, { recursive: true }).filter((f) =>
    f.endsWith(".ts"),
  );
  return new Set(
    files.flatMap((f) =>
      [
        ...readFileSync(join(dir, f), "utf8").matchAll(
          /Container\(\s*"([^"\s]+:[^"\s]+)"/g,
        ),
      ].map((m) => m[1]),
    ),
  );
}

const UNIT = job("unit-tests");
const SERVICE_IMAGES = new Set(
  UNIT.map((l) => l.match(/^\s+image: (\S+)/)?.[1]).filter(Boolean),
);
const isCommunity = (i) => /^neo4j:.*-community$/.test(i);

describe("the unit job does not pull images mid-test (#2587)", () => {
  it("finds the images the connection tests start and the job's services", () => {
    expect(testImages().size).toBeGreaterThan(0);
    expect(SERVICE_IMAGES.size).toBeGreaterThan(0);
  });

  it("pre-pulls, before the tests, every test image that is not a service", () => {
    const testStep = UNIT.findIndex((l) => l.includes("Run unit tests"));
    const pulled = new Set(
      UNIT.slice(0, testStep)
        .map((l) => l.trim().match(/^pull (\S+)/)?.[1])
        .filter(Boolean),
    );
    const missing = [...testImages()].filter(
      (i) => !SERVICE_IMAGES.has(i) && !pulled.has(i),
    );
    expect(missing).toEqual([]);
  });

  it("pulls through the retrying helper", () => {
    expect(UNIT.join("\n")).toContain("source scripts/docker-pull.sh");
  });

  it("starts no Neo4j community image but the job's own service", () => {
    const service = [...SERVICE_IMAGES].filter(isCommunity);
    expect(service).toHaveLength(1);
    expect(
      [...testImages()].filter((i) => isCommunity(i) && i !== service[0]),
    ).toEqual([]);
  });
});

describe("CI image pulls retry a registry blip (#1922)", () => {
  it("defines the pull helper in ci.yml", () => {
    expect(pullHelper()).not.toBeNull();
  });

  it("never pulls an image except through the helper", () => {
    const bare = readdirSync(WORKFLOWS)
      .filter((f) => f.endsWith(".yml"))
      .flatMap((f) =>
        readFileSync(join(WORKFLOWS, f), "utf8")
          .split("\n")
          .map((line, i) => ({ where: `${f}:${i + 1}`, line: line.trim() }))
          // A line that runs a pull (not a comment or a message about one)…
          .filter(({ line }) => /^docker pull\b/.test(line))
          // …other than the helper's own pull of "$1".
          .filter(({ line }) => !line.startsWith('docker pull "$1"')),
      );
    expect(bare).toEqual([]);
  });

  it("succeeds when a pull fails twice and then works", () => {
    const run = runPull(2);
    expect(run.status).toBe(0);
    expect(run.tries).toBe(3);
  });

  it("gives up after three tries, saying so", () => {
    const run = runPull(Infinity);
    expect(run.status).not.toBe(0);
    expect(run.tries).toBe(3);
    expect(run.stdout).toContain(
      "::error::docker pull neo4j:5.26-community failed",
    );
  });
});
