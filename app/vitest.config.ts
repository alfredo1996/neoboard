import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";
import { workspaceSourceAliases } from "../vitest.workspace-source";

export default defineConfig({
  plugins: [tsconfigPaths()],
  resolve: {
    alias: workspaceSourceAliases,
  },
  test: {
    // The graph chart's hierarchical layout takes named imports from dagre,
    // which the root `overrides` pins to a CommonJS release (#2563). Node
    // cannot resolve those; inlined, Vite resolves them as the app's bundler
    // does. All of NVL, because Node would load the layout package itself as
    // soon as one NVL package importing it stayed external.
    // next-auth imports "next/server" with no extension, which Node refuses;
    // inlined, the real Auth.js runs in a test (#2691).
    server: { deps: { inline: [/@neo4j-nvl\//, "next-auth"] } },
    // Cap worker forks at half the machine (#1240). Vitest's default is
    // ~availableParallelism, and each fork here loads jsdom + React + the
    // component library — so on a many-core machine the suite runs out of
    // headroom before it runs out of cores and workers start failing to boot
    // ("Timeout waiting for worker to respond"), taking whole test files with
    // them. Measured on a 10-core box: default = 889s with 96 failures and 9
    // files never collected; at this setting = 37s, everything green.
    //
    // A percentage rather than a fixed number so CI runners (fewer vCPUs)
    // scale down with it instead of inheriting a value tuned for a laptop.
    // Confirmed harmless on CI: the unit job went 8m08s -> 8m20s.
    maxWorkers: "50%",
    // Shuffled deliberately (#1630). Six suites passed only in declaration
    // order — a `mockReturnValue` that outlived its test, an unconsumed
    // `mockReturnValueOnce` queue, a route stub borrowed from the describe
    // above. `vi.clearAllMocks()` clears calls, not implementations, and the
    // repo used it as though it did; `resetAllMocks` appeared nowhere.
    //
    // With order fixed, every one of those was invisible. Shuffling makes the
    // next one fail the run it is introduced in rather than years later. Files
    // stay in order — the leaks found were all within a file, and fork
    // isolation makes cross-file state rare.
    sequence: { shuffle: { tests: true, files: false } },
    coverage: {
      provider: "v8",
      reportsDirectory: "./coverage",
      reporter: ["text", "lcov", "json"],
      // .mjs: plain JavaScript that bare node runs too (lib/db/migrate.mjs, #2019).
      include: ["src/**/*.ts", "src/**/*.tsx", "src/**/*.mjs"],
      exclude: ["src/**/__tests__/**", "src/**/*.d.ts"],
      // Floors, not targets: each sits a few points under the value measured
      // on 2026-09-06, so ordinary churn does not trip them but a real
      // regression does. Nothing enforced coverage before this (#1608) — a
      // package could have halved and every check would still have passed.
      // Raise a floor when the real number rises; never lower one to go green.
      thresholds: {
        statements: 73,
        branches: 66,
        functions: 65,
        lines: 74,
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/__tests__/**/*.test.ts"],
          environment: "node",
          setupFiles: ["./vitest.setup.limiter.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "component",
          include: ["src/**/__tests__/**/*.test.tsx"],
          environment: "jsdom",
          setupFiles: ["./vitest.setup.limiter.ts", "./vitest.setup.tsx"],
          css: true,
        },
      },
    ],
  },
});
