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

// #2587: a test that starts an image Testcontainers has not got pulls it
// mid-test, once, with no retry. Both sides are read from the files.

/** The lines of one job in ci.yml. */
function job(name) {
  const lines = CI.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  const end = lines.findIndex((l, i) => i > start && /^ {2}[a-z0-9-]+:$/.test(l));
  return lines.slice(start, end === -1 ? undefined : end);
}

/** The job's steps, each as its own lines. */
function steps(jobLines) {
  const out = [];
  for (const l of jobLines) {
    if (/^ {6}- /.test(l)) out.push([]);
    out.at(-1)?.push(l);
  }
  return out;
}

const SKIP = new Set(["node_modules", "dist", ".next", "coverage", "storybook-static"]);

/**
 * Every image-shaped literal ("name:1.2-tag") in the files under `dirs` that
 * also mention a `Container(`. A literal held in a constant is found; one built
 * from variables, or in a file with no `Container(`, is not.
 */
function testImages(dirs) {
  const found = new Set();
  for (const d of dirs) {
    const files = readdirSync(join(ROOT, d), { recursive: true }).filter(
      (f) => /\.(ts|tsx|mjs|js)$/.test(f) && !f.split("/").some((p) => SKIP.has(p)),
    );
    for (const f of files) {
      const src = readFileSync(join(ROOT, d, f), "utf8");
      if (!src.includes("Container(")) continue;
      for (const m of src.matchAll(/["'`]([a-z][\w./-]*:\d[\w.-]*)["'`]/g)) {
        found.add(m[1]);
      }
    }
  }
  return found;
}

/** The cleanup image the installed Testcontainers starts before any container. */
function ryukImage() {
  const src = readFileSync(
    join(ROOT, "node_modules/testcontainers/build/reaper/reaper.js"),
    "utf8",
  );
  return src.match(/"(testcontainers\/ryuk:[\w.-]+)"/)?.[1];
}

/** Images a job pre-pulls in a real step that comes before its test step. */
function prePulled(jobLines, testStep) {
  const all = steps(jobLines);
  const at = all.findIndex((s) => s.some((l) => testStep.test(l)));
  expect(at, `no step matching ${testStep} in the job`).toBeGreaterThan(-1);
  return new Set(
    all
      .slice(0, at)
      .filter((s) => !s.some((l) => /^\s+if:/.test(l)))
      .filter((s) => s.some((l) => l.trim() === "source scripts/docker-pull.sh"))
      .flatMap((s) => s.map((l) => l.trim().match(/^pull (\S+)/)?.[1]))
      .filter(Boolean),
  );
}

const UNIT = job("unit-tests");
const E2E = job("e2e");
const serviceImages = (j) =>
  new Set(j.map((l) => l.match(/^\s+image: (\S+)/)?.[1]).filter(Boolean));

// Where each job's tests start containers, and the step that runs them.
const JOBS = [
  {
    name: "unit",
    lines: UNIT,
    dirs: ["connection", "app/src", "cli", "connector-sdk", "component"],
    testStep: /name: Run unit tests/,
  },
  { name: "e2e", lines: E2E, dirs: ["app/e2e"], testStep: /name: Run E2E tests/ },
];

describe("no job pulls an image mid-test (#2587)", () => {
  it.each(JOBS)("$name: finds the test images and services", ({ lines, dirs }) => {
    expect(testImages(dirs).size).toBeGreaterThan(0);
    expect(ryukImage()).toMatch(/^testcontainers\/ryuk:/);
    expect(lines.length).toBeGreaterThan(0);
  });

  it.each(JOBS)(
    "$name: pre-pulls, before the tests, every image they start",
    ({ lines, dirs, testStep }) => {
      const have = new Set([...serviceImages(lines), ...prePulled(lines, testStep)]);
      const missing = [...testImages(dirs), ryukImage()].filter((i) => !have.has(i));
      expect(missing).toEqual([]);
    },
  );

  it("starts no Neo4j community image but the unit job's own service", () => {
    const isCommunity = (i) => /^neo4j:.*-community$/.test(i);
    const service = [...serviceImages(UNIT)].filter(isCommunity);
    expect(service).toHaveLength(1);
    expect(
      [...testImages(JOBS[0].dirs)].filter((i) => isCommunity(i) && i !== service[0]),
    ).toEqual([]);
  });

  it("every step that calls pull sources the helper in that step", () => {
    const callers = steps(CI.split("\n")).filter((s) =>
      s.some((l) => /^\s*pull \S+/.test(l)),
    );
    expect(callers.length).toBeGreaterThanOrEqual(2);
    for (const s of callers) {
      expect(s.map((l) => l.trim())).toContain("source scripts/docker-pull.sh");
    }
  });
});

describe("CI image pulls retry a registry blip (#1922)", () => {
  it("defines the pull helper in scripts/docker-pull.sh", () => {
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
