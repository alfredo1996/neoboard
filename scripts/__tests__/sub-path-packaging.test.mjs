import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * #2691 — `BASE_PATH` is read when the image is built, so the Dockerfile takes
 * it as a build argument and the production compose files pass it on.
 */

const read = (path) =>
  readFileSync(
    fileURLToPath(new URL(`../../${path}`, import.meta.url)),
    "utf8",
  );

describe("building the image under a sub-path (#2691)", () => {
  const [, build = "", runner = ""] = read("Dockerfile").split(
    /^# ---- (?:build|runner)\b.*$/m,
  );

  it("the build stage has BASE_PATH before `next build`", () => {
    const arg = build.search(/^ARG BASE_PATH=?$/m);
    const env = build.search(/^ENV BASE_PATH=\$BASE_PATH$/m);
    expect(arg).toBeGreaterThan(-1);
    expect(env).toBeGreaterThan(arg);
    expect(env).toBeLessThan(build.indexOf("npm run build"));
  });

  it("the health check asks under the path the image was built for", () => {
    expect(runner).toMatch(/^ARG BASE_PATH=?$/m);
    expect(runner).toMatch(/^ENV NEXT_PUBLIC_BASE_PATH=\$BASE_PATH$/m);
    expect(runner).toContain(
      "http://127.0.0.1:3000$NEXT_PUBLIC_BASE_PATH/api/health",
    );
  });

  it.each([
    "docker/docker-compose.prod.yml",
    "docker/docker-compose.prod-full.yml",
  ])("%s passes BASE_PATH to the build, empty by default", (file) => {
    expect(read(file)).toMatch(
      /^ {6}args:\n {8}BASE_PATH: \$\{BASE_PATH:-\}$/m,
    );
  });
});
