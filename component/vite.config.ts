/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { fileURLToPath } from "node:url";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
const dirname =
  typeof __dirname !== "undefined"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

// One browser project per colour scheme: the preview decorator follows
// prefers-color-scheme, so the dark project renders every story in dark.
// CI ran light only, so a dark-only failure was invisible (#2248).
function storybookProject(name: string, colorScheme: "light" | "dark") {
  return {
    extends: true,
    plugins: [
      // The plugin will run tests for the stories defined in your Storybook config
      // See options at: https://storybook.js.org/docs/next/writing-tests/integrations/vitest-addon#storybooktest
      storybookTest({
        configDir: path.join(dirname, ".storybook"),
      }),
    ],
    test: {
      name,
      browser: {
        enabled: true,
        headless: true,
        provider: playwright({ contextOptions: { colorScheme } }),
        // Desktop width: at the 414 px default the sidebar stories render
        // their rail, so axe never saw the expanded sidebar (#2225).
        viewport: { width: 1280, height: 800 },
        instances: [{ browser: "chromium" as const }],
      },
      setupFiles: [".storybook/vitest.setup.ts"],
      // Read by the setup file's guard: the scheme this project means to run.
      provide: { colorScheme },
    },
  };
}

// More info at: https://storybook.js.org/docs/next/writing-tests/integrations/vitest-addon
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    lib: {
      entry: path.resolve(__dirname, "src/index.ts"),
      name: "NeoboardComponents",
      formats: ["es", "umd"],
      fileName: (format) => `neoboard-components.${format}.js`,
    },
    rollupOptions: {
      external: ["react", "react-dom"],
      output: {
        globals: {
          react: "React",
          "react-dom": "ReactDOM",
        },
      },
    },
  },
  test: {
    // See app/vitest.config.ts — same cap, same reason (#1240). This package
    // is the more exposed of the two: the `storybook` project drives a real
    // Chromium instance, and the NVL/WebGL graph stories are the first thing
    // to time out when the machine is saturated (#1469).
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
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        // Test helpers and fixtures under __tests__ (echarts-mock.ts, the
        // connector-output fixture) are test code, not coverable source —
        // the same rule app/vitest.config.ts applies (#1636).
        "src/**/__tests__/**",
        "src/**/*.stories.*",
        "src/**/*.d.ts",
      ],
      // Floors, not targets: each sits a few points under the value measured
      // on 2026-09-06, so ordinary churn does not trip them but a real
      // regression does. Nothing enforced coverage before this (#1608) — a
      // package could have halved and every check would still have passed.
      // Raise a floor when the real number rises; never lower one to go green.
      thresholds: {
        statements: 83,
        branches: 80,
        functions: 82,
        lines: 85,
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          setupFiles: ["./vitest.setup.ts"],
          css: true,
          // Inlined so a test can replace the NVL class the React wrapper builds,
          // and so the layout's named imports from CommonJS dagre resolve as
          // the app's bundler resolves them.
          server: {
            deps: {
              inline: ["@neo4j-nvl/react", "@neo4j-nvl/layout-workers"],
            },
          },
        },
      },
      storybookProject("storybook", "light"),
      storybookProject("storybook-dark", "dark"),
    ],
  },
});
