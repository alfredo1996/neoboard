/**
 * `npm run verify` is read as "CI will be green". What it leaves out it has to
 * say (#2603), and a workspace added to the repo must not be left out of
 * `test`, `typecheck` or CI's type-check job without anyone noticing (#1628).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../${path}`, import.meta.url)),
    "utf8",
  );

const { workspaces, scripts } = JSON.parse(read("package.json")) as {
  workspaces: string[];
  scripts: Record<string, string>;
};

/** A root script as the commands it runs, `npm run x` followed to the end. */
const expand = (name: string): string[] =>
  scripts[name].split("&&").flatMap((part) => {
    const command = part.trim();
    const nested = /^npm (?:run ([\w:-]+)|(test))$/.exec(command);
    return nested ? expand(nested[1] ?? nested[2]) : [command];
  });

const tested = (commands: string[]) =>
  commands.flatMap((c) => /^npm -w (\S+) run test$/.exec(c)?.[1] ?? []);

const sorted = (names: Iterable<string>) => [...names].sort();

const typechecks = (commands: string[]) =>
  sorted(commands.filter((c) => /^npm -w \S+ exec tsc /.test(c)));

describe("npm run verify", () => {
  const commands = expand("verify");
  const message = commands.at(-1) ?? "";
  const ran = new Set(tested(commands));
  const notRun = sorted(workspaces.filter((w) => !ran.has(w)));

  it("ends by naming exactly the workspace suites it did not run", () => {
    expect(message).toMatch(/^echo /);
    // The list alone: the command in brackets names a workspace too.
    const list = /Not run here: ([^(]+) \(/.exec(message)?.[1] ?? "";
    expect(sorted(list.split(", "))).toEqual(notRun);
  });

  it("ends with the command for exactly those suites", () => {
    const named = [...message.matchAll(/npm -w ([\w-]+) run test\b/g)];
    expect(sorted(named.map((m) => m[1]))).toEqual(notRun);
  });
});

describe("every workspace", () => {
  it("has its suite in npm test", () => {
    expect(sorted(tested(expand("test")))).toEqual(sorted(workspaces));
  });

  it("is type-checked by npm run typecheck", () => {
    const names = typechecks(expand("typecheck")).map((c) => c.split(" ")[2]);
    expect(names).toEqual(sorted(workspaces));
  });

  it("is type-checked in CI with the same commands", () => {
    const job = /^ {2}typecheck:\n([\s\S]*?)^ {2}[\w-]+:$/m.exec(
      read(".github/workflows/ci.yml"),
    )?.[1];
    const runs = [...(job ?? "").matchAll(/^ +run: (.+)$/gm)].map((m) => m[1]);
    expect(typechecks(runs)).toEqual(typechecks(expand("typecheck")));
  });
});
