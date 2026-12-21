import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// #2724: `timeout-minutes` also counts the time a job waits for a runner, and
// macOS runners are scarce, so a 15-minute cap cancelled the darwin-arm64
// binary job before it started and a tag shipped no installer. Textual, like
// ci-triggers.test.mjs: the repo has no YAML parser.
const YML = readFileSync(
  join(new URL("../..", import.meta.url).pathname, ".github/workflows/build-cli-binaries.yml"),
  "utf8",
);

describe("build-cli-binaries timeout (#2724)", () => {
  it("gives darwin entries 60 minutes and keeps linux at 15", () => {
    expect(YML).toMatch(/timeout-minutes: \$\{\{ matrix\.timeout \}\}/);
    const entries = [...YML.matchAll(/- \{ os: (\w+),.*?timeout: (\d+) \}/g)];
    expect(entries.map((m) => [m[1], Number(m[2])])).toEqual([
      ["linux", 15],
      ["linux", 15],
      ["darwin", 60],
      ["darwin", 60],
    ]);
  });
});
