/**
 * #2388 — where each widget's options sit, through the REAL settings panel and
 * `chartOptionGroups` (widget-editor-modal-maximize.test.tsx stubs both).
 * Each case reads the DOM a user sees and the widget that a Save hands back.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";
import type { DashboardWidget } from "@/lib/db/schema";

vi.mock("next/dynamic", () => ({
  default: () => {
    const Stub = ({ language }: { language?: string }) => (
      <div data-testid="query-editor" data-language={language} />
    );
    Stub.displayName = "QueryEditorStub";
    return Stub;
  },
}));
vi.mock("@/hooks/use-schema", () => ({
  useConnectionSchema: () => ({ isFetching: false, refreshSchema: vi.fn() }),
}));
vi.mock("@/stores/schema-store", () => ({ useSchemaStore: () => null }));
vi.mock("@/hooks/use-ontology", () => ({
  useEditorTerms: () => undefined,
  useOntology: () => ({ data: undefined }),
}));
const useConceptsMock = vi.hoisted(() => vi.fn());
// What each read returns, set per test: `live` is the structure read (#2556).
const conceptData = vi.hoisted(() => ({
  live: undefined as unknown,
  cached: undefined as unknown,
}));
vi.mock("@/hooks/use-concepts", () => ({
  useConcepts: (o: { live?: boolean; enabled?: boolean }) => {
    useConceptsMock(o);
    return { data: o?.live === false ? conceptData.cached : conceptData.live };
  },
}));
vi.mock("@/hooks/use-query-execution", () => ({
  useQueryExecution: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
    stop: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    data: undefined,
  }),
}));
vi.mock("@/hooks/use-widget-templates", () => ({
  useWidgetTemplates: () => ({ data: [], isLoading: false }),
  useCreateWidgetTemplate: () => ({ mutateAsync: vi.fn() }),
  useUpdateWidgetTemplate: () => ({ mutateAsync: vi.fn() }),
}));
// The Describe row asks whether a provider is saved; no provider here (#2418).
vi.mock("@/hooks/use-generate-query", () => ({
  useDescribeAvailable: () => ({ data: false }),
  useOfferedModels: () => ({ data: [], refetch: vi.fn() }),
  useSummariesAllowed: () => ({ data: false }),
  generateQuery: vi.fn(),
  DescribeError: class extends Error {},
}));
vi.mock("@/hooks/use-connectors", () => ({
  useConnectors: () => ({
    data: [{ type: "postgresql", queryLanguage: "sql" }],
  }),
}));
const autoPreview = vi.hoisted(() => vi.fn());
vi.mock("../widget-editor/use-auto-preview", () => ({
  useAutoPreview: (opts: unknown) => {
    autoPreview(opts);
    return { handlePreview: vi.fn(), saveStatus: "idle" };
  },
}));
vi.mock("../widget-editor/widget-preview-panel", () => ({
  WidgetPreviewPanel: () => <div />,
}));
vi.mock("../widget-editor/template-browser", () => ({
  TemplateBrowser: ({ onApply }: { onApply: (t: unknown) => void }) => (
    <button
      type="button"
      onClick={() =>
        onApply({
          id: "t1",
          chartType: "table",
          query: "SELECT 1",
          connectionId: "c1",
          settings: {
            cardBackground: "rose",
            description: "From the template",
          },
        })
      }
    >
      Apply stub template
    </button>
  ),
}));

vi.mock("../widget-editor/database-selector", () => ({
  DatabaseSelector: () => <div data-testid="database-selector" />,
}));

const { WidgetEditorModal } = await import("../widget-editor-modal");

const CONNECTION = {
  id: "c1",
  name: "Main",
  type: "postgresql",
  allowPerCardDb: true,
  visibility: "private",
  isOwner: true,
  displayAddress: null,
  widgetCount: 0,
  createdAt: "",
  updatedAt: "",
};

function renderEditor(
  widget: Partial<DashboardWidget> & { chartType: string },
  props: {
    mode?: "edit" | "lab-create" | "add";
    initialPreviewData?: { data: unknown; resultId: string };
  } = {},
) {
  const onSave = vi.fn();
  render(
    <WidgetEditorModal
      open
      onOpenChange={vi.fn()}
      mode={props.mode ?? "edit"}
      widget={{ id: "w1", connectionId: "c1", query: "", ...widget } as never}
      connections={[CONNECTION] as never}
      canWrite
      onSave={onSave}
      initialPreviewData={props.initialPreviewData}
    />,
  );
  return onSave;
}

const pane = () => screen.getByTestId("editor-pane");
const groupNames = () =>
  Array.from(pane().querySelectorAll("[data-group]")).map((g) =>
    g.getAttribute("data-group"),
  );
const group = (name: string) =>
  pane().querySelector<HTMLElement>(`[data-group="${name}"]`)!;

async function openSection(name: string) {
  await userEvent.click(screen.getByRole("tab", { name }));
}

beforeEach(() => {
  Element.prototype.scrollTo = vi.fn();
  useWidgetEditorStore.getState().resetForAdd();
});

describe("WidgetEditorModal — option placement through the real panel (#2388)", () => {
  it("a graph widget offers node property keys, not result columns, as Value from (#2526)", () => {
    renderEditor(
      { chartType: "graph", query: "MATCH (p) RETURN p" },
      {
        initialPreviewData: {
          resultId: "r1",
          data: [
            {
              p: {
                $type: "node",
                elementId: "1",
                labels: ["Person"],
                properties: { email: "a@b.c", tags: ["x"] },
              },
            },
          ],
        },
      },
    );
    expect(useWidgetEditorStore.getState().availableFields).toEqual(["email"]);
  });

  it("a saved markdown widget opens with its text in Content and saves every chartOptions key back", async () => {
    const chartOptions = { content: "# Saved\n\ntext", futureKey: 7 };
    const onSave = renderEditor({
      chartType: "markdown",
      connectionId: undefined,
      settings: { chartOptions },
    });
    expect(screen.getByRole("tab", { name: "Content" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(pane()).getByRole("textbox")).toHaveValue("# Saved\n\ntext");

    await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(onSave.mock.calls[0][0].settings.chartOptions).toEqual(chartOptions);
  });

  it("a markdown widget has Content and Style; Text size and Alignment are in Style, and a save without them adds none (#2392)", async () => {
    const chartOptions = { content: "# Saved" };
    const onSave = renderEditor({
      chartType: "markdown",
      connectionId: undefined,
      settings: { chartOptions },
    });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Content",
      "Style",
    ]);
    await openSection("Style");
    const text = within(group("Text"));
    expect(text.getByRole("radio", { name: "Medium" })).toHaveAttribute(
      "data-state",
      "on",
    );
    expect(text.getByRole("radio", { name: "Left" })).toHaveAttribute(
      "data-state",
      "on",
    );

    await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(onSave.mock.calls[0][0].settings.chartOptions).toEqual(chartOptions);
  });

  it("a saved Off plus Forever opens as Forever, and an untouched save leaves both stored values", async () => {
    const onSave = renderEditor({
      chartType: "bar",
      query: "SELECT 1",
      settings: { enableCache: false, chartOptions: { cacheMode: "forever" } },
    });
    await openSection("Behavior");
    expect(screen.getByRole("radio", { name: "Forever" })).toHaveAttribute(
      "data-state",
      "on",
    );

    await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    const saved = onSave.mock.calls[0][0].settings;
    expect(saved.enableCache).toBe(false);
    expect(saved.chartOptions.cacheMode).toBe("forever");
  });

  it("a form's button label is in Style; its success message and reset are in Behavior", async () => {
    renderEditor({ chartType: "form", settings: { chartOptions: {} } });
    await openSection("Style");
    expect(
      within(group("Submit button")).getByLabelText("Submit button text"),
    ).toBeInTheDocument();
    await openSection("Behavior");
    const after = within(group("After submit"));
    expect(after.getByLabelText("Success message")).toBeInTheDocument();
    expect(after.getByLabelText("Reset on success")).toBeInTheDocument();
    expect(screen.queryByLabelText("Submit button text")).toBeNull();
  });

  it("a filter opens on Data with Parameter Name first, and its Connection before the Seed Query that needs it", async () => {
    renderEditor({
      chartType: "parameter-select",
      settings: {
        chartOptions: { parameterName: "region", parameterType: "select" },
      },
    });
    expect(groupNames()[0]).toBe("Filter");
    const controls = Array.from(
      pane().querySelectorAll<HTMLElement>("input, textarea, [role=combobox]"),
    );
    expect(controls[0]).toHaveAccessibleName("Parameter Name");

    const order = Array.from(pane().querySelectorAll("label")).map(
      (l) => l.textContent,
    );
    expect(order.indexOf("Connection")).toBeGreaterThan(-1);
    expect(order.indexOf("Connection")).toBeLessThan(
      order.indexOf("Seed Query"),
    );
    expect(groupNames()).not.toContain("Connection");
  });

  it("a form's Options Query gets the connection's query language (#2513)", async () => {
    renderEditor({
      chartType: "form",
      settings: {
        chartOptions: {},
        formFields: [
          {
            id: "f1",
            label: "Region",
            parameterName: "region",
            parameterType: "select",
            required: false,
          },
        ],
      },
    });
    const editor = within(group("Fields")).getByTestId("query-editor");
    expect(editor).toHaveAttribute("data-language", "sql");
  });

  it("the Widget Library puts the Template fields first in Data", () => {
    renderEditor(
      { chartType: "bar", query: "SELECT 1" },
      { mode: "lab-create" },
    );
    expect(groupNames()[0]).toBe("Template");
    expect(groupNames()).toContain("Query");
  });

  it("a Style search that misses every group, Rules included, says the rest is in Behavior", async () => {
    renderEditor({ chartType: "bar", query: "SELECT 1", settings: {} });
    await openSection("Style");
    expect(groupNames()).toContain("Rules");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Search options" }),
      "refresh",
    );
    expect(groupNames()).toEqual([]);
    expect(screen.getByText(/The rest is in Behavior/)).toBeInTheDocument();
  });
});

describe("WidgetEditorModal — the concept start reads live structure (#2556)", () => {
  const liveReads = () =>
    useConceptsMock.mock.calls.filter(([o]) => o?.live === true && o.enabled);
  beforeEach(() => {
    useConceptsMock.mockClear();
    conceptData.live = undefined;
    conceptData.cached = undefined;
  });
  const concept = (name: string, sides: object[]) => ({
    id: name,
    name,
    parameter: name.toLowerCase(),
    sides,
  });
  const gone = { connectionId: "c1", missing: "entity" };
  const here = { connectionId: "c1" };
  const startButtons = () =>
    screen.queryAllByRole("button", { name: /New selector for/ });
  const newSelector = () => {
    renderEditor({ chartType: "table" }, { mode: "add" });
    act(() => useWidgetEditorStore.getState().setChartType("parameter-select"));
  };

  it("a new selector reads concepts live, for the start that filters on it", () => {
    renderEditor({ chartType: "table" }, { mode: "add" });
    expect(liveReads()).toHaveLength(0);
    act(() => useWidgetEditorStore.getState().setChartType("parameter-select"));
    expect(liveReads()).not.toHaveLength(0);
  });

  it("never offers a concept with no connection left, or no side at all", () => {
    conceptData.live = [
      concept("Gone", [gone]),
      concept("Empty", []),
      concept("Alive", [here]),
    ];
    newSelector();
    expect(startButtons().map((b) => b.textContent)).toEqual([
      "New selector for Alive",
    ]);
  });

  it.each([
    ["is loading", undefined],
    ["failed", undefined],
  ])(
    "a live read that %s still shows the start from the cached list",
    (_, live) => {
      conceptData.live = live;
      conceptData.cached = [concept("Alive", [here]), concept("Empty", [])];
      newSelector();
      expect(startButtons().map((b) => b.textContent)).toEqual([
        "New selector for Alive",
      ]);
    },
  );

  it("once the live read resolves, it replaces the cached list", () => {
    conceptData.cached = [concept("Gone", [here])];
    conceptData.live = [concept("Gone", [gone])];
    newSelector();
    expect(startButtons()).toHaveLength(0);
  });

  it.each([
    ["a new table", { chartType: "table" }, "add"],
    ["a saved selector", { chartType: "parameter-select" }, "edit"],
  ] as const)("%s never reads them live", (_, widget, mode) => {
    renderEditor(widget, { mode });
    expect(liveReads()).toHaveLength(0);
  });
});

describe("WidgetEditorModal — a template carries the card options (#2394)", () => {
  it("applying a template loads its background and description", async () => {
    renderEditor({ chartType: "table" }, { mode: "add" });
    useWidgetEditorStore.getState().setDialogStep("templates");
    await userEvent.click(
      await screen.findByRole("button", { name: "Apply stub template" }),
    );
    const st = useWidgetEditorStore.getState();
    expect(st.cardBackground).toBe("rose");
    expect(st.description).toBe("From the template");
  });

  it("the preview runs on the widget's per-card database (#1813)", () => {
    renderEditor({ chartType: "table", query: "SELECT 1", database: "other" });
    expect(autoPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        database: "other",
        initialPreviewDatabase: "other",
      }),
    );
  });

  it("a library template has no database, so its preview sends none (#1813)", () => {
    renderEditor(
      { chartType: "table", query: "SELECT 1", database: "other" },
      { mode: "lab-create" },
    );
    expect(autoPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ database: undefined }),
    );
  });

  it("the normal editor offers the per-card database (#1813)", () => {
    renderEditor({ chartType: "table", query: "SELECT 1" });
    expect(screen.getByTestId("database-selector")).toBeInTheDocument();
  });

  it("the library hides the database: a template stores none (#1813)", () => {
    renderEditor({ chartType: "table" }, { mode: "lab-create" });
    act(() => useWidgetEditorStore.getState().setConnectionId("c1"));
    expect(screen.getByTestId("query-editor")).toBeInTheDocument();
    expect(screen.queryByTestId("database-selector")).toBeNull();
  });
});
