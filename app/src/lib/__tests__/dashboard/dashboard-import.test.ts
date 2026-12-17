import { describe, it, expect } from "vitest";
import {
  neoboardExportSchema,
  applyConnectionMapping,
  dashboardLayoutSchema,
  validateDashboardLayout,
  stylingRuleSchema,
  stylingConfigSchema,
  colorScaleSchema,
  conditionalFormattingSchema,
} from "@/lib/dashboard/dashboard-import";
import type { DashboardLayoutV2 } from "@/lib/db/schema";

const VALID_EXPORT = {
  formatVersion: 1,
  exportedAt: "2024-01-01T00:00:00.000Z",
  dashboard: { name: "My Dashboard", description: null },
  connections: {
    conn_0: { name: "Neo4j Prod", type: "neo4j" },
    conn_1: { name: "PG Analytics", type: "postgresql" },
  },
  layout: {
    version: 2,
    pages: [
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "bar",
            connectionId: "conn_0",
            query: "MATCH (n) RETURN n",
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 6, h: 4 }],
      },
    ],
  },
};

describe("neoboardExportSchema", () => {
  it("accepts a valid NeoBoard export", () => {
    const result = neoboardExportSchema.safeParse(VALID_EXPORT);
    expect(result.success).toBe(true);
  });

  it("rejects a widget with an empty chartType (#2326)", () => {
    const bad = structuredClone(VALID_EXPORT);
    bad.layout.pages[0].widgets[0].chartType = "";
    expect(neoboardExportSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects missing formatVersion", () => {
    const { formatVersion: _fv, ...noVersion } = VALID_EXPORT;
    const result = neoboardExportSchema.safeParse(noVersion);
    expect(result.success).toBe(false);
  });

  it("rejects formatVersion: 2 (only v1 supported)", () => {
    const result = neoboardExportSchema.safeParse({
      ...VALID_EXPORT,
      formatVersion: 2,
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid layout (missing version: 2)", () => {
    const result = neoboardExportSchema.safeParse({
      ...VALID_EXPORT,
      layout: { pages: [] },
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty dashboard name", () => {
    const result = neoboardExportSchema.safeParse({
      ...VALID_EXPORT,
      dashboard: { name: "", description: null },
    });
    expect(result.success).toBe(false);
  });

  it("accepts dashboard with description as a string", () => {
    const result = neoboardExportSchema.safeParse({
      ...VALID_EXPORT,
      dashboard: { name: "Test", description: "Some desc" },
    });
    expect(result.success).toBe(true);
  });

  // #2483: a tag the PUT route would refuse must not get in through a file.
  it.each([
    ["it-it", "it-IT"],
    ["de", "de"],
  ])("canonicalises the dashboard locale %j", (locale, stored) => {
    const result = neoboardExportSchema.parse({
      ...VALID_EXPORT,
      layout: { ...VALID_EXPORT.layout, settings: { locale } },
    });
    expect(result.layout.settings?.locale).toBe(stored);
  });

  it.each(["xx yy", "zz", ""])("rejects the dashboard locale %j", (locale) => {
    const result = neoboardExportSchema.safeParse({
      ...VALID_EXPORT,
      layout: { ...VALID_EXPORT.layout, settings: { locale } },
    });
    expect(result.success).toBe(false);
  });

  it("accepts empty connections map", () => {
    const page = VALID_EXPORT.layout.pages[0];
    const result = neoboardExportSchema.safeParse({
      ...VALID_EXPORT,
      connections: {},
      layout: {
        ...VALID_EXPORT.layout,
        pages: [
          { ...page, widgets: [{ ...page.widgets[0], connectionId: "" }] },
        ],
      },
    });
    expect(result.success).toBe(true);
  });

  // `connections` indexes the file's source keys; a widget naming any other
  // id would be saved with it and never reported as unassigned (#1999).
  describe("widget connection ids (#1999)", () => {
    const withWidgetIds = (...ids: string[]) => ({
      ...VALID_EXPORT,
      layout: {
        ...VALID_EXPORT.layout,
        pages: [
          {
            ...VALID_EXPORT.layout.pages[0],
            widgets: ids.map((connectionId, i) => ({
              id: `w${i}`,
              chartType: "table",
              connectionId,
              query: "q",
            })),
          },
        ],
      },
    });

    it("accepts an empty id and ids that are keys of connections", () => {
      const result = neoboardExportSchema.safeParse(
        withWidgetIds("", "conn_0", "conn_1"),
      );
      expect(result.success).toBe(true);
    });

    it("rejects any other id at that widget's path", () => {
      const result = neoboardExportSchema.safeParse(
        withWidgetIds("conn_0", "conn_9"),
      );
      expect(result.success).toBe(false);
      expect(result.error?.issues).toHaveLength(1);
      expect(result.error?.issues[0].path).toEqual([
        "layout",
        "pages",
        0,
        "widgets",
        1,
        "connectionId",
      ]);
      expect(result.error?.issues[0].message).toContain("conn_9");
    });

    it("does not take an inherited property for a key", () => {
      const result = neoboardExportSchema.safeParse(
        withWidgetIds("constructor"),
      );
      expect(result.success).toBe(false);
    });
  });

  it("rejects missing exportedAt", () => {
    const { exportedAt: _ea, ...noDate } = VALID_EXPORT;
    const result = neoboardExportSchema.safeParse(noDate);
    expect(result.success).toBe(false);
  });
});

describe("applyConnectionMapping", () => {
  const layout: DashboardLayoutV2 = {
    version: 2,
    pages: [
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          { id: "w1", chartType: "bar", connectionId: "conn_0", query: "q1" },
          { id: "w2", chartType: "table", connectionId: "conn_1", query: "q2" },
          {
            id: "w3",
            chartType: "parameter-select",
            connectionId: "",
            query: "",
          },
        ],
        gridLayout: [
          { i: "w1", x: 0, y: 0, w: 6, h: 4 },
          { i: "w2", x: 6, y: 0, w: 6, h: 4 },
        ],
      },
    ],
  };

  const mapping = {
    conn_0: "real-neo4j-id",
    conn_1: "real-pg-id",
  };

  it("replaces conn_N placeholders with real connection IDs", () => {
    const result = applyConnectionMapping(layout, mapping);
    const widgets = result.pages[0].widgets;
    expect(widgets[0].connectionId).toBe("real-neo4j-id");
    expect(widgets[1].connectionId).toBe("real-pg-id");
  });

  it("leaves empty connectionId unchanged", () => {
    const result = applyConnectionMapping(layout, mapping);
    const widgets = result.pages[0].widgets;
    expect(widgets[2].connectionId).toBe("");
  });

  it("does not mutate the original layout", () => {
    const original = JSON.stringify(layout);
    applyConnectionMapping(layout, mapping);
    expect(JSON.stringify(layout)).toBe(original);
  });

  it("leaves unmapped keys unchanged", () => {
    const result = applyConnectionMapping(layout, { conn_0: "real-neo4j-id" });
    const widgets = result.pages[0].widgets;
    // conn_1 not in mapping → stays as conn_1
    expect(widgets[1].connectionId).toBe("conn_1");
  });

  it("applies mapping across multiple pages", () => {
    const multiPage: DashboardLayoutV2 = {
      version: 2,
      pages: [
        {
          id: "p1",
          title: "P1",
          widgets: [
            { id: "w1", chartType: "bar", connectionId: "conn_0", query: "q" },
          ],
          gridLayout: [],
        },
        {
          id: "p2",
          title: "P2",
          widgets: [
            {
              id: "w2",
              chartType: "table",
              connectionId: "conn_0",
              query: "q2",
            },
          ],
          gridLayout: [],
        },
      ],
    };
    const result = applyConnectionMapping(multiPage, { conn_0: "my-real-id" });
    expect(result.pages[0].widgets[0].connectionId).toBe("my-real-id");
    expect(result.pages[1].widgets[0].connectionId).toBe("my-real-id");
  });
});

describe("stylingRuleSchema", () => {
  it("accepts a valid styling rule", () => {
    const result = stylingRuleSchema.safeParse({
      id: "r1",
      operator: ">=",
      value: 10,
      color: "#22c55e",
    });
    expect(result.success).toBe(true);
  });

  it("accepts rule with column and bold", () => {
    const result = stylingRuleSchema.safeParse({
      id: "r1",
      column: "movies",
      operator: ">=",
      value: 5,
      color: "#22c55e",
      target: "backgroundColor",
      bold: true,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.column).toBe("movies");
      expect(result.data.bold).toBe(true);
    }
  });

  it("accepts rule with parameterRef and valueTo (between)", () => {
    const result = stylingRuleSchema.safeParse({
      id: "r1",
      operator: "between",
      value: 0,
      valueTo: 100,
      parameterRef: "threshold",
      color: "#f00",
    });
    expect(result.success).toBe(true);
  });

  it("rejects rule without id", () => {
    const result = stylingRuleSchema.safeParse({
      operator: ">=",
      value: 5,
      color: "#f00",
    });
    expect(result.success).toBe(false);
  });

  it("rejects rule without color", () => {
    const result = stylingRuleSchema.safeParse({
      id: "r1",
      operator: ">=",
      value: 5,
    });
    expect(result.success).toBe(false);
  });

  it("accepts string value", () => {
    const result = stylingRuleSchema.safeParse({
      id: "r1",
      operator: "contains",
      value: "error",
      color: "#f00",
    });
    expect(result.success).toBe(true);
  });
});

describe("stylingConfigSchema", () => {
  it("accepts valid config", () => {
    const result = stylingConfigSchema.safeParse({
      enabled: true,
      rules: [{ id: "r1", operator: ">=", value: 5, color: "#22c55e" }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects missing enabled", () => {
    const result = stylingConfigSchema.safeParse({
      rules: [{ id: "r1", operator: ">=", value: 5, color: "#22c55e" }],
    });
    expect(result.success).toBe(false);
  });

  it("accepts empty rules array", () => {
    const result = stylingConfigSchema.safeParse({ enabled: true, rules: [] });
    expect(result.success).toBe(true);
  });
});

describe("colorScaleSchema", () => {
  it("accepts valid color scale", () => {
    const result = colorScaleSchema.safeParse({
      column: "revenue",
      minColor: "#ef4444",
      maxColor: "#22c55e",
    });
    expect(result.success).toBe(true);
  });

  it("rejects missing column", () => {
    const result = colorScaleSchema.safeParse({
      minColor: "#ef4444",
      maxColor: "#22c55e",
    });
    expect(result.success).toBe(false);
  });
});

describe("conditionalFormattingSchema", () => {
  it("accepts valid config with color scales", () => {
    const result = conditionalFormattingSchema.safeParse({
      colorScales: [{ column: "score", minColor: "#f00", maxColor: "#0f0" }],
    });
    expect(result.success).toBe(true);
  });

  it("accepts empty config", () => {
    const result = conditionalFormattingSchema.safeParse({});
    expect(result.success).toBe(true);
  });
});

describe("widget settings validation — misplaced chartOptions", () => {
  it("rejects colorPalette at settings root", () => {
    const layout = {
      version: 2,
      pages: [
        {
          id: "p1",
          title: "P1",
          widgets: [
            {
              id: "w1",
              chartType: "pie",
              connectionId: "c1",
              query: "q",
              settings: { title: "Bad", colorPalette: "tableau" },
            },
          ],
          gridLayout: [{ i: "w1", x: 0, y: 0, w: 6, h: 4 }],
        },
      ],
    };
    const result = dashboardLayoutSchema.safeParse(layout);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some((i) => i.message.includes("colorPalette")),
      ).toBe(true);
    }
  });

  it("rejects colorblindMode at settings root", () => {
    const layout = {
      version: 2,
      pages: [
        {
          id: "p1",
          title: "P1",
          widgets: [
            {
              id: "w1",
              chartType: "bar",
              connectionId: "c1",
              query: "q",
              settings: { title: "Bad", colorblindMode: true },
            },
          ],
          gridLayout: [{ i: "w1", x: 0, y: 0, w: 6, h: 4 }],
        },
      ],
    };
    const result = dashboardLayoutSchema.safeParse(layout);
    expect(result.success).toBe(false);
  });

  it("accepts colorPalette inside chartOptions", () => {
    const layout = {
      version: 2,
      pages: [
        {
          id: "p1",
          title: "P1",
          widgets: [
            {
              id: "w1",
              chartType: "pie",
              connectionId: "c1",
              query: "q",
              settings: {
                title: "Good",
                chartOptions: { colorPalette: "tableau" },
              },
            },
          ],
          gridLayout: [{ i: "w1", x: 0, y: 0, w: 6, h: 4 }],
        },
      ],
    };
    const result = dashboardLayoutSchema.safeParse(layout);
    expect(result.success).toBe(true);
  });

  it("rejects enableGrouping at settings root", () => {
    const layout = {
      version: 2,
      pages: [
        {
          id: "p1",
          title: "P1",
          widgets: [
            {
              id: "w1",
              chartType: "table",
              connectionId: "c1",
              query: "q",
              settings: { enableGrouping: true },
            },
          ],
          gridLayout: [{ i: "w1", x: 0, y: 0, w: 6, h: 4 }],
        },
      ],
    };
    const result = dashboardLayoutSchema.safeParse(layout);
    expect(result.success).toBe(false);
  });
});

describe("validateDashboardLayout", () => {
  it("returns validated layout for valid input", () => {
    const layout = {
      version: 2,
      pages: [
        {
          id: "p1",
          title: "P1",
          widgets: [
            { id: "w1", chartType: "bar", connectionId: "c", query: "q" },
          ],
          gridLayout: [{ i: "w1", x: 0, y: 0, w: 6, h: 4 }],
        },
      ],
    };
    const result = validateDashboardLayout(layout);
    expect(result.version).toBe(2);
    expect(result.pages).toHaveLength(1);
  });

  it("throws for invalid layout", () => {
    expect(() => validateDashboardLayout({ pages: [] })).toThrow();
  });

  const tableLayout = (settings: Record<string, unknown>) => ({
    version: 2,
    pages: [
      {
        id: "p1",
        title: "P1",
        widgets: [
          {
            id: "w1",
            chartType: "table",
            connectionId: "c",
            query: "q",
            settings,
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 6, h: 4 }],
      },
    ],
  });

  it("keeps a rule's valueColumn and the table's hiddenColumns (#2624)", () => {
    const rule = {
      id: "r1",
      triggerColumn: "name",
      valueColumn: "id",
      type: "set-parameter",
      parameterMapping: { parameterName: "p", sourceField: "name" },
    };
    const out = validateDashboardLayout(
      tableLayout({
        clickAction: { type: "set-parameter", rules: [rule] },
        chartOptions: { hiddenColumns: ["id"] },
      }),
    );
    expect(out.pages[0].widgets[0].settings).toEqual({
      clickAction: { type: "set-parameter", rules: [rule] },
      chartOptions: { hiddenColumns: ["id"] },
    });
  });

  it("rejects hiddenColumns at the settings root, like every table option (#2624)", () => {
    expect(() =>
      validateDashboardLayout(tableLayout({ hiddenColumns: ["id"] })),
    ).toThrow();
  });

  // Objects, not bare values: it.each spreads an array row into arguments.
  it.each([{ emptyValue: "" }, { emptyValue: [] }])(
    "accepts a selector's $emptyValue as its empty value (#2683)",
    (chartOptions) => {
      const out = validateDashboardLayout(tableLayout({ chartOptions }));
      expect(out.pages[0].widgets[0].settings).toEqual({ chartOptions });
    },
  );

  it.each([
    { emptyValue: "x" },
    { emptyValue: null },
    { emptyValue: [1] },
    { emptyValue: { a: 1 } },
    { emptyValue: 0 },
  ])(
    "rejects $emptyValue as a selector's empty value (#2683)",
    (chartOptions) => {
      expect(() =>
        validateDashboardLayout(tableLayout({ chartOptions })),
      ).toThrow();
    },
  );
});
