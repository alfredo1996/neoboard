import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Without -v Docker keeps each container's anonymous volumes. Two per run filled
// a developer's Docker disk, which then failed as unrelated test errors (#2810).
describe("the E2E teardown (#2810)", () => {
  const source = readFileSync(
    new URL("../../app/e2e/global-teardown.ts", import.meta.url),
    "utf8",
  );

  it("removes its containers together with their volumes", () => {
    const removals = source.match(/docker rm -[^`]*/g);
    expect(removals).toEqual(["docker rm -fv ${id}"]);
  });
});
