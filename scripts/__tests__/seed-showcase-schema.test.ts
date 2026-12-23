import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { neoboardExportSchema } from "../../app/src/lib/dashboard/dashboard-import";
import { COLOR_PALETTES } from "../../component/src/charts/palettes";
import { CHART_TYPES } from "../../app/src/plugins/chart-types";
import { DISABLED_CHART_TYPES } from "../../app/src/plugins/disabled-chart-types";
import { SHOWCASES, buildConnectionMap } from "../demo/showcases.mjs";
import { parseOntologyFile } from "../../app/src/lib/ontology/import-export";
import { sanitizeSandbox } from "../../component/src/components/composed/chart-options/iframe-sandbox";

/**
 * #1515 — demo content, validated against the schema the app actually enforces.
 *
 * `scripts/demo/import-dashboard.mjs` validates the same files at seed time,
 * but against its own hand-mirrored copy of the schema, and only when someone
 * runs the demo. This is the check that runs on every `npm run verify`, and
 * the only one that uses the app's real schema — a plain ESM script cannot
 * import the TypeScript module, but a test can.
 *
 * This replaces `scripts/validate-seed-data.ts`, which was dead from
 * 2026-04-07: it imported `app/src/lib/dashboard-import`, which #438 moved to
 * `app/src/lib/dashboard/dashboard-import`, and built its subjects from eight
 * `buildX` exports that `seed-demo.mjs` dropped when demo content moved to
 * JSON showcases. It also ran in no npm script and no CI job, so nothing
 * reported that it had stopped working — which is why the demo drifted
 * undetected for four months.
 *
 * Living here rather than as a revived script is deliberate: `test:scripts`
 * already runs `scripts/__tests__` inside `npm run verify`, so this needs no
 * bespoke npm script and no CI wiring to rot again.
 */

function readShowcase(jsonPath: string): unknown {
  return JSON.parse(readFileSync(jsonPath, "utf-8"));
}

/** Every chartType a seed declares, in file order. */
const chartTypesIn = (text: string): string[] =>
  [...text.matchAll(/"chartType":\s*"([^"]+)"/g)].map((m) => m[1]);

const unregistered = (types: string[]): string[] =>
  types.filter((t) => !(CHART_TYPES as readonly string[]).includes(t));

/** #1722 — a type the picker hides (radar) would show demo users a chart they cannot add. */
const hiddenFromPicker = (types: string[]): string[] =>
  types.filter((t) => DISABLED_CHART_TYPES.has(t));

describe("demo showcases validate against the app's export schema", () => {
  // Guards the sweep itself: an empty manifest would make the per-showcase
  // tests below vanish, and a suite that generates no cases passes.
  it("has showcases to check", () => {
    expect(SHOWCASES.length).toBeGreaterThan(0);
  });

  // Every seed is clean, so the per-file checks below only ever expect [].
  // Pin the detector itself: it must flag a hidden type in both the
  // pretty-printed JSON and compact SQL forms, and spare a picker type.
  it("flags a hidden type and spares a picker type", () => {
    expect(
      hiddenFromPicker(
        chartTypesIn(
          '"chartType": "radar" "chartType":"choropleth" "chartType": "bar"',
        ),
      ),
    ).toEqual(["radar"]);
  });

  // #1722 — the gallery no longer has a page per registered type (radar is
  // registered but hidden), so a stated page count drifts silently.
  it("states no page count a showcase does not have", () => {
    for (const showcase of SHOWCASES) {
      const json = readShowcase(showcase.jsonPath) as {
        dashboard: { description?: string };
        layout: { pages: unknown[] };
      };
      const claims = [showcase.description, json.dashboard.description ?? ""]
        .flatMap((text) => [...text.matchAll(/\b(\d+) pages\b/g)])
        .map((m) => Number(m[1]));
      for (const n of claims) {
        expect(n, showcase.key).toBe(json.layout.pages.length);
      }
    }
  });

  for (const showcase of SHOWCASES) {
    describe(showcase.key, () => {
      it("has a readable jsonPath", () => {
        // Catches a manifest entry pointing at a deleted or renamed file —
        // exactly the drift this suite exists for.
        expect(() => readFileSync(showcase.jsonPath, "utf-8")).not.toThrow();
      });

      it("is valid JSON", () => {
        expect(() => readShowcase(showcase.jsonPath)).not.toThrow();
      });

      it("uses only registered chart types", () => {
        // The schema accepts any chartType string; the app renders an
        // unregistered one as an "Unknown chart type" tile (#1687).
        expect(
          unregistered(chartTypesIn(readFileSync(showcase.jsonPath, "utf-8"))),
        ).toEqual([]);
      });

      it("uses no chart type hidden from the picker", () => {
        expect(
          hiddenFromPicker(
            chartTypesIn(readFileSync(showcase.jsonPath, "utf-8")),
          ),
        ).toEqual([]);
      });

      // #1685 dropped the carto-light / carto-dark presets; any string that
      // is not "osm"/"none" now reaches Leaflet verbatim, so a leftover
      // preset name renders a blank basemap of 404s against the app origin.
      it("names no removed tile-layer preset", () => {
        expect(readFileSync(showcase.jsonPath, "utf-8")).not.toMatch(
          /carto-(light|dark)/,
        );
      });

      it("matches neoboardExportSchema", () => {
        const result = neoboardExportSchema.safeParse(
          readShowcase(showcase.jsonPath),
        );
        // Name the offending paths — "Invalid input" alone is not actionable
        // against a 156KB showcase file.
        const detail = result.success
          ? ""
          : result.error.issues
              .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
              .join("\n");
        expect(result.success, detail).toBe(true);
      });
    });
  }
});

// #1684 — the palette alias layer is gone, so a seed that still says
// "deep-ocean" (or "warm-sunset", "neon", …) would render with the theme
// default and show an empty Color Palette control. Every id a seed emits must
// be a key of COLOR_PALETTES.
describe("seeds only use palette ids that exist", () => {
  const known = Object.keys(COLOR_PALETTES);
  const paletteIdsIn = (text: string) =>
    [...text.matchAll(/"colorPalette":\s*"([^"]*)"/g)].map((m) => m[1]);

  it("has palettes to check against", () => {
    expect(known).toContain("citrine");
  });

  for (const showcase of SHOWCASES) {
    it(`${showcase.key}: every colorPalette is a COLOR_PALETTES key`, () => {
      const ids = paletteIdsIn(readFileSync(showcase.jsonPath, "utf-8"));
      for (const id of ids) expect(known, id).toContain(id);
    });
  }

  // #2227 — the line and pie gallery pages draw in the Hastings palette, as
  // the bar page does; the observable/tableau ones were left from before.
  it("chart-gallery: the bar, line and pie pages use the hastings palette", () => {
    const gallery = JSON.parse(
      readFileSync(
        new URL("../demo/chart-gallery.json", import.meta.url),
        "utf-8",
      ),
    ) as {
      layout: {
        pages: {
          title: string;
          widgets: {
            settings?: { chartOptions?: { colorPalette?: string } };
          }[];
        }[];
      };
    };
    const palette = (title: string) =>
      gallery.layout.pages
        .find((pg) => pg.title.includes(title))
        ?.widgets.map((w) => w.settings?.chartOptions?.colorPalette)
        .find(Boolean);
    expect(["Bar", "Line", "Pie"].map(palette)).toEqual([
      "hastings",
      "hastings",
      "hastings",
    ]);
  });

  it("docker/postgres/seed-neoboard.sql: every colorPalette is a COLOR_PALETTES key", () => {
    const sql = readFileSync(
      new URL("../../docker/postgres/seed-neoboard.sql", import.meta.url),
      "utf-8",
    );
    const ids = paletteIdsIn(sql);
    // The E2E seed has a "Color Palettes" page — the sweep must see it.
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(known, id).toContain(id);
  });
});

// #1413 — Chart Reference titled a tile "allow-scripts + allow-same-origin"
// while the widget silently ran it as allow-scripts. A seeded iframe whose
// sandbox loses tokens at render must say so in its title.
describe("seeded iframe tiles do not claim a sandbox the widget discards", () => {
  type Widget = {
    chartType: string;
    settings?: { title?: string; chartOptions?: { sandbox?: string } };
  };
  const iframesIn = (text: string): Widget[] =>
    (
      JSON.parse(text) as { layout: { pages: { widgets: Widget[] }[] } }
    ).layout.pages
      .flatMap((p) => p.widgets)
      .filter((w) => w.chartType === "iframe");

  it("finds the iframe tiles it checks", () => {
    const all = SHOWCASES.flatMap((s) =>
      iframesIn(readFileSync(s.jsonPath, "utf-8")),
    );
    expect(all.some((w) => w.settings?.chartOptions?.sandbox)).toBe(true);
  });

  for (const showcase of SHOWCASES) {
    it(`${showcase.key}: a tile with discarded sandbox tokens says "refused"`, () => {
      for (const w of iframesIn(readFileSync(showcase.jsonPath, "utf-8"))) {
        const configured = (w.settings?.chartOptions?.sandbox ?? "")
          .split(/\s+/)
          .filter(Boolean)
          .join(" ");
        if (sanitizeSandbox(configured) === configured) continue;
        expect(w.settings?.title ?? "", configured).toMatch(/refused/);
      }
    });
  }
});

// #2600 — the Movies model the demo seeds, read by the app's own parser, and
// the concept selectors of the Model Layer dashboard that rely on it.
describe("demo model layer (#2600)", () => {
  const withModel = SHOWCASES.filter((s) => "ontologyPath" in s);
  const modelOf = (path: string) => {
    const parsed = parseOntologyFile(readShowcase(path));
    if (!("file" in parsed)) throw new Error(parsed.error);
    return parsed.file;
  };
  const portableKeys = Object.keys(
    buildConnectionMap({
      neo4j: "a",
      postgresMovies: "b",
      ecommerceRead: "c",
      ecommerceWrite: "d",
    }),
  );

  it("ships a model with the model-layer showcase", () => {
    expect(withModel.map((s) => s.key)).toEqual(["model-layer"]);
  });

  for (const showcase of withModel) {
    const path = (showcase as { ontologyPath: string }).ontologyPath;

    it(`${showcase.key}: the model passes the app's parseOntologyFile`, () => {
      expect(() => modelOf(path)).not.toThrow();
    });

    it(`${showcase.key}: every connection id is a portable key`, () => {
      const file = modelOf(path);
      const ids = [
        ...file.connections.map((c) => c.id),
        ...file.concepts.flatMap((c) => c.sides.map((s) => s.connectionId)),
      ];
      expect(ids.filter((id) => !portableKeys.includes(id))).toEqual([]);
    });

    it(`${showcase.key}: every side names an entity its connection describes`, () => {
      const file = modelOf(path);
      const missing = file.concepts.flatMap((c) =>
        c.sides
          .filter(
            (s) =>
              !file.connections
                .find((x) => x.id === s.connectionId)
                ?.terms.some(
                  (t) => t.kind === "entity" && t.key === s.entityKey,
                ),
          )
          .map((s) => `${c.name}: ${s.entityKey}`),
      );
      expect(missing).toEqual([]);
    });

    it(`${showcase.key}: every selector's parameter is a concept in the model`, () => {
      const concepts = modelOf(path).concepts.map((c) => c.parameter);
      const selectors = (
        readShowcase(showcase.jsonPath) as {
          layout: {
            pages: {
              widgets: {
                chartType: string;
                settings: { chartOptions: { parameterName: string } };
              }[];
            }[];
          };
        }
      ).layout.pages
        .flatMap((p) => p.widgets)
        .filter((w) => w.chartType === "parameter-select")
        .map((w) => w.settings.chartOptions.parameterName);
      expect(selectors.sort()).toEqual(["movie", "person"]);
      expect(selectors.filter((n) => !concepts.includes(n))).toEqual([]);
    });
  }
});

describe("the schema check itself is wired up", () => {
  // The predecessor script was correct and did nothing, because its import
  // target had moved and nothing ran it. Both halves are asserted here so the
  // next module move breaks a test rather than rotting silently.
  it("can import the app's export schema", () => {
    expect(typeof neoboardExportSchema.safeParse).toBe("function");
  });

  it("rejects a layout the app would reject", () => {
    const valid = readShowcase(SHOWCASES[0].jsonPath) as Record<
      string,
      unknown
    >;

    // Missing `pages` — the shape every consumer iterates.
    expect(
      neoboardExportSchema.safeParse({ ...valid, layout: { version: 2 } })
        .success,
    ).toBe(false);

    // Missing the dashboard envelope entirely.
    const withoutDashboard = { ...valid };
    delete withoutDashboard.dashboard;
    expect(neoboardExportSchema.safeParse(withoutDashboard).success).toBe(
      false,
    );

    // Not an object at all.
    expect(neoboardExportSchema.safeParse("nope").success).toBe(false);
  });
});

describe("docker/postgres/seed-neoboard.sql", () => {
  // Playwright's global-setup seeds this file. A widget of an unregistered
  // type renders "Unknown chart type" yet still counts as a widget card, so
  // the showcase E2E stayed green over the treemap #1687 left behind.
  it("uses only registered chart types", () => {
    const types = chartTypesIn(
      readFileSync(
        new URL("../../docker/postgres/seed-neoboard.sql", import.meta.url),
        "utf-8",
      ),
    );
    expect(types.length).toBeGreaterThan(0); // the regex still matches
    expect(unregistered(types)).toEqual([]);
  });

  it("uses no chart type hidden from the picker", () => {
    const types = chartTypesIn(
      readFileSync(
        new URL("../../docker/postgres/seed-neoboard.sql", import.meta.url),
        "utf-8",
      ),
    );
    expect(hiddenFromPicker(types)).toEqual([]);
  });
});

// #2785 — the card reads rules from `settings.stylingConfig`, so a rule under
// `chartOptions` never paints, and a tile must not name a default that isn't.
describe("demo tiles show what they say", () => {
  type Widget = {
    id: string;
    settings?: {
      title?: string;
      chartOptions?: Record<string, unknown>;
      stylingConfig?: { enabled?: boolean; rules?: unknown[] };
    };
  };
  const widgets: Widget[] = SHOWCASES.flatMap(({ jsonPath }) =>
    (
      readShowcase(jsonPath) as { layout: { pages: { widgets: Widget[] }[] } }
    ).layout.pages.flatMap((page) => page.widgets),
  );
  const byId = (id: string) => widgets.find((w) => w.id === id)?.settings;

  it("keeps every styling rule where the card reads it", () => {
    expect(
      widgets.filter((w) => w.settings?.chartOptions?.rules).map((w) => w.id),
    ).toEqual([]);
    expect(byId("cat-bar-vertical")?.stylingConfig).toMatchObject({
      enabled: true,
      rules: [{ operator: ">", value: 5000, color: "#ef4444" }],
    });
  });

  // The default is `initialExpanded` in chart-options/json.ts, which this
  // config cannot import (`@/` alias).
  it("titles the untouched JSON tile with the real default depth", () => {
    expect(byId("page-json-v-170")?.title).toBe("default (depth 1)");
    expect(byId("page-json-md-169")?.chartOptions?.content).not.toMatch(
      /fontSize|showCopyButton|theme \(/,
    );
  });

  it("shows each JSON depth the intro names on its own tile", () => {
    const depths = [170, 171, 172, 173].map((n) =>
      Number(byId(`page-json-v-${n}`)?.chartOptions?.initialExpanded ?? 1),
    );
    expect(byId("page-json-md-169")?.chartOptions?.content).toContain(
      `initialExpanded (depth ${depths.sort((a, b) => a - b).join("/")})`,
    );
  });
});
