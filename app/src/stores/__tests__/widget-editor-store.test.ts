import { emptyState } from "@/lib/query-builder/build-state";
import { describe, it, expect, beforeEach } from "vitest";
import { useWidgetEditorStore, editorSnapshot } from "../widget-editor-store";

function getState() {
  return useWidgetEditorStore.getState();
}

describe("widget-editor-store", () => {
  beforeEach(() => {
    getState().resetForAdd();
  });

  describe("initial state", () => {
    it("defaults to table chart with empty connection", () => {
      expect(getState().chartType).toBe("table");
      expect(getState().connectionId).toBe("");
      expect(getState().query).toBe("");
      expect(getState().title).toBe("");
    });

    it("defaults to styling and click action disabled", () => {
      expect(getState().stylingEnabled).toBe(false);
      expect(getState().clickActionEnabled).toBe(false);
    });

    it("defaults to dialog step 'main'", () => {
      expect(getState().dialogStep).toBe("main");
    });
  });

  describe("setChartType", () => {
    it("updates chart type and resets chart options", () => {
      getState().setChartType("pie");
      expect(getState().chartType).toBe("pie");
      // Chart options should be reset to defaults for new type
      expect(getState().chartOptions).toBeDefined();
    });

    it("disables click action for unsupported types", () => {
      getState().setClickActionEnabled(true);
      getState().setChartType("single-value"); // doesn't support click action
      expect(getState().clickActionEnabled).toBe(false);
    });

    it("disables styling for unsupported types", () => {
      getState().setStylingEnabled(true);
      getState().setChartType("json"); // doesn't support styling
      expect(getState().stylingEnabled).toBe(false);
    });

    // #1824: the selector then lists options from that database, so the
    // editor shows it (widget-editor-modal) and tests the seed on it.
    it("keeps the database of a table that becomes a parameter selector", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "table",
        connectionId: "c1",
        database: "sales",
        query: "SELECT 1",
        settings: {},
      });
      getState().setChartType("parameter-select");
      expect(getState().database).toBe("sales");
    });
  });

  describe("setChartOptions", () => {
    it("accepts a direct object", () => {
      getState().setChartOptions({ colorPalette: "tableau" });
      expect(getState().chartOptions).toEqual({ colorPalette: "tableau" });
    });

    it("accepts an updater function", () => {
      getState().setChartOptions({ existing: true });
      getState().setChartOptions((prev) => ({ ...prev, added: "new" }));
      expect(getState().chartOptions).toEqual({ existing: true, added: "new" });
    });
  });

  describe("resetForAdd", () => {
    it("resets all state to initial values", () => {
      getState().setChartType("pie");
      getState().setConnectionId("conn-1");
      getState().setQuery("MATCH (n) RETURN n");
      getState().setTitle("Test");
      getState().setStylingEnabled(true);
      getState().setClickActionEnabled(true);

      getState().resetForAdd();

      expect(getState().chartType).toBe("table");
      expect(getState().connectionId).toBe("");
      expect(getState().query).toBe("");
      expect(getState().title).toBe("");
      expect(getState().stylingEnabled).toBe(false);
      expect(getState().clickActionEnabled).toBe(false);
    });
  });

  // #1684 — the palette alias layer (#1520) is gone: there is no deployed
  // dashboard to migrate, so chart options enter the editor exactly as stored.
  describe("loadFromWidget — chart options are taken as stored", () => {
    it("does not special-case a pre-#821 palette id", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: { chartOptions: { colorPalette: "deep-ocean" } },
      });
      expect(getState().chartOptions.colorPalette).toBe("deep-ocean");
    });

    it("keeps a canonical id", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: { chartOptions: { colorPalette: "tableau" } },
      });
      expect(getState().chartOptions.colorPalette).toBe("tableau");
    });

    it("preserves the widget's other options", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: {
          chartOptions: {
            colorPalette: "citrine",
            showValues: true,
            orientation: "horizontal",
          },
        },
      });
      expect(getState().chartOptions).toEqual({
        colorPalette: "citrine",
        showValues: true,
        orientation: "horizontal",
      });
    });

    it("tolerates a widget with no colorPalette at all", () => {
      expect(() =>
        getState().loadFromWidget({
          id: "w1",
          chartType: "bar",
          connectionId: "c1",
          query: "q",
          settings: { chartOptions: { showValues: true } },
        }),
      ).not.toThrow();
      expect(getState().chartOptions.showValues).toBe(true);
    });
  });

  describe("loadFromWidget", () => {
    it("loads basic widget properties", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "table",
        connectionId: "conn-neo4j",
        query: "MATCH (n) RETURN n",
        settings: { title: "My Table" },
      });

      expect(getState().chartType).toBe("table");
      expect(getState().connectionId).toBe("conn-neo4j");
      expect(getState().query).toBe("MATCH (n) RETURN n");
      expect(getState().title).toBe("My Table");
    });

    it("loads styling rules", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: {
          stylingConfig: {
            enabled: true,
            rules: [{ id: "r1", operator: ">=", value: 5, color: "#f00" }],
          },
        },
      });

      expect(getState().stylingEnabled).toBe(true);
      expect(getState().stylingRules).toHaveLength(1);
      expect(getState().stylingRules[0].color).toBe("#f00");
    });

    it("loads click action with parameter mapping", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: {
          clickAction: {
            type: "set-parameter",
            parameterMapping: {
              parameterName: "year",
              sourceField: "released",
            },
          },
        },
      });

      expect(getState().clickActionEnabled).toBe(true);
      expect(getState().parameterName).toBe("year");
      expect(getState().sourceField).toBe("released");
    });

    it("loads color scales", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "table",
        connectionId: "c1",
        query: "q",
        settings: {
          conditionalFormatting: {
            colorScales: [
              { column: "score", minColor: "#f00", maxColor: "#0f0" },
            ],
          },
        },
      });

      expect(getState().colorScales).toHaveLength(1);
      expect(getState().colorScales[0].column).toBe("score");
    });

    it("migrates legacy colorThresholds to styling rules", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: {
          chartOptions: {
            colorThresholds:
              '[{"value":50,"color":"#aaa"},{"value":100,"color":"#bbb"}]',
          },
        },
      });

      expect(getState().stylingEnabled).toBe(true);
      expect(getState().stylingRules).toHaveLength(2);
    });

    it("hydrates database and allowWrites from widget", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "table",
        connectionId: "c1",
        query: "SELECT 1",
        database: "analytics",
        allowWrites: true,
        settings: {},
      });

      expect(getState().database).toBe("analytics");
      expect(getState().allowWrites).toBe(true);
    });

    it("defaults database and allowWrites for legacy widgets", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "table",
        connectionId: "c1",
        query: "SELECT 1",
        // database and allowWrites intentionally omitted (legacy widget)
        settings: {},
      });

      expect(getState().database).toBe("");
      expect(getState().allowWrites).toBe(false);
    });
  });

  describe("buildStylingConfig", () => {
    it("returns undefined when styling disabled", () => {
      expect(getState().buildStylingConfig()).toBeUndefined();
    });

    it("returns config when styling enabled", () => {
      getState().setStylingEnabled(true);
      getState().setStylingRules([
        { id: "r1", operator: ">=", value: 5, color: "#f00" },
      ]);
      const config = getState().buildStylingConfig();
      expect(config?.enabled).toBe(true);
      expect(config?.rules).toHaveLength(1);
    });

    it("returns undefined for unsupported chart types", () => {
      getState().setChartType("json");
      getState().setStylingEnabled(true);
      expect(getState().buildStylingConfig()).toBeUndefined();
    });
  });

  describe("buildClickAction", () => {
    it("returns undefined when click action disabled", () => {
      expect(getState().buildClickAction()).toBeUndefined();
    });

    it("builds set-parameter action", () => {
      getState().setClickActionEnabled(true);
      getState().setClickActionType("set-parameter");
      getState().setParameterName("year");
      getState().setSourceField("released");
      const action = getState().buildClickAction();
      expect(action?.type).toBe("set-parameter");
      expect(action?.parameterMapping?.parameterName).toBe("year");
    });

    it("returns undefined for empty parameter name", () => {
      getState().setClickActionEnabled(true);
      getState().setClickActionType("set-parameter");
      getState().setParameterName("");
      expect(getState().buildClickAction()).toBeUndefined();
    });

    it("uses action rules when present", () => {
      getState().setClickActionEnabled(true);
      getState().setActionRules([
        {
          id: "ar1",
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "y" },
        },
      ]);
      const action = getState().buildClickAction();
      expect(action?.rules).toHaveLength(1);
    });
  });

  describe("clearQueryState", () => {
    it("clears query and availableFields", () => {
      getState().setQuery("MATCH (n) RETURN n");
      getState().setAvailableFields(["name", "age"]);

      getState().clearQueryState();

      expect(getState().query).toBe("");
      expect(getState().availableFields).toEqual([]);
    });

    it("does not reset connectionId or chartType", () => {
      getState().setConnectionId("conn-1");
      getState().setChartType("pie");
      getState().setQuery("SELECT * FROM users");

      getState().clearQueryState();

      expect(getState().connectionId).toBe("conn-1");
      expect(getState().chartType).toBe("pie");
    });

    it("preserves title and other UI state", () => {
      getState().setTitle("My Widget");
      getState().setEnableCache(false);
      getState().setQuery("MATCH (n) RETURN n");

      getState().clearQueryState();

      expect(getState().title).toBe("My Widget");
      expect(getState().enableCache).toBe(false);
    });
  });

  describe("setConnectorChanged", () => {
    it("defaults to false", () => {
      expect(getState().connectorChanged).toBe(false);
    });

    it("sets connectorChanged flag to true", () => {
      getState().setConnectorChanged(true);
      expect(getState().connectorChanged).toBe(true);
    });

    it("resets connectorChanged back to false", () => {
      getState().setConnectorChanged(true);
      getState().setConnectorChanged(false);
      expect(getState().connectorChanged).toBe(false);
    });

    it("is reset by resetForAdd", () => {
      getState().setConnectorChanged(true);
      getState().resetForAdd();
      expect(getState().connectorChanged).toBe(false);
    });
  });

  describe("loadFromWidget — parameter-select widget", () => {
    it("loads parameter-select with date-range type", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "MATCH (n) RETURN n.year",
        settings: {
          chartOptions: {
            parameterType: "date-range",
            parameterName: "dateFilter",
          },
        },
      });

      expect(getState().paramUIType).toBe("date");
      expect(getState().dateSub).toBe("range");
      expect(getState().paramWidgetName).toBe("dateFilter");
    });

    it("loads parameter-select with multi-select type", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "q",
        settings: {
          chartOptions: {
            parameterType: "multi-select",
            parameterName: "tags",
          },
        },
      });

      expect(getState().paramUIType).toBe("select");
      expect(getState().multiSelect).toBe(true);
      expect(getState().paramWidgetName).toBe("tags");
    });

    it("loads parameter-select with text type", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "q",
        settings: {
          chartOptions: {
            parameterType: "text",
            parameterName: "search",
          },
        },
      });

      expect(getState().paramUIType).toBe("freetext");
      expect(getState().paramWidgetName).toBe("search");
    });

    it("loads parameter-select with date-relative type", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "q",
        settings: {
          chartOptions: {
            parameterType: "date-relative",
            parameterName: "period",
          },
        },
      });

      expect(getState().paramUIType).toBe("date");
      expect(getState().dateSub).toBe("relative");
    });

    it("loads parameter-select with number-range type", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "q",
        settings: {
          chartOptions: {
            parameterType: "number-range",
            parameterName: "price",
          },
        },
      });

      expect(getState().paramUIType).toBe("number-range");
      expect(getState().multiSelect).toBe(false);
      expect(getState().paramWidgetName).toBe("price");
    });

    // #1360: `cascading-select` was retired. A stored widget still carrying
    // it must reopen as the select it always was, with its parent intact so
    // re-saving migrates it rather than silently dropping the cascade.
    it("reopens a stored cascading-select as a select, keeping the parent", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "q",
        settings: {
          chartOptions: {
            parameterType: "cascading-select",
            parameterName: "city",
            parentParameterName: "country",
          },
        },
      });

      expect(getState().paramUIType).toBe("select");
      expect(getState().multiSelect).toBe(false);
      expect(getState().paramWidgetName).toBe("city");
      expect(getState().chartOptions.parentParameterName).toBe("country");
    });
  });

  describe("loadFromWidget — form widget fields", () => {
    it("loads form fields and refresh widget ids", () => {
      const fields = [
        { name: "name", type: "text", label: "Name", required: true },
      ];
      getState().loadFromWidget({
        id: "w1",
        chartType: "form",
        connectionId: "c1",
        query: "CREATE (n:Person {name: $param_name})",
        settings: {
          formFields: fields,
          chartOptions: { refreshWidgetIds: ["w2", "w3"] },
        },
      });

      expect(getState().formFields).toEqual(fields);
      expect(getState().refreshWidgetIds).toEqual(["w2", "w3"]);
    });
  });

  describe("loadFromWidget — cache settings", () => {
    it("defaults enableCache to true when not specified", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: {},
      });

      expect(getState().enableCache).toBe(true);
      expect(getState().cacheTtlMinutes).toBe(5);
    });

    it("loads explicit cache settings", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: { enableCache: false, cacheTtlMinutes: 10 },
      });

      expect(getState().enableCache).toBe(false);
      expect(getState().cacheTtlMinutes).toBe(10);
    });
  });

  describe("loadFromWidget — navigate click action", () => {
    it("loads navigate-to-page click action", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "q",
        settings: {
          clickAction: {
            type: "navigate-to-page",
            targetPageId: "page-2",
            clickableColumns: ["name"],
          },
        },
      });

      expect(getState().clickActionEnabled).toBe(true);
      expect(getState().clickActionType).toBe("navigate-to-page");
      expect(getState().targetPageId).toBe("page-2");
      expect(getState().clickableColumns).toEqual(["name"]);
    });
  });

  describe("buildClickAction — navigate-to-page", () => {
    it("builds navigate-to-page action with valid page id", () => {
      getState().setClickActionEnabled(true);
      getState().setClickActionType("navigate-to-page");
      getState().setTargetPageId("page-1");
      const layout = { pages: [{ id: "page-1", widgets: [] }] };
      const action = getState().buildClickAction(
        layout as unknown as import("@/lib/db/schema").DashboardLayoutV2,
      );
      expect(action?.type).toBe("navigate-to-page");
      expect(action?.targetPageId).toBe("page-1");
    });

    it("returns undefined for navigate-to-page with invalid page id", () => {
      getState().setClickActionEnabled(true);
      getState().setClickActionType("navigate-to-page");
      getState().setTargetPageId("nonexistent");
      const layout = { pages: [{ id: "page-1", widgets: [] }] };
      const action = getState().buildClickAction(
        layout as unknown as import("@/lib/db/schema").DashboardLayoutV2,
      );
      expect(action).toBeUndefined();
    });

    // #2076: the Widget Library edits a template with no dashboard to check
    // its pages against, and must not drop the page it navigates to.
    it("keeps the target page when there is no layout to check it against", () => {
      getState().setClickActionEnabled(true);
      getState().setClickActionType("navigate-to-page");
      getState().setTargetPageId("page-2");
      expect(getState().buildClickAction()).toMatchObject({
        type: "navigate-to-page",
        targetPageId: "page-2",
      });
    });

    it("still needs a target page when there is no layout", () => {
      getState().setClickActionEnabled(true);
      getState().setClickActionType("navigate-to-page");
      expect(getState().buildClickAction()).toBeUndefined();
    });
  });

  describe("buildClickAction — with clickableColumns", () => {
    it("includes clickableColumns in action", () => {
      getState().setClickActionEnabled(true);
      getState().setClickActionType("set-parameter");
      getState().setParameterName("year");
      getState().setClickableColumns(["name", "year"]);
      const action = getState().buildClickAction();
      expect(action?.clickableColumns).toEqual(["name", "year"]);
    });
  });

  // ── Query History ────────────────────────────────────────────────
  describe("query history", () => {
    it("starts with empty history", () => {
      expect(getState().queryHistory).toEqual([]);
    });

    it("adds a query to history", () => {
      getState().addToQueryHistory("MATCH (m:Movie) RETURN m");
      expect(getState().queryHistory).toHaveLength(1);
      expect(getState().queryHistory[0].query).toBe("MATCH (m:Movie) RETURN m");
      expect(getState().queryHistory[0].savedAt).toBeTruthy();
    });

    it("deduplicates consecutive identical queries", () => {
      getState().addToQueryHistory("RETURN 1");
      getState().addToQueryHistory("RETURN 1");
      expect(getState().queryHistory).toHaveLength(1);
    });

    it("allows the same query again after a different one", () => {
      getState().addToQueryHistory("RETURN 1");
      getState().addToQueryHistory("RETURN 2");
      getState().addToQueryHistory("RETURN 1");
      expect(getState().queryHistory).toHaveLength(3);
    });

    it("skips empty queries", () => {
      getState().addToQueryHistory("");
      getState().addToQueryHistory("   ");
      expect(getState().queryHistory).toEqual([]);
    });

    it("caps history at 10 entries (drops oldest)", () => {
      for (let i = 0; i < 15; i++) {
        getState().addToQueryHistory("RETURN " + i);
      }
      expect(getState().queryHistory).toHaveLength(10);
      // Most recent is first
      expect(getState().queryHistory[0].query).toBe("RETURN 14");
      // Oldest kept is RETURN 5 (0-4 dropped)
      expect(getState().queryHistory[9].query).toBe("RETURN 5");
    });

    it("loadFromWidget restores queryHistory from settings", () => {
      const history = [{ query: "RETURN 1", savedAt: "2026-04-25T00:00:00Z" }];
      getState().loadFromWidget({
        id: "w1",
        chartType: "table",
        connectionId: "c1",
        query: "RETURN 1",
        settings: { queryHistory: history },
      });
      expect(getState().queryHistory).toEqual(history);
    });

    it("loadFromWidget defaults to empty history when not present", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "table",
        connectionId: "c1",
        query: "RETURN 1",
        settings: {},
      });
      expect(getState().queryHistory).toEqual([]);
    });

    it("resetForAdd clears history", () => {
      getState().addToQueryHistory("RETURN 1");
      getState().resetForAdd();
      expect(getState().queryHistory).toEqual([]);
    });
  });

  // ── Per-card database + write mode ─────────────────────────────
  describe("database and allowWrites", () => {
    it("defaults database to empty string", () => {
      expect(getState().database).toBe("");
    });

    it("defaults allowWrites to false", () => {
      expect(getState().allowWrites).toBe(false);
    });

    it("setDatabase updates database", () => {
      getState().setDatabase("analytics");
      expect(getState().database).toBe("analytics");
    });

    it("setAllowWrites updates allowWrites", () => {
      getState().setAllowWrites(true);
      expect(getState().allowWrites).toBe(true);
    });

    it("setConnectionId clears database override", () => {
      getState().setDatabase("analytics");
      expect(getState().database).toBe("analytics");
      getState().setConnectionId("new-conn");
      expect(getState().connectionId).toBe("new-conn");
      expect(getState().database).toBeUndefined();
    });

    it("resetForAdd clears database and allowWrites", () => {
      getState().setDatabase("analytics");
      getState().setAllowWrites(true);
      getState().resetForAdd();
      expect(getState().database).toBe("");
      expect(getState().allowWrites).toBe(false);
    });
  });
});

// #2054: the editor asks before a close drops what was typed. It compares what
// it holds against what it opened with, so the snapshot must move with every
// edit and with nothing else.
describe("editorSnapshot (#2054)", () => {
  beforeEach(() => {
    getState().resetForAdd();
  });

  it("is the same for the same edits, whatever order the options were built in", () => {
    getState().setChartOptions({ a: 1, nested: { x: 1, y: [1, null] } });
    const before = editorSnapshot(getState());
    getState().setChartOptions({ nested: { y: [1, null], x: 1 }, a: 1 });
    expect(editorSnapshot(getState())).toBe(before);
  });

  it.each([
    ["the query", () => getState().setQuery("MATCH (n) RETURN n")],
    ["the title", () => getState().setTitle("Top movies")],
    ["the chart options", () => getState().setChartOptions({ stacked: true })],
    [
      "a rule in the rules step",
      () => getState().setActionRules([{ id: "r1", type: "set-parameter" }]),
    ],
    ["a template's name", () => getState().setLabName("Revenue")],
  ])("changes when %s changes", (_what, edit) => {
    const before = editorSnapshot(getState());
    edit();
    expect(editorSnapshot(getState())).not.toBe(before);
  });

  it("ignores what the editor derives or shows, which is not an edit", () => {
    const before = editorSnapshot(getState());
    useWidgetEditorStore.setState({
      availableFields: ["title"],
      parameterSuggestions: ["movie"],
      dialogStep: "styling-rules",
      connectorChanged: true,
      queryHistory: [{ query: "RETURN 1", savedAt: "2026-09-27" }],
    });
    expect(editorSnapshot(getState())).toBe(before);
  });
});

describe("card options (#2394)", () => {
  beforeEach(() => {
    getState().resetForAdd();
  });
  const load = (settings: Record<string, unknown>) =>
    getState().loadFromWidget({
      id: "w1",
      chartType: "table",
      connectionId: "c",
      query: "q",
      settings,
    });

  it("starts as a default card with no description", () => {
    expect(getState().cardBackground).toBe("default");
    expect(getState().description).toBe("");
  });

  it("loads both keys from the widget's settings, beside the title", () => {
    load({ title: "T", cardBackground: "rose", description: "About it" });
    expect(getState().cardBackground).toBe("rose");
    expect(getState().description).toBe("About it");
  });

  it.each([["hotpink"], [42], [null], [undefined]])(
    "an unknown background (%s) reads as Default",
    (bad) => {
      load({ cardBackground: bad });
      expect(getState().cardBackground).toBe("default");
    },
  );

  it("a description that is not text reads as empty", () => {
    load({ description: { a: 1 } });
    expect(getState().description).toBe("");
  });

  it("a chart type change keeps both", () => {
    load({ cardBackground: "azure", description: "About it" });
    getState().setChartType("bar");
    expect(getState().cardBackground).toBe("azure");
    expect(getState().description).toBe("About it");
  });

  it("counts as an edit, so closing asks first", () => {
    const before = editorSnapshot(getState());
    getState().setCardBackground("sage");
    expect(editorSnapshot(getState())).not.toBe(before);
    const mid = editorSnapshot(getState());
    getState().setDescription("x");
    expect(editorSnapshot(getState())).not.toBe(mid);
  });

  describe("Describe (#2418)", () => {
    const terms = [{ kind: "entity", key: "Movie" }];

    it("keeps the text in the editor when the answer lands, not the text at Write", () => {
      getState().setQuery("first");
      // The user types while the model works; the answer then lands.
      getState().setQuery("typed meanwhile");
      getState().writeDescribed("MATCH (m:Movie) RETURN m", terms);
      expect(getState().query).toBe("MATCH (m:Movie) RETURN m");
      expect(getState().describeNote).toEqual({
        terms,
        previous: "typed meanwhile",
        previousUnrun: false,
      });
      expect(getState().describeUnrun).toBe("MATCH (m:Movie) RETURN m");
    });

    it("has no previous query over an empty editor", () => {
      getState().writeDescribed("q", terms);
      expect(getState().describeNote?.previous).toBeNull();
    });

    it("a run clears only the unrun flag; the note stays", () => {
      getState().writeDescribed("q", terms);
      getState().markDescribeRun();
      expect(getState().describeUnrun).toBeNull();
      expect(getState().describeNote).not.toBeNull();
    });

    it.each(["resetForAdd", "loadFromWidget"])(
      "%s drops the last editor's note",
      (action) => {
        getState().writeDescribed("q", terms);
        if (action === "resetForAdd") getState().resetForAdd();
        else
          getState().loadFromWidget({
            id: "w1",
            chartType: "table",
            connectionId: "c",
            query: "q",
            settings: {},
          });
        expect(getState().describeNote).toBeNull();
        expect(getState().describeUnrun).toBeNull();
      },
    );

    it("restoring puts the previous text back, one step, and the note goes", () => {
      getState().setQuery("mine");
      getState().writeDescribed("first answer", terms);
      getState().restoreDescribed();
      expect(getState().query).toBe("mine");
      expect(getState().describeNote).toBeNull();
      expect(getState().describeUnrun).toBeNull();
    });

    it("restoring an earlier Describe answer that never ran keeps it unrun", () => {
      getState().writeDescribed("first answer", terms);
      getState().writeDescribed("second answer", terms);
      getState().restoreDescribed();
      expect(getState().query).toBe("first answer");
      expect(getState().describeUnrun).toBe("first answer");
    });

    it("is not an edit: the close-without-saving check ignores it", () => {
      const before = editorSnapshot(getState());
      getState().writeDescribed("", terms);
      expect(editorSnapshot(getState())).toBe(before);
    });
  });
  describe("Build (#2664)", () => {
    const picks = { ...emptyState(), path: { start: "Movie", steps: [] } };

    it("writes the query, keeps the typed one to restore, and saves the picks with it", () => {
      getState().setQuery("mine");
      getState().writeBuilt("MATCH (a) RETURN a", picks);
      expect(getState().query).toBe("MATCH (a) RETURN a");
      expect(getState().builder).toEqual({
        state: picks,
        query: "MATCH (a) RETURN a",
      });
      expect(getState().describeNote).toMatchObject({
        previous: "mine",
        built: true,
      });
      // A built query is the connector's text, not a model's: it may run.
      expect(getState().describeUnrun).toBeNull();
    });

    it("restores the query from before with the same Restore as Describe", () => {
      getState().setQuery("mine");
      getState().writeBuilt("built", picks);
      getState().restoreDescribed();
      expect(getState().query).toBe("mine");
    });

    it("reopens with the picks the widget was saved with", () => {
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c",
        query: "built",
        settings: { queryBuilder: { state: picks, query: "built" } },
      });
      expect(getState().builder).toEqual({ state: picks, query: "built" });
    });

    const load = (queryBuilder: unknown) =>
      getState().loadFromWidget({
        id: "w1",
        chartType: "bar",
        connectionId: "c",
        query: "built",
        settings: { queryBuilder },
      });

    it.each([
      ["a path with no steps", { ...picks, path: { start: "A" } }],
      [
        "a start that is not a name",
        { ...picks, path: { start: 4, steps: [] } },
      ],
      ["filters that are not a list", { ...picks, filters: "x" }],
      ["a null filter", { ...picks, filters: [null] }],
      ["a null step", { ...picks, path: { start: "A", steps: [null] } }],
      ["a null field", { ...picks, fields: [null] }],
    ])(
      "drops an imported save with %s instead of crashing the window",
      (_n, state) => {
        load({ state, query: "built" });
        expect(getState().builder).toBeNull();
      },
    );

    // F7: the window calls `value.trim()` on it.
    it("drops a stored filter value or selector name that is not text", () => {
      const f = { step: 0, field: "released", op: "<" };
      load({
        state: { ...picks, filters: [{ ...f, value: 1990, parameter: 7 }] },
        query: "built",
      });
      expect(getState().builder?.state.filters).toEqual([
        { ...f, parameter: "" },
      ]);
    });

    it("fills a save made before a field existed from the empty state", () => {
      const { sort: _sort, ...old } = picks;
      load({ state: old, query: "built" });
      expect(getState().builder?.state.sort).toBe(emptyState().sort);
    });

    it.each(["resetForAdd", "setConnectionId"])(
      "%s drops picks that belong to another connection",
      (action) => {
        getState().writeBuilt("built", picks);
        if (action === "resetForAdd") getState().resetForAdd();
        else getState().setConnectionId("other");
        expect(getState().builder).toBeNull();
      },
    );
  });
});

describe("a new widget's chart type follows the result (#2847)", () => {
  const getState = () => useWidgetEditorStore.getState();
  beforeEach(() => getState().resetForAdd());

  it("is not picked yet on a new widget", () => {
    expect(getState().typeNotPicked).toBe(true);
    expect(getState().typeFitted).toBe(false);
  });

  it("is picked once the person picks", () => {
    getState().markTypePicked();
    expect(getState().typeNotPicked).toBe(false);
  });

  it("is picked on a loaded widget, and a new widget opens unpicked again", () => {
    useWidgetEditorStore.setState({ typeFitted: true });
    getState().loadFromWidget({
      id: "w",
      chartType: "bar",
      connectionId: "c",
      query: "q",
    });
    expect(getState().typeNotPicked).toBe(false);
    getState().resetForAdd();
    expect(getState().typeNotPicked).toBe(true);
    expect(getState().typeFitted).toBe(false);
  });

  it("does not count as an unsaved edit", () => {
    const before = editorSnapshot(getState());
    getState().markTypePicked();
    useWidgetEditorStore.setState({ typeFitted: true });
    expect(editorSnapshot(getState())).toBe(before);
  });
});

describe("the editor chat (#2845)", () => {
  const getState = () => useWidgetEditorStore.getState();
  const feedable = ["bar", "line", "pie", "table"] as const;
  const PER_YEAR = [
    { year: 1999, count: 3 },
    { year: 2003, count: 1 },
  ];
  const answer = { query: "RETURN 1", chart: "line" as const };
  beforeEach(() => getState().resetForAdd("bar"));

  it("sets the query and the AI's type, and keeps that type while the query stands", () => {
    getState().applyChatAnswer(answer, {
      rows: PER_YEAR,
      followUp: false,
      feedable,
      id: 0,
    });
    expect(getState()).toMatchObject({
      query: "RETURN 1",
      aiQuery: "RETURN 1",
      chartType: "line",
      typeFitted: true,
      typeNotPicked: true,
    });
  });

  it.each([
    ["keeps a picked type the rows still feed", PER_YEAR, "bar"],
    ["drops it when the rows stop fitting it", [{ a: "x", b: "y" }], "table"],
  ])("%s, whatever the AI names", (_name, rows, type) => {
    getState().markTypePicked();
    getState().applyChatAnswer(answer, {
      rows,
      followUp: false,
      feedable,
      id: 0,
    });
    expect(getState().chartType).toBe(type);
  });

  it("starts a new conversation on another connection", () => {
    getState().addChatTurn({ id: 1, words: "hi", reply: { kind: "asking" } });
    getState().setConnectionId("c2");
    expect(getState().chat).toEqual([]);
    expect(getState().aiQuery).toBeNull();
  });

  it("opens on Ask AI with no conversation, and none of it is an edit", () => {
    getState().setAskView("write");
    getState().loadFromWidget({
      id: "w",
      chartType: "bar",
      connectionId: "c",
      query: "q",
    });
    expect(getState().askView).toBe("ask");
    const before = editorSnapshot(getState());
    getState().addChatTurn({ id: 1, words: "hi", reply: { kind: "asking" } });
    getState().setAskView("write");
    expect(editorSnapshot(getState())).toBe(before);
  });

  it("marks a question still waiting as stopped, and leaves answered ones", () => {
    getState().addChatTurn({
      id: 1,
      words: "a",
      reply: { kind: "cannot", why: "no" },
    });
    getState().addChatTurn({ id: 2, words: "b", reply: { kind: "asking" } });
    getState().stopChatTurns();
    expect(getState().chat.map((t) => t.reply.kind)).toEqual([
      "cannot",
      "failed",
    ]);
  });
});

// #2845 review F3 and F13: the way back from an answer.
describe("the chat's query and the way back (#2845)", () => {
  const getState = () => useWidgetEditorStore.getState();
  const feedable = ["bar", "line", "table"] as const;
  const rows = [
    { year: 1999, count: 3 },
    { year: 2003, count: 1 },
  ];
  const turn = { id: 1, words: "w", reply: { kind: "asking" } } as const;
  beforeEach(() => {
    getState().resetForAdd("bar");
    getState().setQuery("MINE");
    getState().setChartOptions({ kept: true });
    useWidgetEditorStore.setState({ stylingEnabled: true });
    getState().addChatTurn(turn);
  });

  it("restores the query and the chart an answer replaced", () => {
    getState().applyChatAnswer(
      { query: "AI", chart: "line" },
      { rows, followUp: true, feedable, id: 1 },
    );
    expect(getState().chartType).toBe("line");
    getState().restoreChatQuery(1);
    expect(getState()).toMatchObject({
      query: "MINE",
      chartType: "bar",
      chartOptions: { kept: true },
      stylingEnabled: true,
      aiQuery: null,
    });
    expect(getState().chat[0].undo).toBeUndefined();
  });

  it("takes a reply's query once, so later hand edits stay", () => {
    getState().editChatQuery(1, "AI");
    expect(getState().query).toBe("AI");
    getState().setQuery("AI -- by hand");
    getState().editChatQuery(1, "AI");
    expect(getState().query).toBe("AI -- by hand");
    getState().restoreChatQuery(1);
    expect(getState().query).toBe("MINE");
  });

  it("records nothing when the editor already holds the reply's query", () => {
    getState().editChatQuery(1, "MINE");
    expect(getState().chat[0].undo).toBeUndefined();
  });
});
