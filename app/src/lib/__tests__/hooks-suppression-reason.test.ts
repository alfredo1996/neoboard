/**
 * Every `react-hooks/*` suppression says why (#2411): without a reason, a
 * stale closure cannot be told from a deliberate run-once.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..", // __tests__ → lib → src → app → repo root
);

// Group 1 is the body of a line comment, group 2 of a block comment: a disable
// directive, or an `eslint` comment that sets a rule.
const DIRECTIVE =
  /\/\/\s*eslint-disable(?:-next-line|-line)?(?![\w-])(.*)|\/\*\s*eslint(?:-disable(?:-next-line|-line)?(?![\w-])|(?=\s))([\s\S]*?)\*\//g;

/** Line numbers of the directives that turn a hooks rule off without a reason. */
function unreasoned(source: string): number[] {
  return [...source.matchAll(DIRECTIVE)]
    .filter((match) => {
      // ESLint's own separator: two or more dashes standing on their own.
      const [rules, ...reason] = (match[1] ?? match[2]).split(
        /(?:^|\s)-{2,}(?:\s|$)/,
      );
      // No rule named turns every rule off, the hooks ones included.
      const coversHooks = !rules.trim() || rules.includes("react-hooks/");
      return coversHooks && !reason.join("").trim();
    })
    .map((match) => source.slice(0, match.index).split("\n").length);
}

describe("react-hooks suppressions", () => {
  const RULE = "react-hooks/exhaustive-deps";

  it.each([
    `// eslint-disable-next-line ${RULE}`,
    `foo(); // eslint-disable-line ${RULE}`,
    `/* eslint-disable ${RULE} */`,
    `{/* eslint-disable-next-line ${RULE} */}`,
    `/* eslint-disable\n   ${RULE}\n*/`,
    `// eslint-disable-next-line no-console, react-hooks/refs`,
    `// eslint-disable-next-line ${RULE} --`,
    `// eslint-disable-next-line ${RULE} --   `,
    `/* eslint-disable ${RULE} -- */`,
    `// eslint-disable-next-line ${RULE} —- reason`,
    `/* eslint-disable */`,
    `// eslint-disable-next-line`,
    `/* eslint ${RULE}: "off" */`,
  ])("flags %j", (source) => {
    expect(unreasoned(source)).toEqual([1]);
  });

  it.each([
    `// eslint-disable-next-line ${RULE} -- the value is the key`,
    `foo(); // eslint-disable-line ${RULE} -- mount only`,
    `/* eslint-disable ${RULE} --\n   mount only */`,
    `// eslint-disable-next-line no-console`,
    `// eslint-enable ${RULE}`,
  ])("accepts %j", (source) => {
    expect(unreasoned(source)).toEqual([]);
  });

  it("each one under app/src and component/src gives a reason", () => {
    const files = ["app/src", "component/src"].flatMap((root) =>
      readdirSync(join(ROOT, root), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
        .filter((file) => !file.split(sep).includes("__tests__"))
        .map((file) => `${root}/${file}`),
    );
    expect(files).toContain("component/src/charts/base-chart.tsx");
    expect(files).toContain("app/src/components/widget-editor-modal.tsx");

    const found = files.flatMap((file) =>
      unreasoned(readFileSync(join(ROOT, file), "utf8")).map(
        (line) => `${file}:${line}`,
      ),
    );
    expect(found.sort()).toEqual([]);
  });
});
