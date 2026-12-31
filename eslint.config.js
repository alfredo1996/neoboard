import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import nextPlugin from "@next/eslint-plugin-next";
import tseslint from "typescript-eslint";
import vitestPlugin from "@vitest/eslint-plugin";
import jestPlugin from "eslint-plugin-jest";
import { defineConfig, globalIgnores } from "eslint/config";

// Package boundaries (#1879, CLAUDE.md "Three Packages"). Type-only imports are
// forbidden too (`allowTypeImports` unset). The hook .claude/hooks/check-boundaries.sh
// is the early warning; this is the gate. `no-restricted-imports` only sees static
// imports/exports, so `no-restricted-syntax` selectors cover `import("x")` and
// `import("x").T` type queries. No other block sets `no-restricted-syntax`; a
// later one for these globs would replace this one wholesale, so merge into it.
// Selector regexes avoid a literal "/" (esquery cannot parse one): \x2f.
function rel(name) {
  return `^\\.\\.\\x2f(.*\\x2f)?${name}(\\x2f|$)`;
}
function pkg(name) {
  return `^${name}(\\x2f|$)`;
}
function boundary({ files, groups }) {
  return {
    files,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: groups.map(({ patterns, message }) => ({
            group: patterns,
            message,
          })),
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...groups.flatMap(({ regex, message }) => {
          return [
            {
              selector: `ImportExpression > Literal.source[value=/${regex}/]`,
              message,
            },
            {
              selector: `TSImportType > Literal.source[value=/${regex}/]`,
              message,
            },
            // import(`x`); a template with substitutions cannot be checked statically.
            {
              selector: `ImportExpression > TemplateLiteral.source[expressions.length=0] > TemplateElement[value.cooked=/${regex}/]`,
              message,
            },
          ];
        }),
      ],
    },
  };
}
const BOUNDARY_ERR = (from, to) =>
  `${from}/ must not import from ${to}/ (#1879).`;
const REACT = {
  patterns: ["react", "react/*", "react-dom", "react-dom/*"],
  regex: "^react(-dom)?(\\x2f|$)",
};
function boundaryBlocks() {
  return [
    boundary({
      files: ["component/src/**/*.{ts,tsx}"],
      groups: [
        {
          patterns: [
            "@neoboard/connection",
            "@neoboard/connection/*",
            "../**/connection",
            "@/connection",
            "@/connection/*",
          ],
          regex: `${pkg("@neoboard\\x2fconnection")}|${rel("connection")}|^@\\x2fconnection(\\x2f|$)`,
          message: BOUNDARY_ERR("component", "connection"),
        },
        {
          patterns: ["../**/app", "@/app", "@/app/*"],
          regex: `${rel("app")}|^@\\x2fapp(\\x2f|$)`,
          message: BOUNDARY_ERR("component", "app"),
        },
      ],
    }),
    boundary({
      files: ["connection/src/**/*.{ts,tsx}"],
      groups: [
        {
          ...REACT,
          message:
            "connection/ must not import React (.claude/CLAUDE.md, Architecture).",
        },
        {
          patterns: [
            "@neoboard/components",
            "@neoboard/components/*",
            "../**/component",
          ],
          regex: `${pkg("@neoboard\\x2fcomponents")}|${rel("component")}`,
          message: BOUNDARY_ERR("connection", "component"),
        },
        {
          patterns: ["../**/app"],
          regex: rel("app"),
          message: BOUNDARY_ERR("connection", "app"),
        },
      ],
    }),
    boundary({
      files: ["connector-sdk/src/**/*.{ts,tsx}"],
      groups: [
        { ...REACT, message: "connector-sdk/ must not import React (#1879)." },
        {
          patterns: [
            "@neoboard/connection",
            "@neoboard/connection/*",
            "@neoboard/components",
            "@neoboard/components/*",
            "../**/app",
            "../**/component",
            "../**/connection",
          ],
          regex: `${pkg("@neoboard\\x2f(connection|components)")}|${rel("(app|component|connection)")}`,
          message:
            "connector-sdk/ is the public contract and imports no sibling package (#1879).",
        },
      ],
    }),
  ];
}

// Under a sub-path (`BASE_PATH`, #2691) Next prefixes <Link>, the router and
// redirect(), and instrumentation-client.ts prefixes fetch("/api/…"). Every
// other address written by hand asks the host's root, so app/src refuses a
// literal one; `withBase()` from lib/base-path is the way through. "//host" is
// another site, not the root.
function subPathBlock() {
  const rootRelative = "value=/^\\x2f($|[^\\x2f])/";
  const rawRootRelative = "value.raw=/^\\x2f($|[^\\x2f])/";
  /**
   * The ways to write one, as children of `parent` in the field `field`: a
   * string or template, either branch of a ternary, the head of a `+`. A name
   * holding the address is not followed: that needs data flow.
   */
  const literal = (parent, field = "") => {
    const written = (at, position) => [
      `${at} > Literal${position}[${rootRelative}]`,
      `${at} > TemplateLiteral${position} > TemplateElement:first-child[${rawRootRelative}]`,
    ];
    const joined = `${parent} > BinaryExpression${field}[operator='+']`;
    return [
      ...written(parent, field),
      ...[".consequent", ".alternate"].flatMap((branch) =>
        written(`${parent} > ConditionalExpression${field}`, branch),
      ),
      ...written(joined, ".left"),
      ...written(`${joined} > BinaryExpression.left`, ".left"),
    ];
  };
  const attribute = (owner) =>
    [owner, `${owner} > JSXExpressionContainer`].flatMap((p) => literal(p));
  const firstArgument = (node) => literal(node, ".arguments:first-child");
  const element = (names, attr) =>
    `JSXOpeningElement[name.name=/^(${names})$/] > JSXAttribute[name.name='${attr}']`;
  const global = "/^(window|globalThis|self)$/";
  const location = (node, side) =>
    [`${side}name='location'`, `${side}property.name='location'`].map(
      (at) => `${node}[${at}]`,
    );
  // Assumes a literal http(s):// base is another service: our origin is only known at run time.
  const ownURL =
    "NewExpression[callee.name='URL']:not([arguments.1.value=/^https?:\\x2f\\x2f/i])";
  const selectors = [
    ...attribute(element("a|ListRow", "href")),
    ...attribute(element("img|Image|iframe|source|video|audio|embed", "src")),
    ...attribute(element("form", "action")),
    ...literal(
      "JSXAttribute[name.name='breadcrumb'] Property[key.name='href']",
    ),
    ...literal(
      "CallExpression[callee.name=/^sign(In|Out)$/] Property[key.name=/^(callbackUrl|redirectTo)$/]",
    ),
    ...[
      `CallExpression[callee.object.name=${global}][callee.property.name='open']`,
      "CallExpression[callee.name='open']",
      "CallExpression[callee.property.name='sendBeacon']",
      "NewExpression[callee.name=/^(EventSource|Request|Worker|SharedWorker)$/]",
      // Handed to these as a URL object, Next adds no prefix either.
      `CallExpression[callee.name='fetch'] > ${ownURL}`,
      `CallExpression[callee.property.name='redirect'] > ${ownURL}`,
    ].flatMap(firstArgument),
    // XMLHttpRequest.open(method, address).
    ...literal(
      "CallExpression[callee.property.name='open'][arguments.0.value=/^(GET|POST|PUT|PATCH|DELETE|HEAD)$/]",
      ".arguments:nth-child(2)",
    ),
    // instrumentation-client.ts prefixes "/api/…" and nothing else.
    "CallExpression[callee.name='fetch'] > Literal.arguments:first-child[value=/^\\x2f(?!api\\x2f|\\x2f)/]",
    ...location(
      "CallExpression[callee.property.name=/^(assign|replace)$/]",
      "callee.object.",
    ).flatMap(firstArgument),
    ...[
      ...location(
        "AssignmentExpression[left.property.name='href']",
        "left.object.",
      ),
      `AssignmentExpression[left.object.name=${global}][left.property.name='location']`,
      "AssignmentExpression[left.name='location']",
    ].flatMap((assignment) => literal(assignment, ".right")),
  ];
  return {
    files: ["app/src/**/*.{ts,tsx}"],
    ignores: ["**/__tests__/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...selectors.map((selector) => ({
          selector,
          message:
            "This address leaves the sub-path the app may be built for: wrap it in withBase() from @/lib/base-path (#2691).",
        })),
      ],
    },
  };
}

export default defineConfig([
  globalIgnores([
    "**/dist",
    "**/.next",
    "**/node_modules",
    // Built Storybook output. Build artifact, same category as dist/.next —
    // it is bundled third-party code and linting it reports on nothing anyone
    // wrote.
    "**/storybook-static",
    "**/coverage",
    "**/*.d.ts",
    ".claude",
    // Playwright specs. Deliberate, and recorded rather than implied: they run
    // under their own tsconfig and use globals this config does not model.
    // Revisit with its own config block rather than by deleting this line.
    "**/e2e",
    // Astro docs site — its own toolchain, checked by `astro check`.
    "docs",
    // Vendored upstream source, modified locally. Excluded from SonarCloud
    // coverage for the same reason; linting it would report on code we did not
    // write and cannot cleanly fix.
    "component/src/lib/cypher-lang",
    // Local cache written by the design-sync tool. Not source, not tracked —
    // without this, `npm run lint` reports hundreds of errors from generated
    // preview files on any machine that has run design-sync (#1253).
    ".design-sync",
  ]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
    ],
    rules: {
      // eslint-plugin-react-hooks v7 ships React Compiler rules at "error".
      // They flag 20 real sites across the chart internals (graph-chart,
      // map-chart, base-chart, useGraphExploration, creatable-combobox) whose
      // fixes are genuine refactors of the most complex components in the
      // library — not something to couple to a lint-config change (#1547).
      //
      // "warn", NOT "off": the signal is kept and the sites stay visible. The
      // full list is tracked separately; when they are fixed these go back to
      // "error". The gantt `Date.now()`-during-render one in particular is a
      // real render-purity bug.
      "react-hooks/refs": "warn",
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      // The `_` prefix is already the convention in this codebase for a
      // parameter that exists to satisfy a signature — test doubles matching a
      // library's callback shape, mostly. Honour it rather than editing those
      // call sites to satisfy a default the code never agreed to.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  {
    // Vendored shadcn source, kept in its upstream formatting.
    //
    // `actionTypes` is a `const` object whose only use is `typeof actionTypes`,
    // which no-unused-vars reports. The obvious fix — declare it as a type — is
    // correct and was written, then reverted: this file is not prettier-
    // formatted (upstream shadcn omits semicolons), so touching a single line
    // makes lint-staged reflow all 189 of them. In a file at 33% coverage that
    // turns the whole thing into uncovered "new code" and fails the PR gate,
    // for a change that alters no behaviour.
    //
    // Suppressed here rather than in the file so it stays byte-identical to
    // upstream. Fixing it properly means covering the hook first (#1565).
    files: ["component/src/hooks/use-toast.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
  {
    // `connection/__tests__` only — NOT test code in general.
    //
    // 145 pre-existing sites here use `any` (fixtures and callback generics)
    // and `require()` (Jest lazy/mocked imports). Both are idiomatic in this
    // suite, which had never been linted before #1547.
    //
    // Scoped this narrowly on purpose. CLAUDE.md says "No `any` without a
    // comment explaining why", and `app/`'s tests already honour that with
    // per-site disables. Relaxing the rule for all test files would silently
    // lower a bar that package already meets, and would have deleted ~100
    // deliberate opt-out comments across app/. Clearing this exception is
    // tracked separately.
    files: ["connection/__tests__/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    // Storybook stories call hooks inside `render`, which the rule cannot see
    // as a component because it is not capitalised. Storybook does render it
    // as one, so the 63 reports are not latent bugs — but the fix (extracting
    // a named component per story, as chart-options-panel.stories.tsx already
    // does) is 63 mechanical edits and does not belong in a lint-config
    // change. "warn" keeps them visible; tracked separately (#1547).
    files: ["**/stories/**/*.{ts,tsx}", "**/*.stories.{ts,tsx}"],
    rules: {
      "react-hooks/rules-of-hooks": "warn",
    },
  },
  {
    // Test files were entirely unlinted for test-specific anti-patterns until
    // #1608's coverage audit, which found 24 vacuous assertions and 7 tests
    // exercising their own mocks. These rules catch the class mechanically, so
    // the 25th cannot land — the same approach as the dependency ratchet in
    // #1595.
    //
    // `prefer-called-with` is the one that matters most here: asserting
    // `toHaveBeenCalled()` without asserting the arguments is exactly how the
    // API route tests appeared to verify tenant scoping without doing so
    // (#1607).
    files: [
      "app/**/*.test.{ts,tsx}",
      "component/**/*.test.{ts,tsx}",
      "cli/**/*.test.ts",
      // The sixth test root: `npm run verify` runs these and `npm run lint`
      // reported on none of them — including the ratchet that exists to
      // guarantee every package is linted (#1633).
      "scripts/__tests__/**/*.{ts,mjs}",
    ],
    plugins: { vitest: vitestPlugin },
    rules: {
      // expectTypeOf is Vitest's type-level assertion — a real assertion the
      // rule does not know by name.
      "vitest/expect-expect": [
        "error",
        { assertFunctionNames: ["expect", "expectTypeOf"] },
      ],
      // Vitest accepts a custom message as the second argument — the rule's
      // default of 1 is Jest's limit, and the messages here are load-bearing
      // (tenant-scope.test.ts explains how to fix a violation).
      "vitest/valid-expect": ["error", { maxArgs: 2 }],
      "vitest/no-identical-title": "error",
      "vitest/no-focused-tests": "error",
      "vitest/no-disabled-tests": "warn",
      "vitest/no-conditional-expect": "warn",
      // prefer-called-with is deliberately ABSENT. It is the rule this
      // codebase most needs — asserting toHaveBeenCalled() without the
      // arguments is how the route tests appeared to check tenant scoping
      // (#1607) — but its autofix rewrites `toHaveBeenCalled()` into
      // `toHaveBeenCalledWith()`, which asserts "called with NO arguments".
      // This repo's pre-commit hook runs `eslint --fix`, so enabling it even
      // as a warning silently turned three passing assertions into failing
      // ones. The 115 instances are tracked as a cleanup instead.
    },
  },
  {
    // The two jest packages get the equivalent rules.
    // Matches what each runner actually collects, not what its files are
    // named. connection/jest.config.js takes ANY .ts under __tests__, so 25 of
    // its 43 suites carry no `.test.ts` suffix — and under the old glob they
    // got none of these rules. An `it.only` in one of them silenced its whole
    // file while `npm run lint` stayed green (#1633).
    files: ["connection/__tests__/**/*.ts", "connector-sdk/__tests__/**/*.ts"],
    plugins: { jest: jestPlugin },
    rules: {
      "jest/expect-expect": "error",
      "jest/valid-expect": "error",
      "jest/no-identical-title": "error",
      "jest/no-focused-tests": "error",
      "jest/no-disabled-tests": "warn",
      "jest/no-conditional-expect": "warn",
    },
  },
  {
    // The conformance suites build their cases elsewhere and run them as
    // `test(c.name, c.run)`; the assertions are inside `c.run`, which the rule
    // cannot see through. Real coverage, invisible indirection.
    files: ["connection/__tests__/conformance/*.test.ts"],
    plugins: { jest: jestPlugin },
    rules: { "jest/expect-expect": "off" },
  },
  {
    // Next.js rules apply to the Next.js app only. Applying them repo-wide
    // flagged `connection/src/schema/{neo4j,pg}-schema.ts` for assigning to a
    // variable named `module` — a plain Node library where that name is
    // ordinary, and a rule about Next's bundler that cannot apply there.
    files: ["app/**/*.{ts,tsx}"],
    plugins: {
      "@next/next": nextPlugin,
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
    },
  },
  ...boundaryBlocks(),
  subPathBlock(),
]);
