import { describe, it, expect } from "vitest";
import {
  isNeoDashFormat,
  convertNeoDash,
  convertNeoDashWithNotes,
  inferParameterType,
  extractParamReferences,
} from "../neodash-converter";
import { resolveClickActions } from "@/lib/widget/resolve-click-action";
import type { DashboardWidget } from "@/lib/db/schema";

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

function makeReport(
  overrides: Partial<{
    id: string;
    title: string;
    type: string;
    query: string;
    settings: Record<string, unknown>;
  }> = {},
) {
  return {
    id: overrides.id ?? "r1",
    title: overrides.title ?? "Report",
    type: overrides.type ?? "table",
    query: overrides.query ?? "MATCH (n) RETURN n",
    x: 0,
    y: 0,
    width: 6,
    height: 4,
    settings: overrides.settings ?? {},
    parameters: {},
  };
}

function makeNeoDash(
  reports: ReturnType<typeof makeReport>[],
  settings?: { parameters?: Record<string, unknown> },
) {
  return {
    title: "Test Dashboard",
    version: "2.4",
    pages: [
      {
        title: "Page 1",
        reports,
      },
    ],
    ...(settings ? { settings } : {}),
  };
}

/**
 * Single-report NeoDash fixture with per-report overrides.
 * `dashTitle` sets the *dashboard* title; omit it to exercise the
 * "Imported Dashboard" fallback.
 */
function makeSingleReportDash(overrides: Record<string, unknown> = {}) {
  const defaults = {
    title: "W",
    type: "table",
    query: "q",
    x: 0,
    y: 0,
    width: 6,
    height: 4,
    settings: {},
    parameters: {},
  };
  const report = { id: "r1", ...defaults, ...overrides };
  const { dashTitle, ...reportFields } = report as Record<string, unknown>;
  return {
    ...(dashTitle !== undefined ? { title: dashTitle } : {}),
    version: "2.4",
    pages: [{ title: "P1", reports: [reportFields] }],
  };
}

const NEODASH_SIMPLE = {
  title: "My NeoDash Dashboard",
  version: "2.4",
  pages: [
    {
      title: "Page 1",
      reports: [
        {
          id: "r1",
          title: "Users Table",
          type: "table",
          query: "MATCH (u:User) RETURN u.name",
          x: 0,
          y: 0,
          width: 6,
          height: 4,
          settings: {},
          parameters: {},
        },
        {
          id: "r2",
          title: "Bar Chart",
          type: "bar",
          query: "MATCH (n) RETURN n.label, count(*)",
          x: 6,
          y: 0,
          width: 6,
          height: 4,
          settings: {},
          parameters: {},
        },
      ],
    },
  ],
};

const NEOBOARD_FORMAT = {
  formatVersion: 1,
  exportedAt: "2024-01-01T00:00:00.000Z",
  dashboard: { name: "NeoBoard Dashboard", description: null },
  connections: {},
  layout: { version: 2, pages: [] },
};

// ---------------------------------------------------------------------------
// isNeoDashFormat
// ---------------------------------------------------------------------------

describe("isNeoDashFormat", () => {
  it("recognizes a NeoDash v2.x dashboard (has pages[0].reports)", () => {
    expect(isNeoDashFormat(makeNeoDash([makeReport()]))).toBe(true);
    expect(isNeoDashFormat(NEODASH_SIMPLE)).toBe(true);
  });

  it("returns false for NeoBoard export format", () => {
    expect(isNeoDashFormat(NEOBOARD_FORMAT)).toBe(false);
  });

  it("rejects null / undefined / non-objects", () => {
    expect(isNeoDashFormat(null)).toBe(false);
    expect(isNeoDashFormat(undefined)).toBe(false);
    expect(isNeoDashFormat("string")).toBe(false);
    expect(isNeoDashFormat("not an object")).toBe(false);
    expect(isNeoDashFormat(42)).toBe(false);
  });

  it("rejects arrays", () => {
    expect(isNeoDashFormat([])).toBe(false);
  });

  it("rejects objects without pages", () => {
    expect(isNeoDashFormat({ title: "x" })).toBe(false);
    expect(isNeoDashFormat({})).toBe(false);
  });

  it("returns false when pages is empty array", () => {
    expect(isNeoDashFormat({ pages: [] })).toBe(false);
  });

  it("returns false when pages[0] has no reports", () => {
    expect(isNeoDashFormat({ pages: [{ title: "P1" }] })).toBe(false);
  });

  it("returns false when a later page has no reports (validates ALL pages)", () => {
    expect(
      isNeoDashFormat({
        pages: [
          { title: "P1", reports: [] },
          { title: "P2" }, // missing reports
        ],
      }),
    ).toBe(false);
  });

  it("returns false when a page is null", () => {
    expect(isNeoDashFormat({ pages: [null] })).toBe(false);
  });

  it("returns false when a page is an array", () => {
    expect(isNeoDashFormat({ pages: [[]] })).toBe(false);
  });

  it("returns true for multi-page NeoDash with all pages having reports", () => {
    expect(
      isNeoDashFormat({
        pages: [
          { title: "P1", reports: [{ id: "r1", type: "table", query: "q" }] },
          { title: "P2", reports: [] },
        ],
      }),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// inferParameterType
// ---------------------------------------------------------------------------

describe("inferParameterType", () => {
  it("returns multi-select for arrays", () => {
    expect(inferParameterType([])).toBe("multi-select");
    expect(inferParameterType(["a", "b"])).toBe("multi-select");
  });

  it("returns number-range for finite numbers", () => {
    expect(inferParameterType(0)).toBe("number-range");
    expect(inferParameterType(42)).toBe("number-range");
    expect(inferParameterType(3.14)).toBe("number-range");
  });

  it("does not return number-range for NaN / Infinity", () => {
    expect(inferParameterType(Number.NaN)).toBe("select");
    expect(inferParameterType(Number.POSITIVE_INFINITY)).toBe("select");
  });

  it("returns text for empty string", () => {
    expect(inferParameterType("")).toBe("text");
  });

  it("returns select for non-empty strings (NeoDash's most common case)", () => {
    expect(inferParameterType("foo")).toBe("select");
    expect(inferParameterType("Y")).toBe("select");
    expect(inferParameterType("N")).toBe("select");
  });

  it("returns select for null / undefined / objects", () => {
    expect(inferParameterType(null)).toBe("select");
    expect(inferParameterType(undefined)).toBe("select");
    expect(inferParameterType({})).toBe("select");
  });
});

// ---------------------------------------------------------------------------
// extractParamReferences
// ---------------------------------------------------------------------------

describe("extractParamReferences", () => {
  it("extracts $param_xxx names from queries", () => {
    const refs = extractParamReferences([
      "MATCH (n) WHERE n.name = $param_userName RETURN n",
      "MATCH (m) WHERE m.year > $param_year RETURN m",
    ]);
    expect([...refs].sort()).toEqual(["userName", "year"]);
  });

  it("returns unique names when referenced multiple times", () => {
    const refs = extractParamReferences(["$param_x + $param_x + $param_y"]);
    expect([...refs].sort()).toEqual(["x", "y"]);
  });

  it("ignores $paramX without underscore", () => {
    const refs = extractParamReferences(["$paramFoo"]);
    expect(refs.size).toBe(0);
  });

  it("ignores bare param_xxx without leading $", () => {
    const refs = extractParamReferences(["param_foo"]);
    expect(refs.size).toBe(0);
  });

  it("skips empty / undefined queries", () => {
    const refs = extractParamReferences(["", "$param_x"]);
    expect([...refs]).toEqual(["x"]);
  });
});

// ---------------------------------------------------------------------------
// convertNeoDash — envelope, type mapping, grid, settings mappers
// ---------------------------------------------------------------------------

describe("convertNeoDash", () => {
  it("sets formatVersion to 1", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    expect(result.formatVersion).toBe(1);
  });

  it("sets connections to empty object", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    expect(result.connections).toEqual({});
  });

  it("uses NeoDash title as dashboard name", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    expect(result.dashboard.name).toBe("My NeoDash Dashboard");
  });

  it("maps table type correctly", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    const widget = result.layout.pages[0].widgets.find(
      (w) => w.chartType === "table",
    );
    expect(widget).toBeDefined();
  });

  it("maps bar type correctly", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    const widget = result.layout.pages[0].widgets.find(
      (w) => w.chartType === "bar",
    );
    expect(widget).toBeDefined();
  });

  it.each([
    { type: "value", expected: "single-value" },
    { type: "iframe", expected: "iframe" },
    { type: "iFrame", expected: "iframe" },
    { type: "markdown", expected: "markdown" },
    { type: "gauge", expected: "gauge" },
    { type: "select", expected: "parameter-select" },
    { type: "gantt", expected: "gantt" },
    { type: "graph3d", expected: "graph" },
    { type: "3d-graph", expected: "graph" },
    { type: "choropleth", expected: "choropleth" },
    { type: "areamap", expected: "choropleth" },
    { type: "text", expected: "markdown" },
    { type: "unknown_type", expected: "json" },
  ])("maps $type → $expected", ({ type, expected }) => {
    const result = convertNeoDash(makeSingleReportDash({ type }));
    expect(result.layout.pages[0].widgets[0].chartType).toBe(expected);
  });

  it("maps area type to line with area option", () => {
    const result = convertNeoDash(makeSingleReportDash({ type: "area" }));
    expect(result.layout.pages[0].widgets[0].chartType).toBe("line");
    expect(
      (result.layout.pages[0].widgets[0].settings as Record<string, unknown>)
        .chartOptions,
    ).toEqual({ area: true });
  });

  // NeoDash bar reports carry `groupMode: "grouped" | "stacked"`; NeoBoard's
  // bar plugin reads `chartOptions.stackMode` (#1684).
  it("maps a NeoDash stacked bar to stackMode: 'stacked'", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        type: "bar",
        settings: { groupMode: "stacked" },
      }),
    );
    expect(
      (result.layout.pages[0].widgets[0].settings as Record<string, unknown>)
        .chartOptions,
    ).toEqual({ stackMode: "stacked" });
  });

  // NeoDash defaults an unset groupMode to "stacked" (ReportConfig.tsx /
  // BarChart.tsx), so an untouched bar must import as stacked too.
  it("maps a NeoDash bar with no groupMode to stackMode: 'stacked'", () => {
    const result = convertNeoDash(
      makeSingleReportDash({ type: "bar", settings: {} }),
    );
    expect(
      (result.layout.pages[0].widgets[0].settings as Record<string, unknown>)
        .chartOptions,
    ).toEqual({ stackMode: "stacked" });
  });

  it("does not stack a non-bar report that carries a stray groupMode", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        type: "table",
        settings: { groupMode: "stacked" },
      }),
    );
    expect(
      (result.layout.pages[0].widgets[0].settings as Record<string, unknown>)
        .chartOptions,
    ).toBeUndefined();
  });

  it("leaves chartOptions alone for a grouped NeoDash bar", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        type: "bar",
        settings: { groupMode: "grouped" },
      }),
    );
    expect(
      (result.layout.pages[0].widgets[0].settings as Record<string, unknown>)
        .chartOptions,
    ).toBeUndefined();
  });

  it("converts $neodash_ parameter syntax to $param_", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        query: "MATCH (n) WHERE n.name = $neodash_userName RETURN n",
      }),
    );
    // Referencing $param_userName triggers a Filters page being prepended
    // (auto-generated parameter-select for the undefined param). Original at index 1.
    expect(result.layout.pages[1].widgets[0].query).toBe(
      "MATCH (n) WHERE n.name = $param_userName RETURN n",
    );
  });

  it("maps x, y, width, height to GridLayoutItem i, x, y, w, h", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    const layout = result.layout.pages[0].gridLayout;
    const item = layout[0];
    expect(item).toMatchObject({ x: 0, y: 0, w: 6, h: 4 });
    expect(item.i).toBeTruthy();
  });

  it("sets connectionId to empty string for all widgets", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    for (const page of result.layout.pages) {
      for (const widget of page.widgets) {
        expect(widget.connectionId).toBe("");
      }
    }
  });

  it("assigns fresh UUIDs to each widget (i matches widget.id)", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    const page = result.layout.pages[0];
    const widgetIds = page.widgets.map((w) => w.id);
    const layoutIds = page.gridLayout.map((g) => g.i);
    // Widget IDs are UUIDs (not original NeoDash r1, r2)
    for (const id of widgetIds) {
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
    // Layout i matches widget id
    expect(layoutIds.sort()).toEqual(widgetIds.sort());
  });

  it("converts multiple pages", () => {
    const multiPage = {
      title: "Multi",
      version: "2.4",
      pages: [
        {
          title: "P1",
          reports: [
            {
              id: "r1",
              title: "T",
              type: "table",
              query: "q",
              x: 0,
              y: 0,
              width: 6,
              height: 4,
              settings: {},
              parameters: {},
            },
          ],
        },
        {
          title: "P2",
          reports: [
            {
              id: "r2",
              title: "B",
              type: "bar",
              query: "q2",
              x: 0,
              y: 0,
              width: 6,
              height: 4,
              settings: {},
              parameters: {},
            },
          ],
        },
      ],
    };
    const result = convertNeoDash(multiPage);
    expect(result.layout.pages).toHaveLength(2);
    expect(result.layout.pages[0].title).toBe("P1");
    expect(result.layout.pages[1].title).toBe("P2");
  });

  it("sets exportedAt to a non-empty ISO string", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    expect(result.exportedAt).toBeTruthy();
    expect(() => new Date(result.exportedAt)).not.toThrow();
  });

  it("falls back to defaults when report fields are missing", () => {
    const nd = {
      pages: [
        {
          title: "P",
          reports: [
            {
              id: "r1",
              title: "W",
              type: "table",
              // query, settings, parameters all missing
              x: 0,
              y: 0,
              width: 6,
              height: 4,
            },
          ],
        },
      ],
    };
    const result = convertNeoDash(nd);
    const widget = result.layout.pages[0].widgets[0];
    expect(widget.query).toBe("");
    expect(widget.params).toEqual({});
    // Title is preserved from report.title even when settings/parameters are missing
    expect(widget.settings).toEqual({ title: "W" });
  });

  it("falls back to 'Imported Dashboard' when title is missing", () => {
    const result = convertNeoDash(makeSingleReportDash({}));
    expect(result.dashboard.name).toBe("Imported Dashboard");
  });

  // #2013: `??` let a blank title through as a dashboard named "".
  it.each([[""], ["   "], [42]])(
    "falls back to 'Imported Dashboard' when title is %j",
    (dashTitle) => {
      const result = convertNeoDash(makeSingleReportDash({ dashTitle }));
      expect(result.dashboard.name).toBe("Imported Dashboard");
    },
  );

  // Like every other path that names a dashboard, a real title is not trimmed.
  it("keeps a real title exactly as written", () => {
    const result = convertNeoDash(
      makeSingleReportDash({ dashTitle: " Sales " }),
    );
    expect(result.dashboard.name).toBe(" Sales ");
  });

  it("preserves the report query in widget.query", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    const widget = result.layout.pages[0].widgets[0];
    expect(widget.query).toBe("MATCH (u:User) RETURN u.name");
  });

  it("normalizes non-finite grid coordinates to safe defaults", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        x: NaN,
        y: Infinity,
        width: undefined,
        height: "bad",
      }),
    );
    const grid = result.layout.pages[0].gridLayout[0];
    expect(grid.x).toBe(0);
    expect(grid.y).toBe(0);
    expect(grid.w).toBe(4);
    expect(grid.h).toBe(4);
  });

  it("preserves valid grid coordinates", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        type: "bar",
        x: 3,
        y: 5,
        width: 8,
        height: 6,
      }),
    );
    const grid = result.layout.pages[0].gridLayout[0];
    expect(grid).toMatchObject({ x: 3, y: 5, w: 8, h: 6 });
  });

  it("all direct chart type mappings", () => {
    const types = [
      "table",
      "bar",
      "line",
      "graph",
      "map",
      "pie",
      "gauge",
      "sunburst",
      "sankey",
      "radar",
      "gantt",
    ];
    for (const type of types) {
      const result = convertNeoDash(
        makeSingleReportDash({ dashTitle: "T", type }),
      );
      expect(result.layout.pages[0].widgets[0].chartType).toBe(type);
    }
  });

  // --- widget title preservation ---

  it("preserves report.title as widget settings.title", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    const widget = result.layout.pages[0].widgets[0];
    expect((widget.settings as Record<string, unknown>).title).toBe(
      "Users Table",
    );
  });

  it("preserves report.title for all widgets", () => {
    const result = convertNeoDash(NEODASH_SIMPLE);
    const titles = result.layout.pages[0].widgets.map(
      (w) => (w.settings as Record<string, unknown>).title,
    );
    expect(titles).toEqual(["Users Table", "Bar Chart"]);
  });

  it("omits title from settings when report.title is empty", () => {
    const result = convertNeoDash(makeSingleReportDash({ title: "" }));
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    expect(settings.title).toBeUndefined();
  });

  // --- degraded type conversions ---

  it("maps graph3d to 2D graph (best-effort)", () => {
    const result = convertNeoDash(
      makeSingleReportDash({ dashTitle: "T", type: "graph3d" }),
    );
    expect(result.layout.pages[0].widgets[0].chartType).toBe("graph");
  });

  // #1687 — circle packing and treemap are no longer registered in the app,
  // so a NeoDash report of either type is skipped with a note rather than
  // imported as a widget that would render "Unknown chart type". NeoDash's
  // own key is the camel-cased `treeMap`; `treemap` is kept as an alias.
  it.each(["circle_packing", "circlePacking", "treemap", "treeMap"])(
    "skips a %s report with an unsupported-type note and no widget",
    (type) => {
      const { export: result, notes } = convertNeoDashWithNotes(
        makeSingleReportDash({ dashTitle: "T", type }),
      );
      expect(result.layout.pages[0].widgets).toEqual([]);
      expect(result.layout.pages[0].gridLayout).toEqual([]);
      expect(notes).toEqual([
        `"W" (${type}) → unsupported in NeoBoard, skipped`,
      ]);
    },
  );

  it.each([
    [
      "treeMap",
      '"Untitled widget" (treeMap) → unsupported in NeoBoard, skipped',
    ],
    ["wat", '"Untitled widget" (unknown type "wat") → JSON Viewer'],
    ["graph3d", '"Untitled widget" (graph3d) → graph (2D — 3D view lost)'],
  ])(
    "names a titleless %s report 'Untitled widget' in its note",
    (type, note) => {
      // NeoDash exports can omit `title`; the notes used to print "undefined".
      const { notes } = convertNeoDashWithNotes(
        makeSingleReportDash({ dashTitle: "T", type, title: undefined }),
      );
      expect(notes).toEqual([note]);
    },
  );

  it("maps choropleth to choropleth (native)", () => {
    const result = convertNeoDash(
      makeSingleReportDash({ dashTitle: "T", type: "choropleth" }),
    );
    expect(result.layout.pages[0].widgets[0].chartType).toBe("choropleth");
  });

  // --- parameter conversion ---

  it("converts multiple $neodash_ parameters in a single query", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        query:
          "MATCH (n) WHERE n.name = $neodash_name AND n.age > $neodash_minAge RETURN n",
      }),
    );
    // Two referenced params → Filters page prepended; original page at index 1.
    expect(result.layout.pages[1].widgets[0].query).toBe(
      "MATCH (n) WHERE n.name = $param_name AND n.age > $param_minAge RETURN n",
    );
  });

  it("leaves non-neodash parameters unchanged", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        query: "MATCH (n) WHERE n.id = $someParam RETURN n",
      }),
    );
    expect(result.layout.pages[0].widgets[0].query).toBe(
      "MATCH (n) WHERE n.id = $someParam RETURN n",
    );
  });

  // --- P0: dashboard description ---

  it("preserves dashboard description when present", () => {
    const nd = {
      title: "My Dashboard",
      description: "A detailed description",
      version: "2.4",
      pages: [{ title: "P1", reports: [] }],
    };
    const result = convertNeoDash(nd);
    expect(result.dashboard.description).toBe("A detailed description");
  });

  it("defaults description to null when missing", () => {
    const result = convertNeoDash(makeSingleReportDash({}));
    expect(result.dashboard.description).toBeNull();
  });

  // --- P1: report actions ---

  it("maps NeoDash set-parameter action to click action", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        settings: {
          actionsRules: [
            {
              field: "name",
              customization: {
                type: "set-parameter",
                parameterName: "selected_name",
              },
            },
          ],
        },
      }),
    );
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    // A table (the fixture default) imports as a rule (#2631).
    const action = (
      settings.clickAction as { rules: Record<string, unknown>[] }
    ).rules[0];
    expect(action.type).toBe("set-parameter");
    expect(
      (action.parameterMapping as Record<string, unknown>).parameterName,
    ).toBe("selected_name");
    expect(
      (action.parameterMapping as Record<string, unknown>).sourceField,
    ).toBe("name");
  });

  it("skips click action when no actionsRules", () => {
    const result = convertNeoDash(makeSingleReportDash({ dashTitle: "T" }));
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    expect(settings.clickAction).toBeUndefined();
  });

  it("maps NeoDash 'set variable' string-form action to click action", () => {
    // Real shape from the OpenStudyBuilder corpus — customization is a string
    // and the parameter name lives in customizationValue.
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        settings: {
          actionsRules: [
            {
              condition: "Click",
              field: "Action ID",
              value: "Action ID",
              customization: "set variable",
              customizationValue: "action_id",
            },
          ],
        },
      }),
    );
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    // A table (the fixture default) imports as a rule (#2631).
    const action = (
      settings.clickAction as { rules: Record<string, unknown>[] }
    ).rules[0];
    expect(action.type).toBe("set-parameter");
    expect(
      (action.parameterMapping as Record<string, unknown>).parameterName,
    ).toBe("action_id");
    expect(
      (action.parameterMapping as Record<string, unknown>).sourceField,
    ).toBe("Action ID");
  });

  it("ignores unknown string-form customization", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        settings: {
          actionsRules: [{ field: "x", customization: "do something weird" }],
        },
      }),
    );
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    expect(settings.clickAction).toBeUndefined();
  });

  it("ignores 'set variable' without customizationValue", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        settings: {
          actionsRules: [{ field: "x", customization: "set variable" }],
        },
      }),
    );
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    expect(settings.clickAction).toBeUndefined();
  });

  // --- P1: styling rules ---

  it("maps NeoDash styleRules to stylingConfig", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        settings: {
          styleRules: [
            {
              field: "status",
              condition: "=",
              value: "active",
              color: "#00ff00",
            },
            {
              field: "status",
              condition: "=",
              value: "inactive",
              color: "#ff0000",
            },
          ],
        },
      }),
    );
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    const config = settings.stylingConfig as Record<string, unknown>;
    expect(config.enabled).toBe(true);
    const rules = config.rules as Array<Record<string, unknown>>;
    expect(rules).toHaveLength(2);
    expect(rules[0].operator).toBe("==");
    expect(rules[0].color).toBe("#00ff00");
    expect(rules[1].color).toBe("#ff0000");
  });

  // --- P1: refresh rate ---

  it("maps refreshRate to cache settings", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        settings: { refreshRate: 300 },
      }),
    );
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    expect(settings.enableCache).toBe(true);
    expect(settings.cacheTtlMinutes).toBe(5);
  });

  it("ignores zero or negative refreshRate", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        settings: { refreshRate: 0 },
      }),
    );
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    expect(settings.enableCache).toBeUndefined();
  });

  // --- P1: parameter defaults ---

  it("maps defaultValue from settings", () => {
    const result = convertNeoDash(
      makeSingleReportDash({
        dashTitle: "T",
        settings: { defaultValue: "hello" },
      }),
    );
    const settings = result.layout.pages[0].widgets[0].settings as Record<
      string,
      unknown
    >;
    expect(settings.defaultValue).toBe("hello");
  });

  // --- Conversion notes ---

  it("returns notes for downgraded types", () => {
    const nd = {
      title: "T",
      version: "2.4",
      pages: [
        {
          title: "P1",
          reports: [
            {
              id: "r1",
              title: "3D Graph",
              type: "graph3d",
              query: "q",
              x: 0,
              y: 0,
              width: 6,
              height: 4,
            },
          ],
        },
      ],
    };
    const { notes } = convertNeoDashWithNotes(nd);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes[0]).toContain("graph3d");
    expect(notes[0]).toContain("2D");
  });

  it("returns notes for unknown types", () => {
    const nd = {
      title: "T",
      version: "2.4",
      pages: [
        {
          title: "P1",
          reports: [
            {
              id: "r1",
              title: "Unknown",
              type: "totally_unknown",
              query: "q",
              x: 0,
              y: 0,
              width: 6,
              height: 4,
            },
          ],
        },
      ],
    };
    const { notes } = convertNeoDashWithNotes(nd);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes[0]).toContain("JSON Viewer");
  });

  it("returns empty notes when all types map directly", () => {
    const { notes } = convertNeoDashWithNotes(
      makeSingleReportDash({ dashTitle: "T" }),
    );
    expect(notes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// convertNeoDashWithNotes — markdown content
// ---------------------------------------------------------------------------

describe("convertNeoDashWithNotes — markdown widgets", () => {
  const chartOptionsOf = (w: { settings?: unknown }) =>
    (w.settings as { chartOptions?: Record<string, unknown> }).chartOptions ??
    {};

  // A referenced parameter adds a Filters page in front of the report's own.
  const reportWidget = (nd: ReturnType<typeof makeNeoDash>) =>
    convertNeoDashWithNotes(nd).export.layout.pages.find(
      (p) => p.title !== "Filters",
    )!.widgets[0];

  it("moves text report.query into settings.chartOptions.content and clears widget.query", () => {
    const nd = makeNeoDash([
      makeReport({
        type: "text",
        title: "Welcome",
        query: "## Hello\n\nMarkdown content here.",
      }),
    ]);

    const { export: exp, notes } = convertNeoDashWithNotes(nd);
    const widget = exp.layout.pages[0].widgets[0];

    expect(widget.chartType).toBe("markdown");
    expect(widget.query).toBe("");
    expect(chartOptionsOf(widget).content).toBe(
      "## Hello\n\nMarkdown content here.",
    );
    expect(
      (widget.settings as Record<string, unknown>).content,
    ).toBeUndefined();
    expect(notes).toContain('Imported markdown content for "Welcome"');
  });

  it("handles 'markdown' type the same as 'text'", () => {
    const nd = makeNeoDash([
      makeReport({
        type: "markdown",
        title: "Notes",
        query: "**bold**",
      }),
    ]);

    const { export: exp } = convertNeoDashWithNotes(nd);
    const widget = exp.layout.pages[0].widgets[0];
    expect(widget.chartType).toBe("markdown");
    expect(widget.query).toBe("");
    expect(chartOptionsOf(widget).content).toBe("**bold**");
  });

  it("rewrites $neodash_ to $param_ inside markdown content", () => {
    const nd = makeNeoDash([
      makeReport({ type: "text", title: "P", query: "Year: $neodash_year" }),
    ]);
    const widget = reportWidget(nd);
    expect(chartOptionsOf(widget).content).toBe("Year: $param_year");
  });

  it("moves an iframe report.query into settings.chartOptions.url and clears widget.query", () => {
    const nd = makeNeoDash([
      makeReport({
        type: "iframe",
        title: "Site",
        query: "https://example.com/?y=$neodash_year",
      }),
    ]);
    const widget = reportWidget(nd);
    expect(widget.chartType).toBe("iframe");
    expect(widget.query).toBe("");
    expect(chartOptionsOf(widget).url).toBe(
      "https://example.com/?y=$param_year",
    );
  });

  it("does not add a markdown note when report.query is empty", () => {
    const nd = makeNeoDash([
      makeReport({ type: "text", title: "Empty MD", query: "" }),
    ]);
    const { notes } = convertNeoDashWithNotes(nd);
    expect(notes.some((n) => n.includes("Imported markdown content"))).toBe(
      false,
    );
  });

  it("leaves non-markdown widgets' query in place (no settings.content)", () => {
    const nd = makeNeoDash([
      makeReport({
        type: "bar",
        title: "Bar",
        query: "MATCH (n) RETURN n.year, count(*)",
      }),
    ]);
    const widget = reportWidget(nd);
    expect(widget.query).toBe("MATCH (n) RETURN n.year, count(*)");
    expect(chartOptionsOf(widget).content).toBeUndefined();
    expect(chartOptionsOf(widget).url).toBeUndefined();
  });

  it("gives a parameter only an iframe URL uses a Filters-page selector", () => {
    const nd = makeNeoDash(
      [makeReport({ type: "iframe", query: "https://x/?y=$neodash_year" })],
      { parameters: { neodash_year: "2020" } },
    );
    const pages = convertNeoDashWithNotes(nd).export.layout.pages;
    const filters = pages.find((p) => p.title === "Filters");
    expect(filters?.widgets.map((w) => w.settings?.title)).toContain("year");
  });

  it("renames and binds a number-range parameter used only in markdown", () => {
    const nd = makeNeoDash(
      [makeReport({ type: "text", query: "Max: $neodash_n" })],
      { parameters: { neodash_n: 5, neodash_n_max: 1 } },
    );
    const widget = reportWidget(nd);
    expect(chartOptionsOf(widget).content).toBe("Max: $param_n_range_max");
  });
});

// ---------------------------------------------------------------------------
// convertNeoDashWithNotes — parameter widgets
// ---------------------------------------------------------------------------

describe("convertNeoDashWithNotes — parameter widgets", () => {
  it("creates a parameter-select widget for each referenced + defined param", () => {
    const nd = makeNeoDash(
      [
        makeReport({
          query: "MATCH (n) WHERE n.year = $neodash_year RETURN n",
        }),
      ],
      { parameters: { neodash_year: 2024 } },
    );

    const { export: exp, notes } = convertNeoDashWithNotes(nd);
    expect(exp.layout.pages).toHaveLength(2); // Filters + original
    expect(exp.layout.pages[0].title).toBe("Filters");
    const filterWidget = exp.layout.pages[0].widgets[0];
    expect(filterWidget.chartType).toBe("parameter-select");
    const s = filterWidget.settings as Record<string, unknown>;
    const o = s.chartOptions as Record<string, unknown>;
    expect(o.parameterName).toBe("year");
    expect(o.parameterType).toBe("number-range");
    expect(o.defaultValue).toBe(2024);
    expect(o.rangeMin).toBe(0);
    expect(o.rangeMax).toBe(2024);
    // The app reads options from chartOptions only; nothing at the root.
    expect(s.parameterName).toBeUndefined();
    expect(s.defaultValue).toBeUndefined();
    expect(notes.some((n) => n.includes("$param_year"))).toBe(true);

    // Verify the original widget's query was rewritten from $neodash_year
    // → $param_year (CR finding: the test asserted filter creation but not
    // the parallel query-syntax conversion).
    const originalWidget = exp.layout.pages[1].widgets[0];
    expect(originalWidget.query).toContain("$param_year");
    expect(originalWidget.query).not.toContain("$neodash_year");
  });

  it("skips parameters that are defined but never referenced", () => {
    const nd = makeNeoDash([makeReport({ query: "MATCH (n) RETURN n" })], {
      parameters: { neodash_unused: "x", neodash_other: 5 },
    });

    const { export: exp, notes } = convertNeoDashWithNotes(nd);
    expect(exp.layout.pages).toHaveLength(1); // No Filters page
    expect(notes.filter((n) => n.includes("never referenced"))).toHaveLength(2);
  });

  it("creates parameter-select for referenced-but-undefined params with a warning note", () => {
    // Use realistic NeoDash syntax — convertParamSyntax rewrites it to $param_,
    // and the extractor sees the rewritten form (CR finding: tests should
    // exercise the conversion path, not bypass it).
    const nd = makeNeoDash([
      makeReport({
        query: "MATCH (n) WHERE n.name = $neodash_undeclared RETURN n",
      }),
    ]);

    const { export: exp, notes } = convertNeoDashWithNotes(nd);
    expect(exp.layout.pages).toHaveLength(2);
    const filterWidget = exp.layout.pages[0].widgets[0];
    const o = (filterWidget.settings as Record<string, unknown>)
      .chartOptions as Record<string, unknown>;
    expect(o.parameterName).toBe("undeclared");
    expect(o.defaultValue).toBeUndefined();
    expect(notes.some((n) => n.includes("not defined in NeoDash"))).toBe(true);
  });

  it("infers types correctly per default value", () => {
    // Use real NeoDash $neodash_ syntax so the conversion path is exercised
    // (CR finding: pre-converted $param_ bypasses convertParamSyntax).
    const nd = makeNeoDash(
      [
        makeReport({
          query:
            "$neodash_str $neodash_emp $neodash_arr $neodash_num $neodash_yn",
        }),
      ],
      {
        parameters: {
          neodash_str: "value",
          neodash_emp: "",
          neodash_arr: ["a"],
          neodash_num: 10,
          neodash_yn: "Y",
        },
      },
    );

    const { export: exp } = convertNeoDashWithNotes(nd);
    const byName = Object.fromEntries(
      exp.layout.pages[0].widgets.map((w) => [
        (w.settings?.chartOptions as Record<string, unknown>)
          .parameterName as string,
        (w.settings?.chartOptions as Record<string, unknown>)
          .parameterType as string,
      ]),
    );
    expect(byName.str).toBe("select");
    expect(byName.emp).toBe("text");
    expect(byName.arr).toBe("multi-select");
    expect(byName.num).toBe("number-range");
    expect(byName.yn).toBe("select");
  });

  it("strips the 'neodash_' prefix from parameter names", () => {
    const nd = makeNeoDash([makeReport({ query: "$neodash_userId" })], {
      parameters: { neodash_userId: "alice" },
    });

    const { export: exp } = convertNeoDashWithNotes(nd);
    expect(
      (
        exp.layout.pages[0].widgets[0].settings?.chartOptions as Record<
          string,
          unknown
        >
      ).parameterName,
    ).toBe("userId");
  });

  it("does not create a Filters page when no params are referenced", () => {
    const nd = makeNeoDash([makeReport({ query: "MATCH (n) RETURN n" })]);
    const { export: exp } = convertNeoDashWithNotes(nd);
    expect(exp.layout.pages).toHaveLength(1);
    expect(exp.layout.pages[0].title).toBe("Page 1");
  });

  it("tiles param widgets 4-per-row at w=3 h=2", () => {
    const params: Record<string, unknown> = {};
    const queryParts: string[] = [];
    for (let i = 0; i < 6; i++) {
      params[`neodash_p${i}`] = `v${i}`;
      queryParts.push(`$neodash_p${i}`);
    }
    const nd = makeNeoDash([makeReport({ query: queryParts.join(" ") })], {
      parameters: params,
    });

    const { export: exp } = convertNeoDashWithNotes(nd);
    const filtersGrid = exp.layout.pages[0].gridLayout;
    expect(filtersGrid).toHaveLength(6);
    // Row 0: 4 widgets at y=0, x=0/3/6/9
    expect(filtersGrid.slice(0, 4).map((g) => g.y)).toEqual([0, 0, 0, 0]);
    expect(filtersGrid.slice(0, 4).map((g) => g.x)).toEqual([0, 3, 6, 9]);
    // Row 1: 2 widgets at y=2, x=0/3
    expect(filtersGrid.slice(4, 6).map((g) => g.y)).toEqual([2, 2]);
    expect(filtersGrid.slice(4, 6).map((g) => g.x)).toEqual([0, 3]);
    // Every widget at w=3 h=2
    expect(filtersGrid.every((g) => g.w === 3 && g.h === 2)).toBe(true);
  });

  it("a numeric parameter's report binds to $param_<name>_max, a text one's stays $param_<name>", () => {
    const nd = makeNeoDash(
      [
        makeReport({
          query: "RETURN $neodash_year, $neodash_year_x, $neodash_who",
        }),
      ],
      {
        parameters: { neodash_year: 42, neodash_year_x: "a", neodash_who: "b" },
      },
    );
    const { export: exp } = convertNeoDashWithNotes(nd);
    expect(exp.layout.pages[1].widgets[0].query).toBe(
      "RETURN $param_year_max, $param_year_x, $param_who",
    );
  });

  it("a numeric parameter whose _max companion is another parameter gets a distinct filter name", () => {
    const nd = makeNeoDash(
      [
        makeReport({ query: "RETURN $neodash_year" }),
        makeReport({ query: "RETURN $neodash_year_max" }),
      ],
      { parameters: { neodash_year: 2020, neodash_year_max: "x" } },
    );
    const { export: exp } = convertNeoDashWithNotes(nd);
    const filters = exp.layout.pages[0].widgets.map(
      (w) =>
        (w.settings?.chartOptions as { parameterName: string }).parameterName,
    );
    expect(filters).toEqual(["year_range", "year_max"]);
    const queries = exp.layout.pages[1].widgets.map((w) => w.query);
    expect(queries).toEqual([
      "RETURN $param_year_range_max",
      "RETURN $param_year_max",
    ]);
  });

  it("the renamed filter skips a name another parameter already has", () => {
    const nd = makeNeoDash(
      [
        makeReport({ query: "RETURN $neodash_year" }),
        makeReport({ query: "RETURN $neodash_year_max" }),
        makeReport({ query: "RETURN $neodash_year_range" }),
      ],
      {
        parameters: {
          neodash_year: 2020,
          neodash_year_max: "x",
          neodash_year_range: "y",
        },
      },
    );
    const { export: exp } = convertNeoDashWithNotes(nd);
    const filters = exp.layout.pages[0].widgets.map(
      (w) =>
        (w.settings?.chartOptions as { parameterName: string }).parameterName,
    );
    expect(new Set(filters).size).toBe(filters.length);
    expect(filters).toEqual(["year_range_range", "year_max", "year_range"]);
    const queries = exp.layout.pages[1].widgets.map((w) => w.query);
    expect(queries).toEqual([
      "RETURN $param_year_range_range_max",
      "RETURN $param_year_max",
      "RETURN $param_year_range",
    ]);
  });

  it("a number-range filter gets three rows, the others two, and the next row clears it", () => {
    const nd = makeNeoDash(
      [
        makeReport({
          query: "$neodash_n $neodash_t $neodash_a $neodash_b $neodash_c",
        }),
      ],
      {
        parameters: {
          neodash_n: 5,
          neodash_t: "x",
          neodash_a: "y",
          neodash_b: "z",
          neodash_c: "w",
        },
      },
    );
    const { export: exp } = convertNeoDashWithNotes(nd);
    const { widgets, gridLayout } = exp.layout.pages[0];
    const hOf = (name: string) =>
      gridLayout.find(
        (g) =>
          (
            widgets.find((w) => w.id === g.i)!.settings as {
              chartOptions: Record<string, unknown>;
            }
          ).chartOptions.parameterName === name,
      )!;
    expect(hOf("n").h).toBe(3);
    expect(hOf("t").h).toBe(2);
    // fifth widget starts a new row below the three-row one
    expect(hOf("c").y).toBe(3);
  });

  it("number-range pre-populates rangeMin=min(default, 0) and rangeMax=max(default, 100)", () => {
    const nd = makeNeoDash(
      [
        makeReport({
          query: "$neodash_small $neodash_big $neodash_neg",
        }),
      ],
      { parameters: { neodash_small: 5, neodash_big: 500, neodash_neg: -10 } },
    );

    const { export: exp } = convertNeoDashWithNotes(nd);
    const byName = Object.fromEntries(
      exp.layout.pages[0].widgets.map((w) => [
        (w.settings?.chartOptions as Record<string, unknown>)
          .parameterName as string,
        w.settings?.chartOptions as Record<string, unknown>,
      ]),
    );
    expect(byName.small.rangeMin).toBe(0);
    expect(byName.small.rangeMax).toBe(100); // max(5, 100)
    expect(byName.big.rangeMin).toBe(0);
    expect(byName.big.rangeMax).toBe(500);
    // CR caught: negative defaults need rangeMin to widen below 0
    expect(byName.neg.rangeMin).toBe(-10);
    expect(byName.neg.rangeMax).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// convertNeoDashWithNotes — connectionId default
// ---------------------------------------------------------------------------

describe("convertNeoDashWithNotes — defaultConnectionId", () => {
  it("stamps the provided id on every widget", () => {
    const nd = makeNeoDash([makeReport({ id: "a" }), makeReport({ id: "b" })]);
    const { export: exp } = convertNeoDashWithNotes(nd, "conn-123");
    for (const w of exp.layout.pages[0].widgets) {
      expect(w.connectionId).toBe("conn-123");
    }
  });

  it("falls back to empty string when omitted", () => {
    const nd = makeNeoDash([makeReport()]);
    const { export: exp } = convertNeoDashWithNotes(nd);
    expect(exp.layout.pages[0].widgets[0].connectionId).toBe("");
  });

  it("filter widgets always have connectionId='' (no connection needed)", () => {
    const nd = makeNeoDash([makeReport({ query: "$param_x" })], {
      parameters: { neodash_x: "v" },
    });
    const { export: exp } = convertNeoDashWithNotes(nd, "conn-123");
    // Original page widgets get the stamped connection
    expect(exp.layout.pages[1].widgets[0].connectionId).toBe("conn-123");
    // Filter widgets are parameter-select, no query, no connection
    expect(exp.layout.pages[0].widgets[0].connectionId).toBe("");
  });
});

describe("convertNeoDashWithNotes — multi-rule click actions (#882)", () => {
  const tableWith = (actionsRules: Record<string, unknown>[]) => {
    const nd = makeNeoDash([
      makeReport({
        type: "table",
        title: "Standard selection",
        query: "MATCH (n) RETURN n",
        settings: { actionsRules },
      }),
    ]);
    nd.pages.push({ title: "Page 2", reports: [] });
    return nd;
  };
  const setVar = (
    field: string,
    value: string,
    param: string,
    cond = "Click",
  ) => ({
    condition: cond,
    field,
    value,
    customization: "set variable",
    customizationValue: param,
  });
  const rulesOf = (nd: ReturnType<typeof makeNeoDash>) => {
    const { export: exp, notes } = convertNeoDashWithNotes(nd);
    const ca = (
      exp.layout.pages[0].widgets[0].settings as Record<string, unknown>
    ).clickAction as { rules?: Record<string, unknown>[] } | undefined;
    return { rules: ca?.rules, clickAction: ca, notes, exp };
  };

  it("imports every rule of the report and notes nothing dropped", () => {
    const { rules, notes } = rulesOf(
      tableWith([
        setVar("Select", "SponsorModelIg", "sponsor_model"),
        setVar("Select", "15", "sponsor_version_number"),
      ]),
    );
    expect(rules?.map((r) => [r.triggerColumn, r.valueColumn])).toEqual([
      ["Select", "SponsorModelIg"],
      ["Select", "15"],
    ]);
    expect(
      rules?.map(
        (r) => (r.parameterMapping as Record<string, unknown>).parameterName,
      ),
    ).toEqual(["sponsor_model", "sponsor_version_number"]);
    expect(notes.some((n) => /dropped/i.test(n))).toBe(false);
  });

  it("two rules on different fields give two trigger columns", () => {
    const { rules } = rulesOf(
      tableWith([setVar("A", "A", "pa"), setVar("B", "B", "pb")]),
    );
    expect(rules?.map((r) => r.triggerColumn)).toEqual(["A", "B"]);
  });

  it("a rule that cannot be converted is still named in a note", () => {
    const { rules, notes } = rulesOf(
      tableWith([
        setVar("A", "A", "pa"),
        { condition: "Click", field: "B", customization: "do something weird" },
      ]),
    );
    expect(rules).toHaveLength(1);
    expect(
      notes.some(
        (n) =>
          n.includes("Standard selection") &&
          /dropped 1 click action rule.*could not be converted/.test(n),
      ),
    ).toBe(true);
  });

  it("a navigate rule on a column imports beside a parameter rule (#2649)", () => {
    const { rules, notes, clickAction, exp } = rulesOf(
      tableWith([
        {
          field: "Name",
          value: "1/Page 2",
          customization: "set page",
        },
        setVar("Select", "uid", "model"),
      ]),
    );
    // The action carries its first rule's type, as the editor saves it.
    expect(clickAction).toMatchObject({ type: "navigate-to-page" });
    expect(rules?.map((r) => [r.type, r.triggerColumn])).toEqual([
      ["navigate-to-page", "Name"],
      ["set-parameter", "Select"],
    ]);
    expect(rules?.[0].targetPageId).toBe(exp.layout.pages[1].id);
    expect(notes.some((n) => /dropped/.test(n))).toBe(false);
  });

  it("a rule with no column beside column rules is dropped with a note that says why", () => {
    const { rules, notes } = rulesOf(
      tableWith([setVar("", "", "pa"), setVar("B", "B", "pb")]),
    );
    expect(rules?.map((r) => r.triggerColumn)).toEqual(["B"]);
    expect(notes).toEqual([
      '"Standard selection": dropped 1 click action rule(s) with no column: a table rule needs one',
    ]);
  });

  it("with no column anywhere the first rule stays and the rest are named truthfully", () => {
    const { clickAction, notes } = rulesOf(
      tableWith([setVar("", "", "pa"), setVar("", "", "pb")]),
    );
    expect(clickAction).toMatchObject({
      parameterMapping: { parameterName: "pa" },
    });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/dropped 1 .*no column/);
    expect(notes[0]).not.toMatch(/could not be converted/);
  });

  it("a null entry in actionsRules is skipped, not a crash", () => {
    const { rules } = rulesOf(
      tableWith([null as never, setVar("B", "B", "pb")]),
    );
    expect(rules?.map((r) => r.triggerColumn)).toEqual(["B"]);
  });

  it("a chart whose only rule cannot be converted is named in a note", () => {
    const nd = makeNeoDash([
      makeReport({
        type: "bar",
        title: "Bars",
        query: "MATCH (n) RETURN n",
        settings: {
          actionsRules: [
            {
              condition: "Click",
              field: "A",
              customization: "do something weird",
            },
          ],
        },
      }),
    ]);
    const { clickAction, notes } = rulesOf(nd);
    expect(clickAction).toBeUndefined();
    expect(notes).toEqual([
      '"Bars": dropped 1 click action rule(s) that could not be converted',
    ]);
  });

  it("a rowCheck rule first and a Click rule second: the click imports, the checkbox rule is named", () => {
    const { rules, notes } = rulesOf(
      tableWith([
        setVar("A", "A", "checked", "rowCheck"),
        setVar("B", "B", "clicked"),
      ]),
    );
    expect(rules?.map((r) => r.triggerColumn)).toEqual(["B"]);
    expect(notes.filter((n) => n.includes("row-checkbox"))).toEqual([
      '"Standard selection": dropped a row-checkbox rule — tables have no row checkboxes',
    ]);
    expect(notes.some((n) => /could not be converted/.test(n))).toBe(false);
  });

  it("a rowCheck rule alone imports no click action and one note", () => {
    const { clickAction, notes } = rulesOf(
      tableWith([setVar("A", "A", "checked", "rowCheck")]),
    );
    expect(clickAction).toBeUndefined();
    expect(notes.filter((n) => /row-checkbox/.test(n))).toHaveLength(1);
  });

  it("a chart keeps its first rule and names the others", () => {
    const nd = makeNeoDash([
      makeReport({
        type: "bar",
        title: "Bars",
        query: "MATCH (n) RETURN n",
        settings: {
          actionsRules: [setVar("A", "A", "pa"), setVar("B", "B", "pb")],
        },
      }),
    ]);
    const { clickAction, notes } = rulesOf(nd);
    expect(clickAction).toMatchObject({
      type: "set-parameter",
      parameterMapping: { parameterName: "pa" },
    });
    expect(notes.some((n) => /dropped 1 secondary click action/.test(n))).toBe(
      true,
    );
  });

  it("does not add a dropped-rule note for a single-rule action", () => {
    const nd = makeNeoDash([
      makeReport({
        type: "table",
        title: "Single",
        query: "MATCH (n) RETURN n",
        settings: {
          actionsRules: [
            {
              condition: "Click",
              field: "Select",
              value: "x",
              customization: "set variable",
              customizationValue: "p",
            },
          ],
        },
      }),
    ]);
    const { notes } = convertNeoDashWithNotes(nd);
    expect(notes.some((n) => /dropped.*click action/i.test(n))).toBe(false);
  });
});

describe("convertNeoDash — table click actions become rules (#2631)", () => {
  const stringRule = (value?: string) => ({
    condition: "Click",
    field: "name",
    ...(value === undefined ? {} : { value }),
    customization: "set variable",
    customizationValue: "customer",
  });
  const objectRule = (value?: string) => ({
    field: "name",
    ...(value === undefined ? {} : { value }),
    customization: { type: "set-parameter", parameterName: "customer" },
  });

  const widgetFor = (type: string, rule: Record<string, unknown>) =>
    convertNeoDash(
      makeSingleReportDash({ type, settings: { actionsRules: [rule] } }),
    ).layout.pages[0].widgets[0];
  const clickActionOf = (w: DashboardWidget) =>
    (w.settings as Record<string, unknown>).clickAction;

  it.each([
    ["string shape", stringRule("customerId")],
    ["object shape", objectRule("customerId")],
  ])(
    "a table %s gives one rule with triggerColumn and valueColumn",
    (_n, r) => {
      expect(clickActionOf(widgetFor("table", r))).toEqual({
        type: "set-parameter",
        rules: [
          {
            id: expect.any(String),
            triggerColumn: "name",
            type: "set-parameter",
            parameterMapping: {
              parameterName: "customer",
              sourceField: "name",
            },
            valueColumn: "customerId",
          },
        ],
      });
    },
  );

  it.each([
    ["empty value", stringRule("")],
    ["value equal to field", stringRule("name")],
    ["no value", objectRule()],
  ])("%s: the rule has no valueColumn", (_n, r) => {
    const action = clickActionOf(widgetFor("table", r)) as {
      rules: Record<string, unknown>[];
    };
    expect(action.rules).toHaveLength(1);
    expect(action.rules[0].triggerColumn).toBe("name");
    expect("valueColumn" in action.rules[0]).toBe(false);
  });

  it("a padded field is trimmed in the rule and the mapping, as NeoDash trims it", () => {
    const r = { ...stringRule("customerId"), field: " name " };
    expect(clickActionOf(widgetFor("table", r))).toMatchObject({
      rules: [
        {
          triggerColumn: "name",
          parameterMapping: { parameterName: "customer", sourceField: "name" },
          valueColumn: "customerId",
        },
      ],
    });
  });

  it("a whitespace-only value counts as empty", () => {
    const action = clickActionOf(widgetFor("table", stringRule("  "))) as {
      rules: Record<string, unknown>[];
    };
    expect("valueColumn" in action.rules[0]).toBe(false);
  });

  it.each([
    ["empty field", ""],
    ["missing field", undefined],
    ["non-string field", { name: "x" }],
    ["whitespace field", "  "],
  ])("%s keeps the legacy action: every column is clickable", (_n, field) => {
    const r = { ...stringRule("customerId"), field };
    const action = clickActionOf(widgetFor("table", r)) as Record<
      string,
      unknown
    >;
    expect(action.rules).toBeUndefined();
    expect(action.type).toBe("set-parameter");
  });

  it("a bar report converts exactly as before (legacy action, no rules)", () => {
    expect(clickActionOf(widgetFor("bar", stringRule("customerId")))).toEqual({
      type: "set-parameter",
      parameterMapping: { parameterName: "customer", sourceField: "name" },
    });
    expect(clickActionOf(widgetFor("bar", objectRule("customerId")))).toEqual({
      type: "set-parameter",
      parameterMapping: { parameterName: "customer", sourceField: "name" },
    });
  });

  it("through the resolver: a name cell sets the row's customerId, a customerId cell does nothing", () => {
    const widget = widgetFor("table", stringRule("customerId"));
    const row = { name: "Ada", customerId: "c-42" };
    const click = (column: string) => ({
      _clickedColumn: column,
      _clickedValue: row[column as keyof typeof row],
      _clickedRow: row,
    });
    expect(
      resolveClickActions(widget, click("name"))?.setParameter,
    ).toMatchObject({ parameterName: "customer", value: "c-42" });
    expect(resolveClickActions(widget, click("customerId"))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// convertNeoDashWithNotes — the dashboard's own selectors (#2682)
// ---------------------------------------------------------------------------

describe("convertNeoDashWithNotes — select reports (#2682)", () => {
  const select = (
    name: string,
    query: string,
    settings: Record<string, unknown> = {},
  ) =>
    makeReport({
      type: "select",
      title: name,
      query,
      settings: {
        type: "Custom Query",
        parameterName: `neodash_${name}`,
        ...settings,
      },
    });
  const chartOptionsOf = (w: DashboardWidget) =>
    (w.settings?.chartOptions ?? {}) as Record<string, unknown>;
  const own = (nd: ReturnType<typeof makeNeoDash>, name: string) =>
    convertNeoDashWithNotes(nd)
      .export.layout.pages.flatMap((p) => p.widgets)
      .find((w) => w.settings?.title === name) as DashboardWidget;

  it("moves the settings to chartOptions, rewrites $input and clears the query", () => {
    const nd = makeNeoDash([
      select(
        "klass",
        "MATCH (n) WHERE n.x CONTAINS $input RETURN n.x AS value",
      ),
    ]);
    const w = own(nd, "klass");
    expect(chartOptionsOf(w)).toMatchObject({
      parameterName: "klass",
      parameterType: "select",
      seedQuery:
        "MATCH (n) WHERE n.x CONTAINS $param_search RETURN n.x AS value",
      searchable: true,
    });
    expect(w.query).toBe("");
  });

  it.each([
    ["Free Text", {}, "text"],
    ["Date Picker", {}, "date"],
    ["Custom Query", { multiSelector: true }, "multi-select"],
    ["Node Property", {}, "select"],
  ])("maps type %s %j to %s", (type, extra, expected) => {
    const nd = makeNeoDash([
      select("p", "RETURN 1 AS value", { type, ...extra }),
    ]);
    const opts = chartOptionsOf(own(nd, "p"));
    expect(opts.parameterType).toBe(expected);
    // Only an option-backed selector has a seed.
    expect("seedQuery" in opts).toBe(
      expected === "select" || expected === "multi-select",
    );
  });

  it("names the parent only when the query reads exactly one other parameter", () => {
    const nd = makeNeoDash([
      select("a", "RETURN 1 AS value"),
      select("one", "RETURN $neodash_a AS value, $neodash_one AS display"),
      select("two", "RETURN $neodash_a, $neodash_b AS value"),
    ]);
    expect(chartOptionsOf(own(nd, "one")).parentParameterName).toBe("a");
    expect(chartOptionsOf(own(nd, "two")).parentParameterName).toBeUndefined();
  });

  it("a range rewrite leaves $param_search, the typed text, in a selector's seed", () => {
    const nd = makeNeoDash(
      [
        select("klass", "MATCH (n) WHERE n.x CONTAINS $input RETURN n.x"),
        makeReport({ query: "RETURN $neodash_search" }),
      ],
      { parameters: { neodash_search: 5 } },
    );
    expect(chartOptionsOf(own(nd, "klass")).seedQuery).toBe(
      "MATCH (n) WHERE n.x CONTAINS $param_search RETURN n.x",
    );
  });

  it("does not make a multi-select the parent, whose cascade needs one value", () => {
    const nd = makeNeoDash([
      select("tags", "RETURN 1 AS value", { multiSelector: true }),
      select("child", "RETURN $neodash_tags AS value"),
    ]);
    expect(
      chartOptionsOf(own(nd, "child")).parentParameterName,
    ).toBeUndefined();
  });

  it("sets no parent on two selectors that read each other, so a pick does not clear both", () => {
    const nd = makeNeoDash([
      select("num", "RETURN $neodash_sub AS value"),
      select("sub", "RETURN $neodash_num AS value"),
    ]);
    expect(chartOptionsOf(own(nd, "num")).parentParameterName).toBeUndefined();
    expect(chartOptionsOf(own(nd, "sub")).parentParameterName).toBeUndefined();
  });

  it("keeps a parent a partner reads back when the partner has another parent of its own", () => {
    const nd = makeNeoDash([
      select("c", "RETURN 1 AS value"),
      select("a", "RETURN $neodash_b AS value"),
      select("b", "RETURN $neodash_a, $neodash_c AS value"),
    ]);
    expect(chartOptionsOf(own(nd, "a")).parentParameterName).toBe("b");
    expect(chartOptionsOf(own(nd, "b")).parentParameterName).toBeUndefined();
  });

  it("adds no second selector on Filters for a parameter a dashboard selector sets, and carries its default", () => {
    const nd = makeNeoDash(
      [
        select("klass", "RETURN 1 AS value"),
        makeReport({ query: "MATCH (n) WHERE n.k = $neodash_klass RETURN n" }),
      ],
      { parameters: { neodash_klass: "A" } },
    );
    const pages = convertNeoDashWithNotes(nd).export.layout.pages;
    expect(pages.find((p) => p.title === "Filters")).toBeUndefined();
    expect(chartOptionsOf(own(nd, "klass")).defaultValue).toBe("A");
  });

  it("counts a parameter only a selector's query reads, but not the typed text", () => {
    const nd = makeNeoDash([
      select("child", "RETURN $neodash_root, $input AS value"),
    ]);
    const filters = convertNeoDashWithNotes(nd).export.layout.pages.find(
      (p) => p.title === "Filters",
    );
    expect(filters?.widgets.map((w) => w.settings?.title)).toEqual(["root"]);
  });
  it("gives every selector that sets one parameter its parent and default", () => {
    const nd = {
      ...makeNeoDash([], { parameters: { neodash_k: "A" } }),
      pages: [
        {
          title: "P1",
          reports: [select("k", "RETURN $neodash_root AS value")],
        },
        {
          title: "P4",
          reports: [select("k", "RETURN $neodash_root AS value")],
        },
      ],
    };
    const copies = convertNeoDashWithNotes(nd)
      .export.layout.pages.flatMap((p) => p.widgets)
      .map(chartOptionsOf)
      .filter((o) => o.parameterName === "k");
    expect(copies).toHaveLength(2);
    for (const o of copies) {
      expect(o).toMatchObject({
        parentParameterName: "root",
        defaultValue: "A",
      });
    }
  });

  it("rewrites a selector's seed when its parameter is a range bound to _max", () => {
    const nd = makeNeoDash(
      [
        select("child", "RETURN $neodash_n AS value"),
        makeReport({ query: "RETURN $neodash_n" }),
      ],
      { parameters: { neodash_n: 5 } },
    );
    expect(chartOptionsOf(own(nd, "child")).seedQuery).toBe(
      "RETURN $param_n_max AS value",
    );
  });

  it("notes a NeoDash parameter named search, which the typed text shadows", () => {
    const nd = makeNeoDash(
      [select("child", "RETURN $neodash_search AS value")],
      {
        parameters: { neodash_search: "x" },
      },
    );
    expect(
      convertNeoDashWithNotes(nd).notes.some((n) => n.includes("typed text")),
    ).toBe(true);
  });
});

describe("convertNeoDashWithNotes — an empty default means all (#2683)", () => {
  const selectors = (
    nd: ReturnType<typeof makeNeoDash>,
  ): Record<string, unknown>[] =>
    convertNeoDashWithNotes(nd)
      .export.layout.pages.flatMap((p) => p.widgets)
      .filter((w) => w.chartType === "parameter-select")
      .map((w) => (w.settings?.chartOptions ?? {}) as Record<string, unknown>);
  const reads = makeReport({
    query: "RETURN $neodash_a, $neodash_b, $neodash_c, $neodash_d",
  });

  it.each([
    ["a Filters-page text", "", "text", ""],
    ["a Filters-page multi-select", [], "multi-select", []],
  ])("%s with an empty default is optional and sends it", (_n, v, type, e) => {
    const nd = makeNeoDash([reads], { parameters: { neodash_a: v } });
    expect(selectors(nd)[0]).toMatchObject({
      parameterType: type,
      optional: true,
      emptyValue: e,
    });
  });

  it.each([
    ["select", {}, "", "", true],
    ["multi", { multiSelector: true }, [], [], true],
    ["a set default", {}, "A", undefined, false],
    ["multi with a text default", { multiSelector: true }, "", undefined, true],
  ])(
    "the dashboard's own %s selector, default %j",
    (_n, extra, value, empty, optional) => {
      const nd = makeNeoDash(
        [
          makeReport({
            type: "select",
            title: "a",
            query: "RETURN 1 AS value",
            settings: {
              type: "Custom Query",
              parameterName: "neodash_a",
              ...extra,
            },
          }),
          makeReport({ query: "RETURN $neodash_a" }),
        ],
        { parameters: { neodash_a: value } },
      );
      const own = selectors(nd).find((o) => o.seedQuery);
      expect(own?.optional).toBe(optional ? true : undefined);
      expect(own?.emptyValue).toEqual(empty);
    },
  );

  it("leaves a parameter with no NeoDash default, or a set one, required", () => {
    const nd = makeNeoDash([reads], { parameters: { neodash_a: "x" } });
    for (const o of selectors(nd)) {
      expect(o.optional).toBeUndefined();
      expect(o.emptyValue).toBeUndefined();
    }
  });
});

describe("convertNeoDashWithNotes — set page actions (#2637)", () => {
  const twoPages = (type: string, rule: Record<string, unknown>) => ({
    title: "D",
    version: "2.4",
    pages: [
      {
        title: "Overview",
        reports: [
          makeReport({ type, title: "W", settings: { actionsRules: [rule] } }),
        ],
      },
      { title: "Detail", reports: [] },
    ],
  });
  const setPage = (value: string) => ({
    condition: "Click",
    field: "name",
    value,
    customization: "set page",
  });
  const run = (type: string, rule: Record<string, unknown>) => {
    const { export: exp, notes } = convertNeoDashWithNotes(
      twoPages(type, rule),
    );
    const widget = exp.layout.pages[0].widgets[0];
    return {
      widget,
      detailId: exp.layout.pages[1].id,
      notes,
      clickAction: (widget.settings as Record<string, unknown>).clickAction as
        Record<string, unknown> | undefined,
    };
  };

  it("a chart's set page action targets the imported page", () => {
    const { clickAction, detailId, notes } = run("bar", setPage("1/Detail"));
    expect(clickAction).toEqual({
      type: "navigate-to-page",
      targetPageId: detailId,
    });
    expect(notes.some((n) => /dropped/.test(n))).toBe(false);
  });

  it("a table's set page action is a rule on the field column", () => {
    const { clickAction, detailId } = run("table", setPage("1/Detail"));
    expect(clickAction).toMatchObject({
      type: "navigate-to-page",
      rules: [
        {
          type: "navigate-to-page",
          triggerColumn: "name",
          targetPageId: detailId,
        },
      ],
    });
  });

  it("finds the page by its name, whatever the number says", () => {
    const { clickAction, detailId } = run("bar", setPage("7/Detail"));
    expect(clickAction?.targetPageId).toBe(detailId);
  });

  it("a click on the converted widget navigates to that page", () => {
    const { widget, detailId } = run("table", setPage("1/Detail"));
    expect(
      resolveClickActions(widget, { _clickedColumn: "name", name: "x" }),
    ).toEqual({ navigateToPageId: detailId });
  });

  it.each([
    [
      "a value naming no page",
      setPage("5/Nowhere"),
      /"set page".*"5\/Nowhere"/,
    ],
    [
      "an object-form navigate",
      { field: "name", customization: { type: "navigate", pageId: "p2" } },
      /navigate/,
    ],
    ["a value with no slash", setPage("Detail"), /"set page".*"Detail"/],
    ["an empty value", setPage(""), /"set page"/],
  ])("%s is dropped with one note", (_n, rule, pattern) => {
    const { clickAction, notes } = run("bar", rule);
    expect(clickAction).toBeUndefined();
    const dropped = notes.filter((n) => pattern.test(n));
    expect(dropped).toHaveLength(1);
    expect(notes.filter((n) => /could not be converted/.test(n))).toHaveLength(
      0,
    );
  });

  it("two pages of one title: the number picks, as in NeoDash", () => {
    const nd = twoPages("bar", setPage("2/Detail"));
    nd.pages.push({ title: "Detail", reports: [] });
    const { export: exp } = convertNeoDashWithNotes(nd);
    const ca = (
      exp.layout.pages[0].widgets[0].settings as Record<string, unknown>
    ).clickAction as Record<string, unknown>;
    expect(ca.targetPageId).toBe(exp.layout.pages[2].id);
  });
});

describe("convertNeoDash — APOC parameter map keys (#2750)", () => {
  const convert = (query: string, params: Record<string, unknown> = {}) =>
    convertNeoDash(
      makeNeoDash([makeReport({ query })], { parameters: params }),
    ).layout.pages.at(-1)!.widgets[0].query;

  it.each([
    [
      "apoc.cypher.run",
      'CALL apoc.cypher.run("RETURN $neodash_a", {neodash_a: $neodash_a}) YIELD value RETURN value',
      'CALL apoc.cypher.run("RETURN $param_a", {param_a: $param_a}) YIELD value RETURN value',
    ],
    [
      "apoc.when, several keys, a comment before one",
      "CALL apoc.when(true, 'RETURN $neodash_a, $neodash_b', '', {neodash_a:$neodash_a,\n // the second\n neodash_b : 1}) YIELD value RETURN value",
      "CALL apoc.when(true, 'RETURN $param_a, $param_b', '', {param_a:$param_a,\n // the second\n param_b : 1}) YIELD value RETURN value",
    ],
    [
      "a map inside a sub-query",
      `CALL apoc.cypher.run("CALL apoc.cypher.run('RETURN $neodash_a', {neodash_a: $neodash_a}) YIELD value RETURN value", {neodash_a: $neodash_a})`,
      `CALL apoc.cypher.run("CALL apoc.cypher.run('RETURN $param_a', {param_a: $param_a}) YIELD value RETURN value", {param_a: $param_a})`,
    ],
    [
      "a map inside a sub-query that also holds escaped quotes",
      String.raw`CALL apoc.cypher.run("WITH \"x\" AS t, \"y\" AS u, \"z\" AS v CALL apoc.cypher.run('RETURN $neodash_a', {neodash_a: $neodash_a}) YIELD value RETURN value", {neodash_a: $neodash_a})`,
      String.raw`CALL apoc.cypher.run("WITH \"x\" AS t, \"y\" AS u, \"z\" AS v CALL apoc.cypher.run('RETURN $param_a', {param_a: $param_a}) YIELD value RETURN value", {param_a: $param_a})`,
    ],
    [
      "the sub-query returns a column of the same name",
      'CALL apoc.cypher.run("RETURN $neodash_a AS neodash_a", {neodash_a: $neodash_a}) YIELD value RETURN value.neodash_a AS a',
      'CALL apoc.cypher.run("RETURN $param_a AS neodash_a", {param_a: $param_a}) YIELD value RETURN value.neodash_a AS a',
    ],
    [
      "the call is split over lines",
      "CALL apoc.cypher.\n  run('RETURN $neodash_a', {neodash_a: 1})",
      "CALL apoc.cypher.\n  run('RETURN $param_a', {param_a: 1})",
    ],
    [
      "a comment reads it as a property",
      "CALL apoc.cypher.run('RETURN $neodash_a', {neodash_a: 1}) // see m.neodash_a",
      "CALL apoc.cypher.run('RETURN $param_a', {param_a: 1}) // see m.neodash_a",
    ],
  ])("renames the key with the parameter: %s", (_n, query, expected) => {
    expect(convert(query)).toBe(expected);
  });

  it.each([
    ["no string reads it", "RETURN {neodash_a: $neodash_a} AS m"],
    ["the key is in a comment", "RETURN '$neodash_a' // {neodash_a: 1}"],
    ["the key is data in a string", "RETURN '$neodash_a', '{neodash_a: 1}'"],
    [
      "another parameter is the one in the string",
      "RETURN '$neodash_ab', {neodash_a: 1}",
    ],
    ["the name is no map key", "MATCH (neodash_a) RETURN '$neodash_a'"],
    [
      "nothing can run the string",
      "WITH {neodash_a: 1} AS m RETURN toUpper('$neodash_a'), m.neodash_a",
    ],
  ])("leaves the key alone when %s", (_n, query) => {
    expect(convert(query)).toBe(query.replaceAll("$neodash_", "$param_"));
  });

  it("imports a string of many escaped quotes", () => {
    const query = 'RETURN "' + '\\"'.repeat(5000) + ' $neodash_a"';
    expect(convert(query)).toBe(query.replace("$neodash_a", "$param_a"));
  });

  it("reads thousands of names in one pass", () => {
    const names = Array.from({ length: 8000 }, (_, i) => `$neodash_p${i}`);
    const before = process.cpuUsage();
    convert(`RETURN '${names.join(" ")}'`);
    // One pass per name took about 5 s of CPU.
    expect(process.cpuUsage(before).user).toBeLessThan(2_000_000);
  });

  it("renames the key of a selector's typed text", () => {
    const report = makeReport({
      type: "select",
      query:
        'CALL apoc.cypher.run("RETURN 1 AS value WHERE $input <> 1", {input: $input}) YIELD value RETURN value',
      settings: { parameterName: "neodash_a" },
    });
    const [widget] = convertNeoDash(makeNeoDash([report])).layout.pages[0]
      .widgets;
    expect(widget.settings?.chartOptions).toMatchObject({
      seedQuery:
        'CALL apoc.cypher.run("RETURN 1 AS value WHERE $param_search <> 1", {param_search: $param_search}) YIELD value RETURN value',
    });
  });

  it("renames the key again when a number becomes the range's upper bound", () => {
    expect(
      convert(
        "CALL apoc.cypher.run('RETURN $neodash_n', {neodash_n: $neodash_n})",
        {
          neodash_n: 5,
        },
      ),
    ).toBe(
      "CALL apoc.cypher.run('RETURN $param_n_max', {param_n_max: $param_n_max})",
    );
  });
});

describe("convertNeoDashWithNotes — saved object values (#2751)", () => {
  const int = (low: number, high = 0) => ({ low, high });
  const date = (hour = 0) => ({
    year: int(2025),
    month: int(5),
    day: int(30),
    hour: int(hour),
    minute: int(0),
    second: int(0),
    nanosecond: int(0),
  });
  const convert = (value: unknown) => {
    const { export: exp, notes } = convertNeoDashWithNotes(
      makeNeoDash([makeReport({ query: "RETURN $neodash_a" })], {
        parameters: { neodash_a: value },
      }),
    );
    const [filter] = exp.layout.pages[0].widgets;
    return {
      opts: filter.settings?.chartOptions as Record<string, unknown>,
      notes: notes.join("\n"),
    };
  };

  it("an empty object is no value: optional, sends null", () => {
    const { opts, notes } = convert({});
    expect(opts).toEqual({
      parameterName: "a",
      parameterType: "select",
      optional: true,
    });
    expect(notes).not.toContain("could not be imported");
  });

  it.each([
    ["a date", date(), "date", "2025-05-30"],
    ["a local datetime", date(10), "date", "2025-05-30"],
    [
      "a datetime with an offset",
      { ...date(10), timeZoneOffsetSeconds: int(7200) },
      "date",
      "2025-05-30",
    ],
    [
      "a datetime with a time zone",
      { ...date(10), timeZoneId: "Europe/Rome" },
      "date",
      "2025-05-30",
    ],
    [
      "a date of plain numbers",
      { year: 2025, month: 5, day: 30 },
      "date",
      "2025-05-30",
    ],
    ["an integer", int(42), "number-range", 42],
    ["a negative integer", int(-5, -1), "number-range", -5],
    ["an integer above 32 bits", int(0, 1), "number-range", 2 ** 32],
    [
      "a list of integers and dates",
      [int(1), date()],
      "multi-select",
      [1, "2025-05-30"],
    ],
  ])(
    "%s becomes the value its selector stores",
    (_n, value, type, expected) => {
      const { opts } = convert(value);
      expect(opts.parameterType).toBe(type);
      expect(opts.defaultValue).toEqual(expected);
    },
  );

  it("says so when a saved date loses its time of day", () => {
    expect(convert(date(10)).notes).toContain("time of day");
    expect(convert(date()).notes).not.toContain("time of day");
  });

  it.each([
    ["a map", { foo: 1 }],
    ["a list of maps", [{ name: "x" }]],
    ["a map with its integers and dates", { n: int(1), since: date(9) }],
    ["a point", { x: 1, y: 2, srid: int(4326) }],
    [
      "a map with date fields and others",
      { year: 2025, month: 5, day: 30, label: "fiscal" },
    ],
  ])("keeps %s as the default, as saved", (_n, value) => {
    const { opts, notes } = convert(value);
    expect(opts.defaultValue).toEqual(value);
    expect(notes).not.toContain("time of day");
    expect(notes).not.toContain("could not be imported");
  });

  it.each([
    ["an integer beyond 2^53", int(0, 2 ** 30), "select"],
    ["a list holding one", [1, int(0, 2 ** 30)], "multi-select"],
    ["a list holding no value", [1, {}], "multi-select"],
  ])("leaves %s out and says so", (_n, value, type) => {
    const { opts, notes } = convert(value);
    expect(opts.parameterType).toBe(type);
    expect(opts.defaultValue).toBeUndefined();
    expect(opts.optional).toBeUndefined();
    expect(notes).toContain("$param_a");
    expect(notes).toContain("could not be imported");
  });

  it("says nothing about a value no query or selector uses", () => {
    const { notes } = convertNeoDashWithNotes(
      makeNeoDash([makeReport({})], {
        parameters: { neodash_a_display: [{ type: "div" }] },
      }),
    );
    expect(notes.join()).not.toContain("could not be imported");
  });

  it("converts the value of the dashboard's own selectors too", () => {
    const own = (name: string, settings: Record<string, unknown>) =>
      makeReport({
        type: "select",
        query: "RETURN 1 AS value",
        settings: { parameterName: `neodash_${name}`, ...settings },
      });
    const opts = convertNeoDash(
      makeNeoDash([own("a", {}), own("d", { type: "Date Picker" })], {
        parameters: { neodash_a: {}, neodash_d: date() },
      }),
    ).layout.pages[0].widgets.map(
      (w) => w.settings?.chartOptions as Record<string, unknown>,
    );
    expect(opts[0]).toMatchObject({ optional: true });
    expect(opts[0]).not.toHaveProperty("defaultValue");
    expect(opts[1]).toMatchObject({ defaultValue: "2025-05-30" });
  });
});
