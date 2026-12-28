import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useBuildWidgetForSave } from "../use-widget-save";
import type { DashboardWidget } from "@/lib/db/schema";

// ── Mock store ─────────────────────────────────────────────────────────────

let mockStoreState: Record<string, unknown> = {};

vi.mock("@/stores/widget-editor-store", () => {
  const store = {
    useWidgetEditorStore: Object.assign(
      (selector: (s: Record<string, unknown>) => unknown) =>
        selector(mockStoreState),
      {
        getState: () => mockStoreState,
      },
    ),
  };
  return store;
});

vi.mock("../parameter-config-section", () => ({
  resolveInternalParamType: vi.fn(
    (ui: string, dateSub: string, multi: boolean) => {
      if (ui === "date") {
        return dateSub === "range"
          ? "date-range"
          : dateSub === "relative"
            ? "date-relative"
            : "date";
      }
      if (ui === "freetext") return "text";
      return multi ? "multi-select" : "select";
    },
  ),
}));

// ── Helpers ────────────────────────────────────────────────────────────────

function setStoreState(overrides: Record<string, unknown> = {}) {
  mockStoreState = {
    chartType: "bar",
    connectionId: "conn-1",
    query: "MATCH (n) RETURN n",
    title: "My Widget",
    cardBackground: "default",
    description: "",
    chartOptions: {},
    formFields: [],
    enableCache: false,
    cacheTtlMinutes: 5,
    colorScales: [],
    refreshWidgetIds: [],
    paramUIType: "select",
    dateSub: "single",
    multiSelect: false,
    paramWidgetName: "",
    templateId: undefined,
    templateSyncedAt: undefined,
    buildClickAction: vi.fn(() => undefined),
    buildStylingConfig: vi.fn(() => undefined),
    addToQueryHistory: vi.fn(),
    queryHistory: [],
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("useBuildWidgetForSave", () => {
  beforeEach(() => {
    setStoreState();
    vi.stubGlobal(
      "crypto",
      Object.assign({}, globalThis.crypto, {
        randomUUID: () => "generated-uuid",
      }),
    );
  });

  // ── Basic payload construction ───────────────────────────────────

  describe("basic widget payload", () => {
    it("builds a new widget with generated ID when no existing widget", () => {
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.id).toBe("generated-uuid");
      expect(widget.chartType).toBe("bar");
      expect(widget.connectionId).toBe("conn-1");
      expect(widget.query).toBe("MATCH (n) RETURN n");
    });

    // #2847: run-and-save sets the type after the render its builder is from.
    it("saves the chart type the store holds when it is called", () => {
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      setStoreState({ chartType: "single-value", chartOptions: { a: 1 } });
      const widget = result.current();

      expect(widget.chartType).toBe("single-value");
      expect(widget.settings?.chartOptions).toEqual({ a: 1 });
    });

    it("preserves existing widget ID", () => {
      const existing: DashboardWidget = {
        id: "existing-id",
        chartType: "bar",
        connectionId: "conn-1",
        query: "old query",
        params: { foo: "bar" },
        settings: { title: "Old Title" },
      };
      const { result } = renderHook(() => useBuildWidgetForSave(existing));
      const widget = result.current();

      expect(widget.id).toBe("existing-id");
      expect(widget.params).toEqual({ foo: "bar" });
    });

    it("sets title in settings", () => {
      setStoreState({ title: "Dashboard Widget" });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.title).toBe("Dashboard Widget");
    });

    it("sets title to undefined when empty string", () => {
      setStoreState({ title: "" });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.title).toBeUndefined();
    });

    it("saves the card background and description beside the title, not in chartOptions (#2394)", () => {
      setStoreState({
        cardBackground: "citrine",
        description: "  Gross, in dollars  ",
        chartOptions: { stacked: true },
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const settings = result.current().settings;

      expect(settings?.cardBackground).toBe("citrine");
      expect(settings?.description).toBe("Gross, in dollars");
      expect(settings?.chartOptions).toEqual({ stacked: true });
    });

    it("a default card and an empty description store nothing (#2394)", () => {
      setStoreState({ cardBackground: "default", description: "   " });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const settings = result.current().settings ?? {};

      expect(settings.cardBackground).toBeUndefined();
      expect(settings.description).toBeUndefined();
    });

    it("records query in history for regular chart types", () => {
      const addToQueryHistory = vi.fn();
      setStoreState({ addToQueryHistory });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      result.current();

      expect(addToQueryHistory).toHaveBeenCalledWith("MATCH (n) RETURN n");
    });

    it("includes templateId and templateSyncedAt when set", () => {
      setStoreState({
        templateId: "tmpl-1",
        templateSyncedAt: "2026-01-01T00:00:00Z",
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.templateId).toBe("tmpl-1");
      expect(widget.templateSyncedAt).toBe("2026-01-01T00:00:00Z");
    });
  });

  // ── Parameter-select widget ──────────────────────────────────────

  describe("parameter-select widget", () => {
    it("resolves parameterType and sets parameterName in chartOptions", () => {
      setStoreState({
        chartType: "parameter-select",
        paramUIType: "select",
        dateSub: "single",
        multiSelect: false,
        paramWidgetName: "myParam",
        chartOptions: { seedQuery: "RETURN 1" },
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.chartOptions).toEqual(
        expect.objectContaining({
          parameterType: "select",
          parameterName: "myParam",
          seedQuery: "RETURN 1",
        }),
      );
    });

    it("uses multi-select type when multiSelect is true", () => {
      setStoreState({
        chartType: "parameter-select",
        paramUIType: "select",
        multiSelect: true,
        paramWidgetName: "multi",
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.chartOptions).toEqual(
        expect.objectContaining({ parameterType: "multi-select" }),
      );
    });

    // #2158: a default the Test Seed Query loaded keeps its option's type, so
    // it applies with no option loaded on the dashboard. Anything else is
    // saved as typed: text stays text, a marked default stays marked.
    const savedDefault = (w: DashboardWidget) =>
      (w.settings?.chartOptions as Record<string, unknown>).defaultValue;
    const options = [
      { value: "1999", label: "1999", rawValue: 1999 },
      { value: "true", label: "yes", rawValue: true },
      { value: "02134", label: "02134", rawValue: "02134" },
      { value: "n:5", label: "n:5", rawValue: "n:5" },
    ];
    it.each([
      ["1999", options, "n:1999"],
      ["true", options, "b:true"],
      ["02134", options, "02134"],
      ["n:5", options, "s:n:5"],
      ["n:2000", options, "n:2000"],
      ["2000", options, "2000"],
      ["1999", null, "1999"],
    ])(
      "saves the default %s with its seed option's type",
      (typed, seed, saved) => {
        setStoreState({
          chartType: "parameter-select",
          paramUIType: "select",
          chartOptions: { defaultValue: typed },
        });
        const { result } = renderHook(() =>
          useBuildWidgetForSave(undefined, undefined, seed),
        );
        expect(savedDefault(result.current())).toBe(saved);
      },
    );

    it("leaves a non-select default alone even with seed options loaded", () => {
      setStoreState({
        chartType: "parameter-select",
        paramUIType: "freetext",
        chartOptions: { defaultValue: "1999" },
      });
      const { result } = renderHook(() =>
        useBuildWidgetForSave(undefined, undefined, options),
      );
      expect(savedDefault(result.current())).toBe("1999");
    });

    it("clears seedQuery when paramUIType is not select", () => {
      setStoreState({
        chartType: "parameter-select",
        paramUIType: "date",
        dateSub: "range",
        chartOptions: { seedQuery: "RETURN 1" },
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(
        (widget.settings?.chartOptions as Record<string, unknown>)?.seedQuery,
      ).toBeUndefined();
    });

    it("sets empty connectionId for non-select paramUIType", () => {
      setStoreState({
        chartType: "parameter-select",
        paramUIType: "freetext",
        connectionId: "conn-1",
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.connectionId).toBe("");
    });

    it("preserves connectionId for select paramUIType", () => {
      setStoreState({
        chartType: "parameter-select",
        paramUIType: "select",
        connectionId: "conn-1",
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.connectionId).toBe("conn-1");
    });

    it("sets query to empty string", () => {
      setStoreState({
        chartType: "parameter-select",
        query: "some query",
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.query).toBe("");
    });

    it("does not record query in history", () => {
      const addToQueryHistory = vi.fn();
      setStoreState({
        chartType: "parameter-select",
        addToQueryHistory,
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      result.current();

      expect(addToQueryHistory).not.toHaveBeenCalled();
    });

    it("skips clickAction, stylingConfig, conditionalFormatting, cache", () => {
      const buildClickAction = vi.fn(() => ({ rules: [] }));
      const buildStylingConfig = vi.fn(() => ({ enabled: true, rules: [] }));
      setStoreState({
        chartType: "parameter-select",
        buildClickAction,
        buildStylingConfig,
        enableCache: true,
        colorScales: [{ id: "cs1" }],
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.clickAction).toBeUndefined();
      expect(widget.settings?.stylingConfig).toBeUndefined();
      expect(widget.settings?.conditionalFormatting).toBeUndefined();
      expect(widget.settings?.enableCache).toBeUndefined();
    });
  });

  // ── Form widget ──────────────────────────────────────────────────

  describe("form widget", () => {
    it("includes formFields and refreshWidgetIds in settings", () => {
      setStoreState({
        chartType: "form",
        formFields: [{ id: "f1", label: "Name" }],
        refreshWidgetIds: ["w1", "w2"],
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.formFields).toEqual([
        { id: "f1", label: "Name" },
      ]);
      expect(
        (widget.settings?.chartOptions as Record<string, unknown>)
          ?.refreshWidgetIds,
      ).toEqual(["w1", "w2"]);
    });

    it("omits refreshWidgetIds when empty", () => {
      setStoreState({
        chartType: "form",
        formFields: [],
        refreshWidgetIds: [],
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(
        (widget.settings?.chartOptions as Record<string, unknown>)
          ?.refreshWidgetIds,
      ).toBeUndefined();
    });

    it("skips clickAction, stylingConfig for form widgets", () => {
      setStoreState({ chartType: "form" });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.clickAction).toBeUndefined();
      expect(widget.settings?.stylingConfig).toBeUndefined();
    });
  });

  // ── Content-only widgets (markdown / iframe) ─────────────────────

  describe("content-only widgets", () => {
    it.each(["markdown", "iframe"])(
      "sets empty connectionId and query for %s",
      (type) => {
        setStoreState({
          chartType: type,
          connectionId: "conn-1",
          query: "some query",
        });
        const { result } = renderHook(() => useBuildWidgetForSave(undefined));
        const widget = result.current();

        expect(widget.connectionId).toBe("");
        expect(widget.query).toBe("");
      },
    );

    it.each(["markdown", "iframe"])(
      "does not record query in history for %s",
      (type) => {
        const addToQueryHistory = vi.fn();
        setStoreState({
          chartType: type,
          addToQueryHistory,
        });
        const { result } = renderHook(() => useBuildWidgetForSave(undefined));
        result.current();

        expect(addToQueryHistory).not.toHaveBeenCalled();
      },
    );

    it.each(["markdown", "iframe"])("skips settings extras for %s", (type) => {
      setStoreState({
        chartType: type,
        enableCache: true,
        colorScales: [{ id: "cs1" }],
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.clickAction).toBeUndefined();
      expect(widget.settings?.enableCache).toBeUndefined();
      expect(widget.settings?.conditionalFormatting).toBeUndefined();
    });
  });

  // ── Click action & styling ───────────────────────────────────────

  describe("click action and styling config", () => {
    it("includes clickAction when buildClickAction returns a value", () => {
      const action = {
        rules: [{ id: "r1", type: "set-parameter" }],
      };
      setStoreState({ buildClickAction: vi.fn(() => action) });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.clickAction).toEqual(action);
    });

    it("includes stylingConfig when buildStylingConfig returns a value", () => {
      const styling = { enabled: true, rules: [] };
      setStoreState({ buildStylingConfig: vi.fn(() => styling) });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.stylingConfig).toEqual(styling);
    });
  });

  // ── Conditional formatting ───────────────────────────────────────

  describe("conditional formatting", () => {
    it("includes colorScales when non-empty", () => {
      setStoreState({
        colorScales: [{ id: "cs1", column: "val", min: 0, max: 100 }],
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.conditionalFormatting).toEqual({
        colorScales: [{ id: "cs1", column: "val", min: 0, max: 100 }],
      });
    });

    it("omits conditionalFormatting when colorScales is empty", () => {
      setStoreState({ colorScales: [] });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.conditionalFormatting).toBeUndefined();
    });
  });

  // ── Caching ──────────────────────────────────────────────────────

  describe("caching", () => {
    it("includes cache settings for regular widgets", () => {
      setStoreState({ enableCache: true, cacheTtlMinutes: 10 });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.enableCache).toBe(true);
      expect(widget.settings?.cacheTtlMinutes).toBe(10);
    });
  });

  describe("Build picks (#2664)", () => {
    it("saves them under settings, no migration", () => {
      const builder = { state: { shape: "measure" }, query: "q" };
      setStoreState({ builder });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      expect(result.current().settings?.queryBuilder).toEqual(builder);
    });

    it("saves nothing when the query was not built", () => {
      setStoreState({ builder: null });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      expect(result.current().settings?.queryBuilder).toBeUndefined();
    });
  });

  // ── Query history ────────────────────────────────────────────────

  describe("query history", () => {
    it("includes query history when non-empty", () => {
      setStoreState({
        queryHistory: [{ query: "MATCH (n) RETURN n", timestamp: 123 }],
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.queryHistory).toEqual([
        { query: "MATCH (n) RETURN n", timestamp: 123 },
      ]);
    });

    it("omits query history when empty", () => {
      setStoreState({ queryHistory: [] });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.queryHistory).toBeUndefined();
    });

    it("omits query history for parameter-select widgets", () => {
      setStoreState({
        chartType: "parameter-select",
        queryHistory: [{ query: "q", timestamp: 1 }],
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.queryHistory).toBeUndefined();
    });

    it("omits query history for content-only widgets", () => {
      setStoreState({
        chartType: "markdown",
        queryHistory: [{ query: "q", timestamp: 1 }],
      });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      const widget = result.current();

      expect(widget.settings?.queryHistory).toBeUndefined();
    });
  });

  // ── Existing settings merge ──────────────────────────────────────

  describe("existing settings merge", () => {
    it("merges new settings with existing widget settings", () => {
      const existing: DashboardWidget = {
        id: "w1",
        chartType: "bar",
        connectionId: "conn-1",
        query: "old",
        settings: { customProp: "keep-me" },
      };
      const { result } = renderHook(() => useBuildWidgetForSave(existing));
      const widget = result.current();

      // Existing settings spread + new settings overwrite
      expect(widget.settings?.customProp).toBe("keep-me");
      expect(widget.settings?.title).toBe("My Widget");
    });
  });

  // ── Layout passed to buildClickAction ────────────────────────────

  describe("layout", () => {
    it("passes layout to buildClickAction", () => {
      const buildClickAction = vi.fn(() => undefined);
      setStoreState({ buildClickAction });
      const layout = { pages: [] };
      const { result } = renderHook(() =>
        useBuildWidgetForSave(undefined, layout as never),
      );
      result.current();

      expect(buildClickAction).toHaveBeenCalledWith(layout);
    });
  });

  // ── Empty query skips history ────────────────────────────────────

  describe("empty query", () => {
    it("does not add whitespace-only query to history", () => {
      const addToQueryHistory = vi.fn();
      setStoreState({ query: "   ", addToQueryHistory });
      const { result } = renderHook(() => useBuildWidgetForSave(undefined));
      result.current();

      expect(addToQueryHistory).not.toHaveBeenCalled();
    });
  });
});
