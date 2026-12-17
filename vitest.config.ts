import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { workspaceSourceAliases } from "./vitest.workspace-source";

// The scripts suite (`npm run test:scripts`) runs from the repo root (#1878).
// `@/` is the app's alias, for a script test that reads an app module which
// imports through it (the ontology parser, #2600).
export default defineConfig({
  resolve: {
    alias: [
      ...workspaceSourceAliases,
      { find: /^@\//, replacement: fileURLToPath(new URL("./app/src/", import.meta.url)) },
    ],
  },
});
