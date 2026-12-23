import { CHART_TYPES_WITH_OPTIONS } from "../chart-options/index";
import { describe, it, expect } from "vitest";
import {
  OPTION_GROUPS,
  getChartOptions,
  getDefaultChartSettings,
} from "../chart-options-schema";

describe("getChartOptions", () => {
  it("returns options for bar chart", () => {
    const options = getChartOptions("bar");
    const keys = options.map((o) => o.key);
    expect(keys).toContain("orientation");
    expect(keys).toContain("stackMode");
    expect(keys).toContain("showValues");
    expect(keys).toContain("showLegend");
  });

  it("returns options for line chart", () => {
    const keys = getChartOptions("line").map((o) => o.key);
    expect(keys).toContain("smooth");
    expect(keys).toContain("area");
    expect(keys).toContain("xAxisLabel");
    expect(keys).toContain("yAxisLabel");
    expect(keys).toContain("showLegend");
  });

  it("returns options for pie chart", () => {
    const keys = getChartOptions("pie").map((o) => o.key);
    expect(keys).toContain("donut");
    expect(keys).toContain("showLabel");
    expect(keys).toContain("showLegend");
  });

  it("returns options for single-value chart", () => {
    const keys = getChartOptions("single-value").map((o) => o.key);
    expect(keys).not.toContain("title");
    expect(keys).toContain("prefix");
    expect(keys).toContain("suffix");
  });

  it("returns options for graph chart", () => {
    const keys = getChartOptions("graph").map((o) => o.key);
    expect(keys).toContain("layout");
    expect(keys).toContain("showLabels");
  });

  it("returns options for map chart", () => {
    const keys = getChartOptions("map").map((o) => o.key);
    expect(keys).toContain("tileLayer");
    expect(keys).toContain("zoom");
    expect(keys).toContain("minZoom");
    expect(keys).toContain("maxZoom");
    expect(keys).toContain("autoFitBounds");
  });

  it("returns options for table chart", () => {
    const keys = getChartOptions("table").map((o) => o.key);
    expect(keys).toContain("enableSorting");
    expect(keys).toContain("enableSelection");
    expect(keys).toContain("enableGlobalFilter");
    expect(keys).toContain("pageSize");
    expect(keys).toContain("emptyMessage");
    // The per-column filter lives in the header menu, not in an option (#2222).
    expect(keys).not.toContain("enableColumnFilters");
  });

  it("groupBy option has type column-multi-select", () => {
    const options = getChartOptions("table");
    const groupBy = options.find((o) => o.key === "groupBy");
    expect(groupBy).toBeDefined();
    expect(groupBy!.type).toBe("column-multi-select");
    expect(groupBy!.category).toBe("Grouping");
  });

  it("hiddenColumns option is a column multi-select under Columns (#2624)", () => {
    const hidden = getChartOptions("table").find(
      (o) => o.key === "hiddenColumns",
    );
    expect(hidden).toMatchObject({
      label: "Hidden Columns",
      type: "column-multi-select",
      category: "Columns",
      default: [],
    });
  });

  it("returns options for json chart", () => {
    const keys = getChartOptions("json").map((o) => o.key);
    expect(keys).toContain("initialExpanded");
  });

  it("returns only secondary options for parameter-select", () => {
    const options = getChartOptions("parameter-select");
    const keys = options.map((o) => o.key);
    expect(keys).toEqual([
      "fieldFill",
      "fieldBorder",
      "placeholder",
      "searchable",
      "defaultValue",
      "syncToUrl",
    ]);
    expect(options.map((o) => o.category)).toEqual([
      "Field",
      "Field",
      "Field",
      "Input",
      "Input",
      "Input",
    ]);
  });

  it("returns empty array for unknown chart type", () => {
    expect(getChartOptions("unknown")).toEqual([]);
  });

  it("every option has required fields", () => {
    const types = [
      "bar",
      "line",
      "pie",
      "single-value",
      "graph",
      "map",
      "table",
      "json",
      "gauge",
      "sankey",
      "sunburst",
      "radar",
      "treemap",
    ];
    for (const type of types) {
      for (const opt of getChartOptions(type)) {
        expect(opt).toHaveProperty("key");
        expect(opt).toHaveProperty("label");
        expect(opt).toHaveProperty("type");
        expect(opt).toHaveProperty("default");
        expect(opt).toHaveProperty("category");
        expect([
          "boolean",
          "select",
          "text",
          "number",
          "column-multi-select",
        ]).toContain(opt.type);
      }
    }
  });

  it("select-type options have non-empty options array", () => {
    const types = [
      "bar",
      "line",
      "pie",
      "single-value",
      "graph",
      "map",
      "table",
      "json",
      "gauge",
      "sankey",
      "sunburst",
      "radar",
      "treemap",
    ];
    for (const type of types) {
      for (const opt of getChartOptions(type)) {
        if (opt.type === "select") {
          expect(opt.options).toBeDefined();
          expect(opt.options!.length).toBeGreaterThan(0);
          for (const item of opt.options!) {
            expect(item).toHaveProperty("label");
            expect(item).toHaveProperty("value");
          }
        }
      }
    }
  });
});

describe("getDefaultChartSettings", () => {
  it("returns correct defaults for bar chart", () => {
    const d = getDefaultChartSettings("bar");
    expect(d.orientation).toBe("vertical");
    expect(d.stackMode).toBe("none");
    expect(d.showValues).toBe(false);
    // No default written, so resolveShowLegend's auto rule governs (#1592).
    expect(d.showLegend).toBeUndefined();
  });

  it("returns correct defaults for line chart", () => {
    const d = getDefaultChartSettings("line");
    expect(d.smooth).toBe(false);
    expect(d.area).toBe(false);
    // No default written, so resolveShowLegend's auto rule governs (#1592).
    expect(d.showLegend).toBeUndefined();
  });

  it("returns correct defaults for table chart", () => {
    const d = getDefaultChartSettings("table");
    expect(d.enableSorting).toBe(true);
    expect(d.enableGlobalFilter).toBe(false);
    // Auto: no saved page size, so the grid fits rows to the card (#2356).
    expect("pageSize" in d).toBe(false);
    // Unset: the card says "No data" and the panel shows that as a placeholder.
    expect(d.emptyMessage).toBeUndefined();
    expect(d.enableColumnFilters).toBeUndefined();
    // Automatic, not a number format an author never chose (#2222).
    expect(d.numberFormat).toBe("auto");
    expect(d.decimalPlaces).toBe(-1);
  });

  it("returns empty object for unknown type", () => {
    expect(getDefaultChartSettings("unknown")).toEqual({});
  });

  it("defaults searchable to true for parameter-select", () => {
    const d = getDefaultChartSettings("parameter-select");
    expect(d.searchable).toBe(true);
  });

  it("includes a key for every defined option", () => {
    const types = [
      "bar",
      "line",
      "pie",
      "single-value",
      "graph",
      "map",
      "table",
      "json",
      "gauge",
      "sankey",
      "sunburst",
      "radar",
      "treemap",
    ];
    for (const type of types) {
      const options = getChartOptions(type);
      const defaults = getDefaultChartSettings(type);
      for (const opt of options) {
        // An option that declares no default is deliberately absent, so the
        // chart's own resolution rule governs rather than a stored value
        // (#1592 — showLegend). Everything else must carry its default.
        if (opt.default === undefined) {
          expect(defaults).not.toHaveProperty(opt.key);
        } else {
          expect(defaults).toHaveProperty(opt.key);
        }
      }
    }
  });

  // ── Behavior options (showRefreshButton, manualRun) ──────────────────────

  it("includes showRefreshButton and manualRun for all chart types except parameter-select and form", () => {
    const typesWithBehavior = [
      "bar",
      "line",
      "pie",
      "single-value",
      "graph",
      "map",
      "table",
      "json",
      "gauge",
      "sankey",
      "sunburst",
      "radar",
      "treemap",
    ];
    for (const type of typesWithBehavior) {
      const keys = getChartOptions(type).map((o) => o.key);
      expect(keys).toContain("showRefreshButton");
      expect(keys).toContain("manualRun");
    }
  });

  it("does NOT include showRefreshButton or manualRun for parameter-select", () => {
    const keys = getChartOptions("parameter-select").map((o) => o.key);
    expect(keys).not.toContain("showRefreshButton");
    expect(keys).not.toContain("manualRun");
  });

  it("does NOT include showRefreshButton or manualRun for form", () => {
    const keys = getChartOptions("form").map((o) => o.key);
    expect(keys).not.toContain("showRefreshButton");
    expect(keys).not.toContain("manualRun");
  });

  it("behavior options have category 'Behavior'", () => {
    const options = getChartOptions("bar");
    const refresh = options.find((o) => o.key === "showRefreshButton");
    const manual = options.find((o) => o.key === "manualRun");
    expect(refresh?.category).toBe("Refresh");
    expect(manual?.category).toBe("Refresh");
  });

  // #2799: a parameter change does not bring the Run Query button back.
  it("Manual Run's help says a later parameter change runs the query again", () => {
    const manual = getChartOptions("bar").find((o) => o.key === "manualRun");
    expect(manual?.help).toContain("runs the query again");
    expect(`${manual?.help} ${manual?.description}`).not.toMatch(/reset/i);
  });

  it("behavior options default to false", () => {
    const defaults = getDefaultChartSettings("bar");
    expect(defaults.showRefreshButton).toBe(false);
    expect(defaults.manualRun).toBe(false);
  });

  // ── cacheMode ─────────────────────────────────────────────────────────────

  it("includes cacheMode for all chart types except parameter-select and form", () => {
    const types = [
      "bar",
      "line",
      "pie",
      "single-value",
      "graph",
      "map",
      "table",
      "json",
      "gauge",
      "sankey",
      "sunburst",
      "radar",
      "treemap",
    ];
    for (const type of types) {
      const keys = getChartOptions(type).map((o) => o.key);
      expect(keys).toContain("cacheMode");
    }
  });

  it("does NOT include cacheMode for parameter-select", () => {
    const keys = getChartOptions("parameter-select").map((o) => o.key);
    expect(keys).not.toContain("cacheMode");
  });

  it("does NOT include cacheMode for form", () => {
    const keys = getChartOptions("form").map((o) => o.key);
    expect(keys).not.toContain("cacheMode");
  });

  it("defaults cacheMode to 'ttl'", () => {
    const defaults = getDefaultChartSettings("bar");
    expect(defaults.cacheMode).toBe("ttl");
  });

  it("cacheMode is a select option in group 'Caching' with ttl and forever values", () => {
    const options = getChartOptions("bar");
    const cacheMode = options.find((o) => o.key === "cacheMode");
    expect(cacheMode?.type).toBe("select");
    expect(cacheMode?.category).toBe("Caching");
    expect(cacheMode?.options).toHaveLength(2);
    expect(cacheMode?.options).toContainEqual({
      label: "TTL (time-based)",
      value: "ttl",
    });
    expect(cacheMode?.options).toContainEqual({
      label: "Forever (until refresh)",
      value: "forever",
    });
  });

  // ── Accessibility options (colorblindMode) ─────────────────────────────

  it("includes colorblindMode for bar, line, and pie charts", () => {
    for (const type of ["bar", "line", "pie"]) {
      const keys = getChartOptions(type).map((o) => o.key);
      expect(keys).toContain("colorblindMode");
    }
  });

  it("does NOT include colorblindMode for non-ECharts chart types", () => {
    for (const type of [
      "single-value",
      "graph",
      "map",
      "table",
      "json",
      "parameter-select",
      "form",
    ]) {
      const keys = getChartOptions(type).map((o) => o.key);
      expect(keys).not.toContain("colorblindMode");
    }
  });

  it("defaults colorblindMode to false", () => {
    const defaults = getDefaultChartSettings("bar");
    expect(defaults.colorblindMode).toBe(false);
  });

  it("colorblindMode sits in the 'Color' group", () => {
    const options = getChartOptions("bar");
    const opt = options.find((o) => o.key === "colorblindMode");
    expect(opt?.category).toBe("Color");
    expect(opt?.type).toBe("boolean");
  });
});

// ---------------------------------------------------------------------------
// colorPalette option
// ---------------------------------------------------------------------------
describe("colorPalette option", () => {
  const echartsTypes = [
    "bar",
    "line",
    "pie",
    "gauge",
    "sankey",
    "sunburst",
    "radar",
    "treemap",
  ];
  const nonEchartsTypes = [
    "single-value",
    "graph",
    "map",
    "table",
    "json",
    "parameter-select",
    "form",
  ];

  it("includes colorPalette for all ECharts chart types", () => {
    for (const type of echartsTypes) {
      const keys = getChartOptions(type).map((o) => o.key);
      expect(keys, `${type} should have colorPalette`).toContain(
        "colorPalette",
      );
    }
  });

  it("does NOT include colorPalette for non-ECharts chart types", () => {
    for (const type of nonEchartsTypes) {
      const keys = getChartOptions(type).map((o) => o.key);
      expect(keys, `${type} should NOT have colorPalette`).not.toContain(
        "colorPalette",
      );
    }
  });

  // #1520: was 'deep-ocean', which is not a COLOR_PALETTES key — so it
  // matched none of the select's own items and the control rendered empty on
  // every chart.
  it("colorPalette defaults to the canonical 'hastings' (#2226)", () => {
    for (const type of echartsTypes) {
      const defaults = getDefaultChartSettings(type);
      expect(defaults.colorPalette, `${type} default colorPalette`).toBe(
        "hastings",
      );
    }
  });

  it("colorPalette is a select option in the 'Color' group", () => {
    const options = getChartOptions("bar");
    const opt = options.find((o) => o.key === "colorPalette");
    expect(opt?.type).toBe("select");
    expect(opt?.category).toBe("Color");
  });

  it("colorPalette select options include 'citrine' and 'tableau'", () => {
    const options = getChartOptions("bar");
    const opt = options.find((o) => o.key === "colorPalette");
    expect(opt?.options).toBeDefined();
    expect(opt?.options!.map((o: { value: string }) => o.value)).toContain(
      "citrine",
    );
    expect(opt?.options!.map((o: { value: string }) => o.value)).toContain(
      "tableau",
    );
  });

  it("colorPalette select options all have non-empty label and value", () => {
    const options = getChartOptions("bar");
    const opt = options.find((o) => o.key === "colorPalette");
    expect(opt?.options).toBeDefined();
    for (const item of opt!.options!) {
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.value.length).toBeGreaterThan(0);
    }
  });
});

describe("markdown chart options", () => {
  it("returns content option for markdown", () => {
    const options = getChartOptions("markdown");
    expect(options.map((o) => o.key)).toContain("content");
  });

  it("content option is multiline textarea type with empty default", () => {
    const options = getChartOptions("markdown");
    const content = options.find((o) => o.key === "content");
    // textarea, not text — markdown content is multiline (#1049)
    expect(content?.type).toBe("textarea");
    expect(content?.default).toBe("");
    expect(content?.category).toBe("Content");
  });

  it("defaults include empty content", () => {
    const defaults = getDefaultChartSettings("markdown");
    expect(defaults).toHaveProperty("content", "");
  });
});

describe("iframe chart options", () => {
  it("returns url, iframeTitle, and sandbox options", () => {
    const options = getChartOptions("iframe");
    const keys = options.map((o) => o.key);
    expect(keys).toContain("url");
    expect(keys).toContain("iframeTitle");
    expect(keys).toContain("sandbox");
  });

  it("url option is text type in Content category", () => {
    const options = getChartOptions("iframe");
    const url = options.find((o) => o.key === "url");
    expect(url?.type).toBe("text");
    expect(url?.default).toBe("");
    expect(url?.category).toBe("Content");
  });

  it("iframeTitle defaults to 'Embedded content'", () => {
    const options = getChartOptions("iframe");
    const title = options.find((o) => o.key === "iframeTitle");
    expect(title?.default).toBe("Embedded content");
  });

  it("sandbox option is in Security category", () => {
    const options = getChartOptions("iframe");
    const sandbox = options.find((o) => o.key === "sandbox");
    expect(sandbox?.category).toBe("Security");
  });

  it("defaults include all iframe settings", () => {
    const defaults = getDefaultChartSettings("iframe");
    expect(defaults).toHaveProperty("url", "");
    expect(defaults).toHaveProperty("iframeTitle", "Embedded content");
    expect(defaults).toHaveProperty("sandbox");
  });
});

// ---------------------------------------------------------------------------
// gauge chart options
// ---------------------------------------------------------------------------
describe("gauge chart options", () => {
  it("returns options for gauge chart", () => {
    const keys = getChartOptions("gauge").map((o) => o.key);
    expect(keys).toContain("min");
    expect(keys).toContain("max");
    expect(keys).toContain("showProgress");
  });

  it("defaults min to 0 and max to 100", () => {
    const defaults = getDefaultChartSettings("gauge");
    expect(defaults.min).toBe(0);
    expect(defaults.max).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// sankey chart options
// ---------------------------------------------------------------------------
describe("sankey chart options", () => {
  it("returns options for sankey chart", () => {
    const keys = getChartOptions("sankey").map((o) => o.key);
    expect(keys).toContain("orient");
    expect(keys).toContain("showLabels");
  });

  it("orient option has horizontal and vertical values", () => {
    const opts = getChartOptions("sankey");
    const orient = opts.find((o) => o.key === "orient");
    expect(orient?.type).toBe("select");
    expect(orient?.options).toContainEqual({
      label: "Horizontal",
      value: "horizontal",
    });
    expect(orient?.options).toContainEqual({
      label: "Vertical",
      value: "vertical",
    });
  });
});

// ---------------------------------------------------------------------------
// sunburst chart options
// ---------------------------------------------------------------------------
describe("sunburst chart options", () => {
  it("returns options for sunburst chart", () => {
    const keys = getChartOptions("sunburst").map((o) => o.key);
    expect(keys).toContain("showLabels");
    expect(keys).toContain("sort");
  });
});

// ---------------------------------------------------------------------------
// radar chart options
// ---------------------------------------------------------------------------
describe("radar chart options", () => {
  it("returns options for radar chart", () => {
    const keys = getChartOptions("radar").map((o) => o.key);
    expect(keys).toContain("shape");
    expect(keys).toContain("showLegend");
    expect(keys).toContain("filled");
  });

  it("shape option has polygon and circle values", () => {
    const opts = getChartOptions("radar");
    const shape = opts.find((o) => o.key === "shape");
    expect(shape?.type).toBe("select");
    expect(shape?.options).toContainEqual({
      label: "Polygon",
      value: "polygon",
    });
    expect(shape?.options).toContainEqual({ label: "Circle", value: "circle" });
  });
});

// ---------------------------------------------------------------------------
// treemap chart options
// ---------------------------------------------------------------------------
describe("treemap chart options", () => {
  it("returns options for treemap chart", () => {
    const keys = getChartOptions("treemap").map((o) => o.key);
    expect(keys).toContain("showLabels");
    expect(keys).toContain("showValues");
    // Removed in #1405: the saturation ramp double-encoded value on nominal
    // groups, and the breadcrumb is derived from whether the data has depth.
    expect(keys).not.toContain("colorSaturation");
    expect(keys).not.toContain("showBreadcrumb");
  });

  it("every option of every chart sits in a known group (#2388)", () => {
    for (const type of CHART_TYPES_WITH_OPTIONS) {
      for (const opt of getChartOptions(type)) {
        expect(Object.keys(OPTION_GROUPS), `${type}.${opt.key}`).toContain(
          opt.category,
        );
      }
    }
  });
});

describe("option units", () => {
  // The editor strips "(px)" from a label, so the number field must carry it.
  const unitOf = (label: string) => /\(([^)]+)\)$/.exec(label)?.[1];
  const labelled = CHART_TYPES_WITH_OPTIONS.flatMap((type) =>
    getChartOptions(type)
      .filter((o) => o.type === "number" && unitOf(o.label))
      .map((o) => [`${type}.${o.key}`, o] as const),
  );

  it.each(labelled)("%s keeps the unit its label names", (_name, option) => {
    expect(option.unit).toBe(unitOf(option.label));
  });
});

describe("option help", () => {
  const all = CHART_TYPES_WITH_OPTIONS.flatMap((type) =>
    getChartOptions(type).map((o) => [`${type}.${o.key}`, o] as const),
  );

  it.each(all)(
    "%s names no issue number in text a screen reader reads",
    (_n, o) => {
      expect(`${o.description ?? ""} ${o.help ?? ""}`).not.toMatch(/#\d{3,}/);
    },
  );

  // The description is read aloud only; these carry a format or a precondition
  // an author needs on screen.
  it.each([
    ["gauge", "thresholdZones"],
    ["bar", "referenceLines"],
    ["line", "rightAxisSeries"],
    ["map", "tileLayer"],
    ["gantt", "showProgress"],
    ["single-value", "trendEnabled"],
  ])("%s.%s shows its rule as help", (type, key) => {
    const option = getChartOptions(type).find((o) => o.key === key);
    expect(option?.help).toBeTruthy();
  });
});
