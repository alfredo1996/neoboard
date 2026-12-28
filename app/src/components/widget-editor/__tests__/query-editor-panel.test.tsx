import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";

// Mock next/dynamic to render the QueryEditor stub synchronously
vi.mock("next/dynamic", () => ({
  default: () => {
    const Stub = (props: Record<string, unknown>) => (
      <div
        data-testid="query-editor"
        data-language={props.language}
        data-read-only={String(props.readOnly ?? false)}
        data-has-on-run={String(typeof props.onRun === "function")}
        data-class-name={String(props.className ?? "")}
        data-placeholder={String(props.placeholder ?? "")}
        data-show-run={String(props.showRun)}
        data-terms={JSON.stringify(props.terms ?? null)}
        data-schema={JSON.stringify(props.schema ?? null)}
        data-parameters={JSON.stringify(props.parameters ?? null)}
      >
        {props.toolbar as React.ReactNode}
      </div>
    );
    Stub.displayName = "QueryEditorStub";
    return Stub;
  },
}));

// The row calls `onWritten` as it was when Write was pressed (an async call
// holds that closure); `firstOnWritten` keeps the first render's.
let firstOnWritten:
  ((q: string, t: { kind: string; key: string }[]) => void) | null = null;

// The Describe row has its own test; here it is a button that writes a query.
vi.mock("../describe-row", () => ({
  DescribeRow: ({
    chartType,
    database,
    onWritten,
    actions,
  }: {
    actions?: React.ReactNode;
    chartType: string;
    database: string;
    onWritten: (q: string, t: { kind: string; key: string }[]) => void;
  }) => {
    firstOnWritten ??= onWritten;
    return (
      <>
        {actions}
        <button
          data-testid="describe-stub"
          data-chart-type={chartType}
          data-database={database}
          onClick={() =>
            onWritten("MATCH (m:Movie) RETURN m.released", [
              { kind: "entity", key: "Movie" },
              { kind: "property", key: "released" },
            ])
          }
        />
      </>
    );
  },
}));

vi.mock("../build/build-launcher", () => ({
  showsBuild: (supported: boolean) => supported,
  BuildButton: ({ chartType }: { chartType: string }) => (
    <span data-testid="build-stub" data-chart-type={chartType} />
  ),
}));

// Mock schema hooks so they don't make real requests
vi.mock("@/hooks/use-schema", () => ({
  useConnectionSchema: () => ({ isFetching: false, refreshSchema: vi.fn() }),
}));
let mockConcepts: unknown[] | undefined;
let mockTerms: unknown[] | undefined;
// Both reset after every test: under shuffle, one test's terms (a display
// name) otherwise reached the next test's hint.
afterEach(() => {
  mockConcepts = undefined;
  mockTerms = undefined;
  mockSchema = null;
});
vi.mock("@/hooks/use-concepts", () => ({
  useConcepts: () => ({ data: mockConcepts }),
}));
vi.mock("@/hooks/use-ontology", () => ({
  // Filters as the real hook does (use-ontology.ts): meaningful terms only.
  useEditorTerms: () =>
    (mockTerms as Record<string, unknown>[] | undefined)?.filter(
      (t) => !t.orphaned && (t.hidden || t.displayName || t.description),
    ),
  useOntology: () => ({ data: mockTerms && { terms: mockTerms } }),
}));
let mockSchema: unknown = null;
vi.mock("@/stores/schema-store", () => ({
  useSchemaStore: () => mockSchema,
}));

// Mock @neoboard/components with lightweight stubs
vi.mock("@neoboard/components", () => ({
  Alert: ({
    children,
    ...props
  }: React.PropsWithChildren<Record<string, unknown>>) => (
    <div role="alert" {...props}>
      {children}
    </div>
  ),
  AlertDescription: ({
    children,
  }: React.PropsWithChildren<Record<string, unknown>>) => <div>{children}</div>,
  Label: ({
    children,
    ...props
  }: React.PropsWithChildren<Record<string, unknown>>) => (
    <label {...props}>{children}</label>
  ),
  Button: ({
    children,
    ...props
  }: React.PropsWithChildren<Record<string, unknown>>) => (
    <button {...props}>{children}</button>
  ),
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenu: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="dropdown-menu">{children}</div>
  ),
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="dropdown-content">{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
  }: {
    children: React.ReactNode;
    onSelect?: () => void;
  }) => (
    <button data-testid="dropdown-item" onClick={onSelect}>
      {children}
    </button>
  ),
}));

// Import the component and exported constants after mocks are set up
const { QueryEditorPanel, QUERY_HINTS } = await import("../query-editor-panel");

// Query syntax in either built-in language, matched in capitals as queries
// write them, plus the backtick and "Example:" that introduce one (#2051).
const QUERY_SYNTAX =
  /\b(SELECT|FROM|GROUP BY|MATCH|RETURN|CREATE)\b|`|Example:/;

describe("QueryEditorPanel", () => {
  beforeEach(() => {
    useWidgetEditorStore.getState().resetForAdd();
  });

  // #2847: the type follows each result while nobody has picked one, but
  // Describe and Build ask for what the editor opened with.
  it.each([
    ["not picked", true, "bar"],
    ["picked", false, "graph"],
  ])(
    "gives Describe and Build the right type when %s",
    (_name, typeNotPicked, expected) => {
      useWidgetEditorStore.getState().resetForAdd("bar");
      useWidgetEditorStore.setState({ chartType: "graph", typeNotPicked });
      render(
        <QueryEditorPanel
          editorLanguage="cypher"
          build={{
            supported: true,
            connectionName: "Store",
            selectors: undefined,
          }}
        />,
      );
      expect(screen.getByTestId("describe-stub")).toHaveAttribute(
        "data-chart-type",
        expected,
      );
      expect(screen.getByTestId("build-stub")).toHaveAttribute(
        "data-chart-type",
        expected,
      );
      // The store outlives the test.
      useWidgetEditorStore.getState().resetForAdd();
      useWidgetEditorStore.getState().markTypePicked();
    },
  );

  it("keeps the Model button focusable with its reason until a connection is chosen, and a click opens nothing (#1693)", () => {
    const onOpenModel = vi.fn();
    render(
      <QueryEditorPanel editorLanguage="cypher" onOpenModel={onOpenModel} />,
    );
    const model = screen.getByRole("button", { name: "Model" });
    expect(model).not.toBeDisabled();
    expect(model).toHaveAttribute("aria-disabled", "true");
    model.focus();
    expect(model).toHaveFocus();
    fireEvent.click(model);
    expect(onOpenModel).not.toHaveBeenCalled();
  });

  it("marks the Model button pressed while the model is shown (#1693)", () => {
    useWidgetEditorStore.getState().setConnectionId("pg");
    const { rerender } = render(
      <QueryEditorPanel
        editorLanguage="cypher"
        onOpenModel={vi.fn()}
        modelShown={false}
      />,
    );
    expect(screen.getByRole("button", { name: "Model" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    rerender(
      <QueryEditorPanel
        editorLanguage="cypher"
        onOpenModel={vi.fn()}
        modelShown
      />,
    );
    expect(screen.getByRole("button", { name: "Model" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("opens the model from the Model button once a connection is chosen (#1693)", () => {
    const onOpenModel = vi.fn();
    useWidgetEditorStore.getState().setConnectionId("pg");
    render(
      <QueryEditorPanel editorLanguage="cypher" onOpenModel={onOpenModel} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Model" }));
    expect(onOpenModel).toHaveBeenCalledOnce();
  });

  it("gives the editor what creators said about the connection's terms, for autocomplete (#2415)", () => {
    mockTerms = [{ kind: "entity", key: "Person", hidden: true }];
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      JSON.parse(screen.getByTestId("query-editor").dataset.terms ?? "null"),
    ).toEqual(mockTerms);
    mockTerms = undefined;
  });

  it.each([
    [
      "a mapped connection",
      "pg",
      [
        {
          label: "$param_customer",
          detail: "Customer: filters by customers.email",
        },
      ],
    ],
    ["an unmapped connection", "other", []],
  ])(
    "suggests a concept's parameter on %s (#2485)",
    (_, connectionId, want) => {
      mockConcepts = [
        {
          id: "c1",
          name: "Customer",
          parameter: "customer",
          description: "",
          sides: [
            {
              connectionId: "pg",
              entityKey: "customers",
              keyPropertyKey: "email",
            },
          ],
        },
      ];
      useWidgetEditorStore.getState().setConnectionId(connectionId);
      render(<QueryEditorPanel editorLanguage="sql" />);
      const got = screen.getByTestId("query-editor").dataset.parameters;
      expect(JSON.parse(got ?? "null")).toEqual(want);
    },
  );

  it("words the parameter's hint with the creator's display names (#2485)", () => {
    mockConcepts = [
      {
        id: "c1",
        name: "Customer",
        parameter: "customer",
        description: "",
        sides: [
          {
            connectionId: "pg",
            entityKey: "customers",
            keyPropertyKey: "email",
          },
        ],
      },
    ];
    mockTerms = [
      {
        kind: "entity",
        key: "customers",
        parentKey: "",
        displayName: "Clients",
        hidden: false,
      },
      {
        kind: "property",
        key: "email",
        parentKey: "entity:customers",
        displayName: "",
        hidden: false,
      },
    ];
    useWidgetEditorStore.getState().setConnectionId("pg");
    render(<QueryEditorPanel editorLanguage="sql" />);
    const got = screen.getByTestId("query-editor").dataset.parameters;
    expect(JSON.parse(got ?? "null")[0].detail).toBe(
      "Customer: filters by Clients.email",
    );
  });

  it("leaves a concept whose key the connection no longer has out of the hint (#2552)", () => {
    mockConcepts = [
      {
        id: "c1",
        name: "Customer",
        parameter: "customer",
        description: "",
        sides: [
          {
            connectionId: "pg",
            entityKey: "customers",
            keyPropertyKey: "email",
          },
        ],
      },
    ];
    mockTerms = [
      {
        kind: "entity",
        key: "customers",
        parentKey: "",
        displayName: "",
        hidden: false,
      },
    ];
    useWidgetEditorStore.getState().setConnectionId("pg");
    render(<QueryEditorPanel editorLanguage="sql" />);
    const got = screen.getByTestId("query-editor").dataset.parameters;
    expect(JSON.parse(got ?? "null")).toEqual([]);
  });

  it("does NOT show warning on fresh modal open (no query, no connection)", () => {
    // resetForAdd sets connectionId to "" and query to ""
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      screen.queryByTestId("no-connector-warning"),
    ).not.toBeInTheDocument();
  });

  it("shows warning when user has written a query but no connection", () => {
    useWidgetEditorStore.getState().setQuery("MATCH (n) RETURN n");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(screen.getByTestId("no-connector-warning")).toBeInTheDocument();
    expect(
      screen.getByText(
        /select a connection to enable syntax highlighting and query execution/i,
      ),
    ).toBeInTheDocument();
  });

  it("hides warning when a connection is selected", () => {
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      screen.queryByTestId("no-connector-warning"),
    ).not.toBeInTheDocument();
  });

  it("hides warning when connection is selected even with query", () => {
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    useWidgetEditorStore.getState().setQuery("MATCH (n) RETURN n");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      screen.queryByTestId("no-connector-warning"),
    ).not.toBeInTheDocument();
  });

  it("renders the query editor regardless of connection state", () => {
    render(<QueryEditorPanel editorLanguage="cypher" />);
    // Editor should be present even without a connection
    const editor = screen.getByTestId("query-editor");
    expect(editor).toBeInTheDocument();
    // Editor must remain editable even when no connection is selected
    expect(editor).toHaveAttribute("data-read-only", "false");
  });

  // ── Templates dropdown ──────────────────────────────────────────────

  it("shows Templates button when connection is set and query is empty", () => {
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    // query is empty by default after resetForAdd
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(screen.getByText("Templates")).toBeInTheDocument();
  });

  it("hides Templates button when query is not empty", () => {
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    useWidgetEditorStore.getState().setQuery("MATCH (n) RETURN n");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(screen.queryByText("Templates")).not.toBeInTheDocument();
  });

  it("hides Templates button when no connection is selected", () => {
    // connectionId is "" after resetForAdd
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(screen.queryByText("Templates")).not.toBeInTheDocument();
  });

  // #1900: these used to pass a connector TYPE as the language and rely on the
  // panel mapping it. Nothing in the app did that — `editorLanguage` is the
  // descriptor's `queryLanguage` — so the map was tolerance that only a test
  // exercised. The prop is a language.
  it("renders cypher template items for the cypher language", () => {
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    // Cypher templates include these labels
    expect(screen.getByText("Top N by count")).toBeInTheDocument();
    expect(screen.getByText("Time series")).toBeInTheDocument();
    expect(screen.getByText("Full scan")).toBeInTheDocument();
    expect(screen.getByText("Relationships")).toBeInTheDocument();
  });

  it("renders sql template items for the sql language", () => {
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    render(<QueryEditorPanel editorLanguage="sql" />);
    // SQL templates (3 items, no "Relationships")
    expect(screen.getByText("Top N by count")).toBeInTheDocument();
    expect(screen.getByText("Time series")).toBeInTheDocument();
    expect(screen.getByText("Full scan")).toBeInTheDocument();
    expect(screen.queryByText("Relationships")).not.toBeInTheDocument();
  });

  // #2066: a language the editor has no templates for used to get the SQL
  // ones. It gets none, and so no Templates menu at all.
  it("offers no templates for a language the editor has no content for", () => {
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    render(<QueryEditorPanel editorLanguage="fakeql" />);
    // The connection toolbar did render; only the Templates menu is absent.
    expect(
      screen.getByRole("button", { name: /refresh schema/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Templates")).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("dropdown-item")).toHaveLength(0);
  });

  it("sets query in store when a template item is clicked", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    render(<QueryEditorPanel editorLanguage="cypher" />);

    const fullScanButton = screen.getByText("Full scan");
    await user.click(fullScanButton);

    expect(useWidgetEditorStore.getState().query).toBe(
      "MATCH (n)\nRETURN n\nLIMIT 25",
    );
  });

  // ── Query hints ──────────────────────────────────────────────────────

  it("shows query hint tooltip when chart type has a hint", () => {
    useWidgetEditorStore.getState().setChartType("bar");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    // The hint text should be rendered (tooltip content is always in DOM via our stub)
    expect(screen.getByText(/Return 2\+ columns/)).toBeInTheDocument();
  });

  it("does not show query hint for chart types without hints", () => {
    useWidgetEditorStore
      .getState()
      .setChartType(
        "markdown" as import("@/lib/plugin/chart-helpers").ChartType,
      );
    render(<QueryEditorPanel editorLanguage="cypher" />);
    // No hint text for markdown
    expect(screen.queryByText(/Return 2\+ columns/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Return a single row/)).not.toBeInTheDocument();
  });

  // #2066: a hint's words describe the columns and suit every language; an
  // example is shown only in the language it is written in, never another.
  it("keeps the cypher example on a cypher hint", () => {
    useWidgetEditorStore.getState().setChartType("bar");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      screen.getByText(
        "Return 2+ columns: first = category label (string), rest = numeric series. Example: RETURN genre, count(*) AS films",
      ),
    ).toBeInTheDocument();
  });

  it("keeps the sql example on a sql hint", () => {
    useWidgetEditorStore.getState().setChartType("table");
    render(<QueryEditorPanel editorLanguage="sql" />);
    expect(
      screen.getByText(
        "Return any columns — all are displayed as-is. Example: SELECT * FROM orders LIMIT 100",
      ),
    ).toBeInTheDocument();
  });

  it("never shows an example written in another language", () => {
    useWidgetEditorStore.getState().setChartType("bar");
    const { unmount } = render(<QueryEditorPanel editorLanguage="sql" />);
    expect(
      screen.getByText(
        "Return 2+ columns: first = category label (string), rest = numeric series.",
      ),
    ).toBeInTheDocument();
    unmount();

    useWidgetEditorStore.getState().setChartType("table");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      screen.getByText("Return any columns — all are displayed as-is."),
    ).toBeInTheDocument();
  });

  it("shows only a hint's words for a language the editor has no content for", () => {
    useWidgetEditorStore.getState().setChartType("bar");
    render(<QueryEditorPanel editorLanguage="fakeql" />);
    expect(
      screen.getByText(
        "Return 2+ columns: first = category label (string), rest = numeric series.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(QUERY_SYNTAX)).not.toBeInTheDocument();
  });

  // ── Placeholder ──────────────────────────────────────────────────────

  it.each([
    ["cypher", "MATCH (n) RETURN n.name AS name, n.born AS value LIMIT 10"],
    ["sql", "SELECT * FROM users LIMIT 10"],
    // #2066: these two used to get the cypher placeholder.
    ["fakeql", "Write a fakeql query"],
    ["", "Write a query"],
    // An inherited key is not content: this would crash on a plain lookup.
    ["constructor", "Write a constructor query"],
  ])("gives the %j language the placeholder %j", (language, placeholder) => {
    render(<QueryEditorPanel editorLanguage={language} />);
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-placeholder",
      placeholder,
    );
  });

  // ── Refresh schema button ────────────────────────────────────────────

  it("shows Refresh schema button when connection is set", () => {
    useWidgetEditorStore.getState().setConnectionId("conn-1");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      screen.getByRole("button", { name: /refresh schema/i }),
    ).toBeInTheDocument();
  });

  it("hides Refresh schema button when no connection", () => {
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      screen.queryByRole("button", { name: /refresh schema/i }),
    ).not.toBeInTheDocument();
  });

  // ── Maximize toggle (#1374) ──────────────────────────────────────────

  it("does not render the maximize toggle when no handler is supplied", () => {
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(
      screen.queryByRole("button", { name: /expand editor/i }),
    ).not.toBeInTheDocument();
  });

  it("renders an un-pressed 'Expand editor' toggle when collapsed", () => {
    render(
      <QueryEditorPanel
        editorLanguage="cypher"
        maximized={false}
        onToggleMaximized={vi.fn()}
      />,
    );
    const toggle = screen.getByRole("button", { name: /expand editor/i });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
  });

  it("renders a pressed 'Collapse editor' toggle when maximized", () => {
    render(
      <QueryEditorPanel
        editorLanguage="cypher"
        maximized
        onToggleMaximized={vi.fn()}
      />,
    );
    const toggle = screen.getByRole("button", { name: /collapse editor/i });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.queryByRole("button", { name: /expand editor/i }),
    ).not.toBeInTheDocument();
  });

  it("calls onToggleMaximized when the toggle is clicked", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    const onToggleMaximized = vi.fn();
    render(
      <QueryEditorPanel
        editorLanguage="cypher"
        maximized={false}
        onToggleMaximized={onToggleMaximized}
      />,
    );
    await user.click(screen.getByRole("button", { name: /expand editor/i }));
    expect(onToggleMaximized).toHaveBeenCalledTimes(1);
  });

  it("lets the query box grow to 320px and then scroll inside; expanded it is half the viewport (#2388)", () => {
    const { unmount } = render(
      <QueryEditorPanel
        editorLanguage="cypher"
        maximized={false}
        onToggleMaximized={vi.fn()}
      />,
    );
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-class-name",
      "[&_.cm-editor]:max-h-[320px]",
    );
    unmount();

    render(
      <QueryEditorPanel
        editorLanguage="cypher"
        maximized
        onToggleMaximized={vi.fn()}
      />,
    );
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-class-name",
      "[&_.cm-editor]:min-h-[50vh] [&_.cm-editor]:max-h-[50vh]",
    );
  });

  it("shows Run in the query toolbar only while the editor hides the preview, which has its own", () => {
    const onRun = vi.fn();
    const { rerender } = render(
      <QueryEditorPanel editorLanguage="cypher" onRun={onRun} />,
    );
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-show-run",
      "false",
    );
    rerender(
      <QueryEditorPanel editorLanguage="cypher" onRun={onRun} maximized />,
    );
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-show-run",
      "true",
    );
    // A form has no Run at all.
    rerender(<QueryEditorPanel editorLanguage="cypher" maximized />);
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-show-run",
      "false",
    );
  });

  it("puts the hint, schema and expand controls in the editor's toolbar: one toolbar", () => {
    useWidgetEditorStore.setState({ chartType: "bar", connectionId: "c1" });
    render(
      <QueryEditorPanel editorLanguage="cypher" onToggleMaximized={vi.fn()} />,
    );
    const toolbar = screen.getByTestId("query-editor");
    expect(toolbar).toContainElement(
      screen.getByRole("button", { name: /refresh schema/i }),
    );
    expect(toolbar).toContainElement(
      screen.getByRole("button", { name: /expand editor/i }),
    );
  });
});

describe("QueryEditorPanel Describe (#2418)", () => {
  beforeEach(() => {
    useWidgetEditorStore.getState().resetForAdd();
    firstOnWritten = null;
  });
  const written = () => fireEvent.click(screen.getByTestId("describe-stub"));
  const restore = () =>
    screen.queryByRole("button", { name: "Restore previous query" });

  it("writes the query into the editor and names the model terms found", () => {
    render(<QueryEditorPanel editorLanguage="cypher" />);
    written();
    expect(useWidgetEditorStore.getState().query).toBe(
      "MATCH (m:Movie) RETURN m.released",
    );
    expect(
      screen.getByText(/Written from your description/),
    ).toBeInTheDocument();
    expect(screen.getByText("Movie, released")).toBeInTheDocument();
    expect(restore()).not.toBeInTheDocument();
  });

  // #2686: the schema and terms are the connection's default database's.
  it.each([
    ["the default database", "", true],
    ["another database", "other", false],
  ])(
    "offers the stored names on %s only when it is the default",
    (_n, database, offered) => {
      mockSchema = { labels: ["Movie"] };
      mockTerms = [
        {
          kind: "entity",
          key: "customers",
          parentKey: "",
          displayName: "Clients",
          hidden: false,
        },
        {
          kind: "property",
          key: "email",
          parentKey: "entity:customers",
          displayName: "",
          hidden: false,
        },
      ];
      mockConcepts = [
        {
          id: "c1",
          name: "Customer",
          parameter: "customer",
          description: "",
          sides: [
            {
              connectionId: "pg",
              entityKey: "customers",
              keyPropertyKey: "email",
            },
          ],
        },
      ];
      useWidgetEditorStore.getState().setConnectionId("pg");
      render(<QueryEditorPanel editorLanguage="sql" database={database} />);
      const el = screen.getByTestId("query-editor");
      expect(JSON.parse(el.dataset.parameters ?? "[]")).toHaveLength(
        offered ? 1 : 0,
      );
      expect(JSON.parse(el.dataset.schema ?? "null") !== null).toBe(offered);
      expect(JSON.parse(el.dataset.terms ?? "null") !== null).toBe(offered);
    },
  );

  it("hands Describe the database the modal says applies, not the stored one (#2665)", () => {
    useWidgetEditorStore.setState({ database: "other" });
    const { rerender } = render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(screen.getByTestId("describe-stub")).toHaveAttribute(
      "data-database",
      "other",
    );
    // A connection with per-card databases off ignores the stored one.
    rerender(<QueryEditorPanel editorLanguage="cypher" database="" />);
    expect(screen.getByTestId("describe-stub")).toHaveAttribute(
      "data-database",
      "",
    );
  });

  it("restores the previous query exactly, one step, then drops the link", () => {
    useWidgetEditorStore.getState().setQuery("  MATCH (x)\nRETURN x  ");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    written();
    fireEvent.click(restore()!);
    expect(useWidgetEditorStore.getState().query).toBe(
      "  MATCH (x)\nRETURN x  ",
    );
    expect(restore()).not.toBeInTheDocument();
  });

  it("keeps the note and Restore when the panel remounts (Style, then back to Data)", () => {
    useWidgetEditorStore.getState().setQuery("MATCH (x) RETURN x");
    const first = render(<QueryEditorPanel editorLanguage="cypher" />);
    written();
    first.unmount();
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(screen.getByTestId("describe-note")).toBeInTheDocument();
    fireEvent.click(restore()!);
    expect(useWidgetEditorStore.getState().query).toBe("MATCH (x) RETURN x");
  });

  it("restores what is in the editor when the answer lands, not what it held at Write", () => {
    useWidgetEditorStore.getState().setQuery("old");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    // Typed while the model worked, then the answer arrives through the
    // callback the row held when Write was pressed.
    act(() => useWidgetEditorStore.getState().setQuery("typed meanwhile"));
    act(() => firstOnWritten!("MATCH (n) RETURN n", []));
    fireEvent.click(restore()!);
    expect(useWidgetEditorStore.getState().query).toBe("typed meanwhile");
  });

  it("announces the note through a status region that was there before it", () => {
    render(<QueryEditorPanel editorLanguage="cypher" />);
    const region = screen.getByRole("status");
    expect(region).toBeEmptyDOMElement();
    written();
    expect(region).toContainElement(screen.getByTestId("describe-note"));
  });

  it("shows the note in the accent style", () => {
    render(<QueryEditorPanel editorLanguage="cypher" />);
    written();
    const cls = screen.getByTestId("describe-note").className;
    expect(cls).toContain("bg-accent");
    expect(cls).toContain("text-accent-foreground");
  });

  it("passes the chart type to the row", () => {
    useWidgetEditorStore.getState().markTypePicked();
    useWidgetEditorStore.getState().setChartType("pie");
    render(<QueryEditorPanel editorLanguage="cypher" />);
    expect(screen.getByTestId("describe-stub")).toHaveAttribute(
      "data-chart-type",
      "pie",
    );
  });
});

describe("QUERY_HINTS", () => {
  it("has hints for bar, line, pie, single-value, graph, map, table, json, form", () => {
    const expectedTypes = [
      "bar",
      "line",
      "pie",
      "single-value",
      "graph",
      "map",
      "table",
      "json",
      "form",
    ];
    for (const type of expectedTypes) {
      expect(
        QUERY_HINTS[type as keyof typeof QUERY_HINTS],
        `Missing hint for ${type}`,
      ).toBeDefined();
    }
  });

  // #2066: a hint shows on every connector, so it names the columns in words.
  // Examples are kept per language and added only for their own language.
  it("each hint describes the columns in words, with no query", () => {
    for (const [type, hint] of Object.entries(QUERY_HINTS)) {
      expect(hint, `Hint for ${type} quotes a query`).not.toMatch(QUERY_SYNTAX);
    }
  });
});
