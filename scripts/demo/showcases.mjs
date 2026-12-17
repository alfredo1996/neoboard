/**
 * Showcase manifest — single source of truth for demo seed content.
 *
 * Consumed by:
 *   - cli/src/commands/demo.ts (list / seed / reset subcommands)
 *   - scripts/seed-demo.mjs (iteration + --only filter)
 */

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Canonical list of demo showcases. Order here is the order printed by
 * `neoboard demo list` and the order used when seeding without `--only`.
 */
export const SHOWCASES = [
  {
    key: "movie-highlights",
    label: "Movie Highlights",
    description:
      "The movie graph on Neo4j and PostgreSQL side by side, filtered by one actor — co-star network, filmography, KPIs, top actors, filming map, release trend, and top reviews.",
    jsonPath: join(__dirname, "movie-highlights.json"),
  },
  {
    key: "chart-gallery",
    label: "Chart Gallery",
    description: "One page per chart type the picker offers.",
    jsonPath: join(__dirname, "chart-gallery.json"),
  },
  {
    key: "click-actions",
    label: "Click Actions",
    description: "Interactive examples, one page per supported click-action type.",
    jsonPath: join(__dirname, "click-actions.json"),
  },
  {
    key: "transformations",
    label: "Transformations",
    description: "Before/after side-by-side for filter, sort, group, calculated column, rename and limit, each done in the query.",
    jsonPath: join(__dirname, "transformations.json"),
  },
  {
    key: "rule-based-styling",
    label: "Rule-Based Styling",
    description: "One page per stylable chart, each with 2–3 rules on realistic thresholds.",
    jsonPath: join(__dirname, "rule-based-styling.json"),
  },
  {
    key: "chart-playground",
    label: "Chart Playground",
    description: "Interactive sandbox — every chart with knobs to fiddle.",
    jsonPath: join(__dirname, "chart-playground.json"),
  },
  {
    key: "chart-reference",
    label: "Chart Reference",
    description:
      "Exhaustive customization reference — one page per chart type, all options demonstrated.",
    jsonPath: join(__dirname, "chart-reference.json"),
  },
  {
    key: "model-layer",
    label: "Model Layer",
    description:
      "The Movies model at work: Person and Movie are concepts that span Neo4j and PostgreSQL, and one selector started from each filters Cypher and SQL widgets side by side.",
    jsonPath: join(__dirname, "model-layer.json"),
    // Seeded first: the names, hidden columns and concepts the dashboard reads.
    ontologyPath: join(__dirname, "movies-model.json"),
  },
];

/** Set of valid showcase keys for fast lookup + validation. */
export const SHOWCASE_KEYS = new Set(SHOWCASES.map((s) => s.key));

/**
 * Parses a comma-separated `--only` string into a validated list of showcase keys.
 *
 * @param {string | undefined} raw - raw CLI value, e.g. "chart-gallery,click-actions"
 * @returns {string[] | undefined} parsed keys, or undefined if raw is empty
 * @throws if any key is not a known showcase
 */
export function parseOnlyFlag(raw) {
  if (!raw) return undefined;
  const keys = raw
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  const invalid = keys.filter((k) => !SHOWCASE_KEYS.has(k));
  if (invalid.length > 0) {
    const valid = [...SHOWCASE_KEYS].join(", ");
    throw new Error(
      `Unknown showcase key(s): ${invalid.join(", ")}. Valid keys: ${valid}`,
    );
  }
  return keys;
}

/**
 * Portable connection key (a showcase JSON's `connections`) → the id of the
 * connection `scripts/seed-demo.mjs` created for it. The import throws on an
 * unmapped key, so a showcase may only use keys listed here.
 *
 * @param {{ neo4j: string, postgresMovies: string, ecommerceRead: string, ecommerceWrite: string }} ids
 * @returns {Record<string, string>}
 */
export function buildConnectionMap(ids) {
  return {
    conn_neo4j: ids.neo4j,
    conn_postgres_movies: ids.postgresMovies,
    conn_postgres_read: ids.ecommerceRead,
    conn_postgres_write: ids.ecommerceWrite,
  };
}
