/**
 * #1374 — editor maximize toggle.
 *
 * The modal body is a two-column grid (`minmax(0,1fr) minmax(0,1fr)`), so the
 * editor and the preview are side by side, not stacked. Maximizing therefore
 * has to collapse the grid to one column AND unmount the preview — chart/graph
 * renderers measure their container, and NVL's WebGL canvas does not survive a
 * 0-height mount, so `display:none` is not an option.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";
import type { WidgetTemplate } from "@/lib/db/schema";
import type { ConnectionListItem } from "@/hooks/use-connections";
import type {
  ChartTypeSelectProps,
  ConnectionSelectProps,
} from "../widget-editor/chart-type-selector";

vi.mock("next/dynamic", () => ({
  default: () => {
    const Stub = (props: Record<string, unknown>) => {
      // The editor's insert handle, as the modal reaches it (#1693).
      React.useImperativeHandle(props.ref as React.Ref<unknown>, () => ({
        insert: editorInsert,
      }));
      return (
        <div
          data-testid="query-editor"
          data-class-name={String(props.className ?? "")}
        >
          {props.toolbar as React.ReactNode}
          {props.running === true && typeof props.onStop === "function" && (
            <button type="button" onClick={props.onStop as () => void}>
              Stop
            </button>
          )}
        </div>
      );
    };
    Stub.displayName = "QueryEditorStub";
    return Stub;
  },
}));

/** The dismiss handlers the modal hands its Dialog and DialogContent (#1952).
 *  Radix closes on Escape and on the close button by calling the Dialog's
 *  `onOpenChange(false)`, so that one stands for both. */
const {
  dismiss,
  selector,
  browser,
  updateTemplate,
  seed,
  connectorList,
  preview,
  editorInsert,
  chatMock,
} = vi.hoisted(() => ({
  editorInsert: vi.fn(),
  /** The chat's request and the connection's terms (#2845). */
  chatMock: {
    ask: vi.fn(),
    summary: vi.fn(),
    ontology: undefined as unknown,
  },
  dismiss: {} as Record<string, ((e?: unknown) => void) | undefined>,
  /** The chart-type picker's props, as the user reaches them. */
  selector: {} as Partial<ChartTypeSelectProps & ConnectionSelectProps>,
  /** From Template's pick, as the user reaches it. */
  browser: {} as { onApply?: (t: WidgetTemplate) => void },
  /** Edit Template's save (#2076). */
  updateTemplate: vi.fn(),
  /** What Test Seed Query returns, and the options the preview is given (#2104). */
  seed: {} as {
    data?: unknown;
    previewOptions?: unknown;
    provider?: boolean;
    models?: { id: string; name: string }[];
    summaries?: boolean;
  },
  /** What useConnectors answers. One object, so `data` keeps its identity
   *  across renders as TanStack's does. */
  connectorList: { data: [] as unknown[] },
  /** What useQueryExecution answers for the Stop wiring (#2445). */
  preview: {
    isError: false,
    mutate: vi.fn(),
    /** Run-and-save through the real hook (#2847). */
    realAutoPreview: false,
    /** Each caller gets a run of its own: the preview's and the chat's. */
    live: false,
    isPending: false,
    isStopped: false,
    stop: vi.fn(),
  },
}));

vi.mock("@neoboard/components", async () => {
  const { FieldStub } = await import("@/__tests__/helpers/field-stub");
  const passthrough = ({ children }: React.PropsWithChildren) => (
    <>{children}</>
  );
  // As in Radix: the root always renders its children, and only the content
  // goes when it closes — so a sibling of the content outlives it (#2054).
  const OpenContext = React.createContext(false);
  return {
    Field: FieldStub,
    // The chat's model picker (#2854), as a native select.
    Select: ({
      value,
      onValueChange,
      children,
    }: React.PropsWithChildren<{
      value?: string;
      onValueChange?: (v: string) => void;
    }>) => (
      <select
        aria-label="Model"
        value={value}
        onChange={(e) => onValueChange?.(e.target.value)}
      >
        {children}
      </select>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: passthrough,
    SelectItem: ({
      value,
      children,
    }: React.PropsWithChildren<{ value: string }>) => (
      <option value={value}>{children}</option>
    ),
    ChoiceChips: ({
      options,
      onChange,
    }: {
      options: { value: string }[];
      onChange: (v: string) => void;
    }) => (
      <>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            data-testid={`chip-${o.value}`}
            onClick={() => onChange(o.value)}
          />
        ))}
      </>
    ),
    Dialog: ({
      open,
      onOpenChange,
      children,
    }: React.PropsWithChildren<{
      open: boolean;
      onOpenChange?: (open: boolean) => void;
    }>) => {
      dismiss.onOpenChange = onOpenChange as (e?: unknown) => void;
      return (
        <OpenContext.Provider value={open}>{children}</OpenContext.Provider>
      );
    },
    ConfirmDialog: ({
      open,
      onOpenChange,
      action,
      object,
      name,
      cancelText,
      onConfirm,
    }: {
      open: boolean;
      onOpenChange: (open: boolean) => void;
      action: string;
      object?: string;
      name?: string;
      cancelText: string;
      onConfirm: () => void;
    }) =>
      open ? (
        <div role="alertdialog" aria-label={`${action} ${name ?? ""}`.trim()}>
          <button type="button" onClick={() => onOpenChange(false)}>
            {cancelText}
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {object ? `${action} ${object}` : action}
          </button>
        </div>
      ) : null,
    DialogContent: ({
      children,
      className,
      onPointerDownOutside,
      onInteractOutside,
      onFocusOutside,
      onEscapeKeyDown,
      ...rest
    }: React.PropsWithChildren<{
      className?: string;
      onPointerDownOutside?: () => void;
      onInteractOutside?: () => void;
      onFocusOutside?: () => void;
      onEscapeKeyDown?: (e: KeyboardEvent) => void;
      "aria-describedby"?: string;
    }>) => {
      Object.assign(dismiss, {
        onPointerDownOutside,
        onInteractOutside,
        onFocusOutside,
        onEscapeKeyDown,
      });
      return React.useContext(OpenContext) ? (
        <div
          role="dialog"
          className={className}
          data-describedby-suppressed={String("aria-describedby" in rest)}
        >
          {children}
        </div>
      ) : null;
    },
    DialogHeader: ({ children }: React.PropsWithChildren) => (
      <div>{children}</div>
    ),
    DialogTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
    DialogDescription: ({ children }: React.PropsWithChildren) => (
      <p>{children}</p>
    ),
    DialogFooter: ({ children }: React.PropsWithChildren) => (
      <div data-testid="modal-footer">{children}</div>
    ),
    Button: ({
      children,
      ...props
    }: React.PropsWithChildren<Record<string, unknown>>) => (
      <button {...props}>{children}</button>
    ),
    LoadingButton: ({
      children,
      loading,
      loadingText,
      ...props
    }: React.PropsWithChildren<Record<string, unknown>>) => (
      <button {...props}>{loading ? String(loadingText) : children}</button>
    ),
    Input: (props: Record<string, unknown>) => <input {...props} />,
    Label: ({
      children,
      ...props
    }: React.PropsWithChildren<Record<string, unknown>>) => (
      <label {...props}>{children}</label>
    ),
    Switch: (props: Record<string, unknown>) => (
      <input type="checkbox" role="switch" {...props} />
    ),
    Alert: ({
      children,
      ...props
    }: React.PropsWithChildren<Record<string, unknown>>) => (
      <div role="alert" {...props}>
        {children}
      </div>
    ),
    AlertTitle: passthrough,
    AlertDescription: passthrough,
    Tooltip: passthrough,
    TooltipTrigger: passthrough,
    TooltipContent: passthrough,
    Popover: passthrough,
    PopoverTrigger: passthrough,
    PopoverContent: passthrough,
    DropdownMenu: passthrough,
    DropdownMenuTrigger: passthrough,
    DropdownMenuContent: passthrough,
    DropdownMenuItem: ({ children }: React.PropsWithChildren) => (
      <div>{children}</div>
    ),
    // The pane switch: a radio group, as the real one is.
    SegmentedControl: ({
      options,
      value,
      onValueChange,
      "aria-label": label,
    }: {
      options: { value: string; label: string }[];
      value: string;
      onValueChange: (v: string) => void;
      "aria-label"?: string;
    }) => (
      <div role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            onClick={() => onValueChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    ),
    // Every group is drawn, in one list: this test is about the modal's
    // composition, not the panel's sections.
    ChartSettingsPanel: ({
      groups,
      onSectionChange,
    }: {
      groups: { name: string; render: (search: string) => React.ReactNode }[];
      onSectionChange: (section: string) => void;
    }) => (
      <div data-testid="chart-settings">
        {["data", "style"].map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-label={id}
            onClick={() => onSectionChange(id)}
          />
        ))}
        {groups.map((g) => (
          <div key={g.name} data-group={g.name}>
            {g.render("")}
          </div>
        ))}
      </div>
    ),
    chartOptionGroups: () => [],
    // The Card group, reduced to what the modal hands it (#2394).
    cardOptionGroup: ({
      canTint,
      settings,
      onChange,
    }: {
      canTint: boolean;
      settings: Record<string, unknown>;
      onChange: (key: string, value: unknown) => void;
    }) => ({
      name: "Card",
      render: () => (
        <div data-testid="card-group" data-tint={String(canTint)}>
          <span data-testid="card-values">
            {JSON.stringify([settings.cardBackground, settings.description])}
          </span>
          <button onClick={() => onChange("cardBackground", "rose")}>
            pick rose
          </button>
          <button onClick={() => onChange("description", "About it")}>
            type text
          </button>
        </div>
      ),
    }),
    getChartOptions: () => [],
    OPTION_GROUPS: {},
    ColorScalePanel: () => <div />,
    // Per type, so a reset to another type's defaults shows (#2054).
    getDefaultChartSettings: (type: string) => ({ defaultsFor: type }),
  };
});

vi.mock("@/hooks/use-schema", () => ({
  useConnectionSchema: () => ({ isFetching: false, refreshSchema: vi.fn() }),
}));
vi.mock("@/stores/schema-store", () => ({ useSchemaStore: () => null }));
vi.mock("@/hooks/use-ontology", () => ({
  useEditorTerms: () => undefined,
  useOntology: () => ({ data: chatMock.ontology }),
}));
vi.mock("@/hooks/use-concepts", () => ({
  useConcepts: () => ({ data: undefined }),
}));
vi.mock("@/hooks/use-query-execution", async () => {
  const { useState } = await import("react");
  type Opts = { onSuccess: (r: unknown) => void; onError: (e: Error) => void };
  return {
    useQueryExecution: () => {
      const [run, setRun] = useState<{
        pending?: boolean;
        at?: number;
        data?: unknown;
      }>({});
      const shared = {
        mutate: preview.mutate,
        reset: vi.fn(),
        isPending: preview.isPending,
        isStopped: preview.isStopped,
        stop: preview.stop,
        isError: preview.isError,
        error: null,
        data: seed.data,
      };
      if (!preview.live) return shared;
      return {
        ...shared,
        // With callbacks it stays pending until they are called (the chat's
        // run); without, it lands at once, its row naming the query.
        mutate: (input: { query: string }, opts?: Opts) => {
          const data = opts ? undefined : { data: [{ ran: input.query }] };
          setRun({ pending: !!opts, at: Date.now(), data });
          if (!opts) return;
          preview.mutate(input, {
            ...opts,
            onSuccess: (r: unknown) => {
              setRun((now) => ({ ...now, pending: false }));
              opts.onSuccess(r);
            },
          });
        },
        isPending: !!run.pending,
        submittedAt: run.at,
        data: run.data,
      };
    },
  };
});
vi.mock("@/hooks/use-widget-templates", () => ({
  useWidgetTemplates: () => ({ data: [], isLoading: false }),
  useCreateWidgetTemplate: () => ({ mutateAsync: vi.fn() }),
  useUpdateWidgetTemplate: () => ({ mutateAsync: updateTemplate }),
}));
// The editor asks whether a provider is saved: none, unless a test says so.
vi.mock("@/hooks/use-generate-query", () => ({
  useDescribeAvailable: () => ({ data: seed.provider ?? false }),
  useOfferedModels: () => ({ data: seed.models ?? [], refetch: vi.fn() }),
  useSummariesAllowed: () => ({ data: seed.summaries }),
  askSummary: chatMock.summary,
  generateQuery: vi.fn(),
  askChart: chatMock.ask,
  tooLargeMessage: (n: number) => `${n.toLocaleString("en-US")} terms`,
  DescribeError: class extends Error {},
}));
vi.mock("@/hooks/use-connectors", () => ({
  useConnectors: () => connectorList,
}));
vi.mock("../widget-editor/use-auto-preview", async (orig) => {
  const real = await orig<typeof import("../widget-editor/use-auto-preview")>();
  return {
    useAutoPreview: (opts: Parameters<typeof real.useAutoPreview>[0]) =>
      // Fixed for a test's whole run, so the hook order holds.
      preview.realAutoPreview
        ? real.useAutoPreview(opts)
        : { handlePreview: vi.fn(), saveStatus: "idle" },
  };
});
// Heavy children stubbed — this test is about the modal's layout, not theirs.
vi.mock("../widget-editor/widget-preview-panel", () => ({
  WidgetPreviewPanel: ({
    isLabMode,
    seedPreviewOptions,
    stopped,
    onStopPreview,
    onRunPreview,
    stoppable,
    previewQuery,
    paneTabs,
  }: {
    onRunPreview?: () => void;
    stoppable?: boolean;
    previewQuery?: { data?: { data?: unknown } };
    paneTabs?: React.ReactNode;
    isLabMode?: boolean;
    seedPreviewOptions?: unknown;
    stopped?: boolean;
    onStopPreview?: () => void;
  }) => {
    seed.previewOptions = seedPreviewOptions;
    return (
      <div
        data-testid="widget-preview"
        data-lab-mode={String(isLabMode)}
        data-stopped={String(stopped)}
        data-stoppable={String(!!stoppable)}
        data-rows={JSON.stringify(previewQuery?.data?.data)}
      >
        {paneTabs}
        <button type="button" onClick={onRunPreview}>
          Run preview
        </button>
        <button type="button" onClick={onStopPreview}>
          Stop preview
        </button>
      </div>
    );
  },
}));
// The real tabs, a stub pane: this test is about when the pane shows (#1693).
vi.mock("../widget-editor/model-pane", async (orig) => ({
  ...(await orig<typeof import("../widget-editor/model-pane")>()),
  ModelPane: ({
    language,
    database,
    onInsert,
    onRun,
    tabs,
  }: {
    language: string;
    database: string;
    onInsert: (t: string) => void;
    onRun: () => void;
    tabs: React.ReactNode;
  }) => (
    <div
      data-testid="model-pane"
      data-language={language}
      data-database={database}
    >
      {tabs}
      <button type="button" onClick={onRun}>
        Run
      </button>
      <button type="button" onClick={() => onInsert("title")}>
        Insert title
      </button>
    </div>
  ),
}));
vi.mock("../widget-editor/chart-type-selector", () => ({
  getChartTypeMeta: (type: string) => ({ label: type, Icon: () => null }),
  ChartTypeSelect: (props: ChartTypeSelectProps) => {
    Object.assign(selector, props);
    return <div />;
  },
  ConnectionSelect: (props: ConnectionSelectProps) => {
    Object.assign(selector, props);
    return <div />;
  },
}));
vi.mock("../widget-editor/form-fields-editor", () => ({
  FormFieldsEditor: () => <div />,
}));
vi.mock("../widget-editor/parameter-config-section", () => ({
  ParameterConfigSection: ({
    isLabMode,
    connectionSlot,
  }: {
    isLabMode?: boolean;
    connectionSlot?: React.ReactNode;
  }) => (
    <div data-testid="param-config" data-lab-mode={String(isLabMode)}>
      {connectionSlot}
    </div>
  ),
}));
vi.mock("../widget-editor/styling-rules-editor", () => ({
  StylingRulesEditor: () => <div />,
}));
vi.mock("../widget-editor/database-selector", () => ({
  DatabaseSelector: ({ database }: { database?: string }) => (
    <div data-testid="database-selector" data-database={database} />
  ),
}));
vi.mock("../widget-editor/template-browser", () => ({
  TemplateBrowser: ({ onApply }: { onApply: (t: WidgetTemplate) => void }) => {
    browser.onApply = onApply;
    return <div />;
  },
}));
vi.mock("../widget-editor/caching-section", () => ({
  CachingSection: () => <div />,
}));
vi.mock("../widget-editor/interaction-section", () => ({
  InteractionSection: () => <div />,
}));
vi.mock("../widget-editor/rules-section", () => ({
  RulesSection: () => <div />,
}));
vi.mock("../widget-editor/write-mode-section", () => ({
  WriteModeSection: () => <div />,
}));
vi.mock("../widget-editor/after-submit-refresh", () => ({
  AfterSubmitRefresh: () => <div />,
}));
vi.mock("../widget-editor/lab-metadata-form", () => ({
  LabMetadataForm: () => <div />,
}));

const { WidgetEditorModal } = await import("../widget-editor-modal");

function renderModal() {
  return render(
    <WidgetEditorModal
      open
      onOpenChange={vi.fn()}
      mode="add"
      connections={[]}
      onSave={vi.fn()}
    />,
  );
}

function footerButtons() {
  return {
    cancel: screen.queryByRole("button", { name: "Cancel" }),
    save: screen.queryByRole("button", { name: "Add Widget" }),
  };
}

describe("WidgetEditorModal — editor maximize (#1374)", () => {
  beforeEach(() => {
    useWidgetEditorStore.getState().resetForAdd();
  });

  it("marks the widget title optional in its placeholder, in the header (#2217, #2388)", () => {
    renderModal();
    const title = screen.getByLabelText("Widget Title");
    expect(title).toHaveAttribute("placeholder", "Untitled widget (optional)");
  });

  // The dashboard's Cmd+S is off under the editor, and the browser's Save page
  // is not wanted either (#2790).
  it("swallows Cmd+S while open", () => {
    renderModal();
    const e = new KeyboardEvent("keydown", {
      key: "s",
      metaKey: true,
      cancelable: true,
    });
    document.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it("starts collapsed: preview mounted, query box capped at 320px", () => {
    renderModal();
    expect(screen.getByTestId("widget-preview")).toBeInTheDocument();
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-class-name",
      "[&_.cm-editor]:max-h-[320px]",
    );
  });

  it("unmounts the preview when maximized", async () => {
    const user = userEvent.setup();
    renderModal();

    await user.click(screen.getByRole("button", { name: /expand editor/i }));

    // Unmounted, not hidden — renderers must re-measure from scratch on the
    // way back rather than wake up at 0x0.
    expect(screen.queryByTestId("widget-preview")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("query-editor").getAttribute("data-class-name"),
    ).toContain("min-h-[50vh]");
  });

  it("hands the preview the hook's stopped state, and its stop (#2445)", async () => {
    const user = userEvent.setup();
    preview.isStopped = false;
    preview.stop.mockClear();
    const { rerender } = renderModal();
    expect(screen.getByTestId("widget-preview")).toHaveAttribute(
      "data-stopped",
      "false",
    );
    await user.click(screen.getByRole("button", { name: "Stop preview" }));
    expect(preview.stop).toHaveBeenCalledTimes(1);

    preview.isStopped = true;
    rerender(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="add"
        connections={[]}
        onSave={vi.fn()}
      />,
    );
    expect(screen.getByTestId("widget-preview")).toHaveAttribute(
      "data-stopped",
      "true",
    );
    preview.isStopped = false;
  });

  it("maximized, a running query offers Stop on the toolbar (#2445)", async () => {
    const user = userEvent.setup();
    preview.isPending = true;
    preview.stop.mockClear();
    try {
      renderModal();
      await user.click(screen.getByRole("button", { name: /expand editor/i }));
      await user.click(screen.getByRole("button", { name: "Stop" }));
      expect(preview.stop).toHaveBeenCalledTimes(1);
    } finally {
      preview.isPending = false;
    }
  });

  it("restores both panes when toggled back", async () => {
    const user = userEvent.setup();
    renderModal();

    await user.click(screen.getByRole("button", { name: /expand editor/i }));
    await user.click(screen.getByRole("button", { name: /collapse editor/i }));

    expect(screen.getByTestId("widget-preview")).toBeInTheDocument();
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-class-name",
      "[&_.cm-editor]:max-h-[320px]",
    );
  });

  it("un-maximizes when switching to a chart type that has no query editor", async () => {
    // The toggle lives in the query editor's header, and that header is not
    // rendered for parameter-select / markdown / iframe widgets. Leaving the
    // layout maximized would strand the user: no preview, one column, and no
    // control anywhere to get back.
    const user = userEvent.setup();
    renderModal();
    await user.click(screen.getByRole("button", { name: /expand editor/i }));
    expect(screen.queryByTestId("widget-preview")).not.toBeInTheDocument();

    useWidgetEditorStore.getState().setChartType("markdown");

    expect(await screen.findByTestId("widget-preview")).toBeInTheDocument();
  });

  it("keeps the footer actions rendered in both states (#1041)", async () => {
    const user = userEvent.setup();
    renderModal();

    expect(footerButtons().cancel).toBeInTheDocument();
    expect(footerButtons().save).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /expand editor/i }));

    expect(footerButtons().cancel).toBeInTheDocument();
    expect(footerButtons().save).toBeInTheDocument();
    // The footer must stay a sibling of the scrollable body, not inside it.
    const footer = screen.getByTestId("modal-footer");
    const body = screen.getByTestId("chart-settings").parentElement;
    expect(body!.contains(footer)).toBe(false);
  });
});

describe("WidgetEditorModal — the model beside the query (#1693)", () => {
  beforeEach(() => {
    useWidgetEditorStore.getState().resetForAdd();
    editorInsert.mockClear();
  });
  afterEach(() => {
    connectorList.data = [];
  });

  /** Opening the editor resets the store, so the connection is chosen after. */
  function renderWithConnection() {
    connectorList.data = [{ type: "acme", queryLanguage: "cypher" }];
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="add"
        connections={[
          {
            id: "c1",
            name: "Acme",
            type: "acme",
            visibility: "private",
            isOwner: true,
            createdAt: "",
            updatedAt: "",
          } as ConnectionListItem,
        ]}
        onSave={vi.fn()}
      />,
    );
    act(() => useWidgetEditorStore.getState().setConnectionId("c1"));
  }

  it("swaps the preview for the model, and Run brings the preview back", async () => {
    const user = userEvent.setup();
    renderWithConnection();
    await user.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.getByTestId("model-pane")).toBeInTheDocument();
    expect(screen.queryByTestId("widget-preview")).not.toBeInTheDocument();
    // The query editor is neither covered nor resized.
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-class-name",
      "[&_.cm-editor]:max-h-[320px]",
    );
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(screen.getByTestId("widget-preview")).toBeInTheDocument();
    expect(screen.queryByTestId("model-pane")).not.toBeInTheDocument();
  });

  it("the Preview tab brings the preview back, and Model returns", async () => {
    const user = userEvent.setup();
    renderWithConnection();
    await user.click(screen.getByRole("button", { name: "Model" }));
    await user.click(screen.getByRole("radio", { name: "Preview" }));
    expect(screen.getByTestId("widget-preview")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Model" }));
    expect(screen.getByTestId("model-pane")).toBeInTheDocument();
  });

  it("hands the model the query editor's language", async () => {
    const user = userEvent.setup();
    renderWithConnection();
    await user.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.getByTestId("model-pane")).toHaveAttribute(
      "data-language",
      "cypher",
    );
  });

  it("wires a name picked in the model to the query editor's insert", async () => {
    const user = userEvent.setup();
    renderWithConnection();
    await user.click(screen.getByRole("button", { name: "Model" }));
    await user.click(screen.getByRole("button", { name: "Insert title" }));
    expect(editorInsert).toHaveBeenCalledExactlyOnceWith("title");
  });

  it("leaving Data returns the pane to Preview, and coming back finds it there", async () => {
    const user = userEvent.setup();
    renderWithConnection();
    await user.click(screen.getByRole("button", { name: "Model" }));
    await user.click(screen.getByRole("tab", { name: "style" }));
    expect(screen.getByTestId("widget-preview")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Model" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "data" }));
    expect(screen.getByTestId("widget-preview")).toBeInTheDocument();
    expect(screen.queryByTestId("model-pane")).not.toBeInTheDocument();
  });

  it("maximized, the Model button restores the split and opens the model", async () => {
    const user = userEvent.setup();
    renderWithConnection();
    await user.click(screen.getByRole("button", { name: /expand editor/i }));
    expect(screen.queryByTestId("widget-preview")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.getByTestId("model-pane")).toBeInTheDocument();
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-class-name",
      "[&_.cm-editor]:max-h-[320px]",
    );
  });

  it("offers no Model tab until a connection is chosen", () => {
    renderModal();
    expect(screen.queryByRole("radio", { name: "Model" })).toBeNull();
  });
});

// #1824: a selector lists its options from its saved database, so the editor
// shows that database, where it can be seen and set back to Default.
describe("WidgetEditorModal — a parameter selector's database (#1824)", () => {
  function renderSelector(parameterType: string) {
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="edit"
        widget={{
          id: "w-select",
          chartType: "parameter-select",
          connectionId: "c1",
          database: "sales",
          query: "",
          settings: {
            chartOptions: {
              parameterName: "db",
              parameterType,
              seedQuery: "SELECT 1",
            },
          },
        }}
        connections={[
          {
            id: "c1",
            name: "PostgreSQL",
            type: "postgresql",
            allowPerCardDb: true,
            visibility: "private",
            isOwner: true,
            displayAddress: null,
            widgetCount: 0,
            createdAt: "",
            updatedAt: "",
          },
        ]}
        onSave={vi.fn()}
      />,
    );
  }

  it("shows the database an option list is saved on", () => {
    renderSelector("select");
    expect(screen.getByTestId("database-selector")).toHaveAttribute(
      "data-database",
      "sales",
    );
  });

  it("shows no database for a selector without an option list", () => {
    renderSelector("text");
    expect(screen.queryByTestId("database-selector")).not.toBeInTheDocument();
  });
});

describe("WidgetEditorModal — a stored database on a connection with per-card databases off (#2665)", () => {
  afterEach(() => {
    seed.provider = undefined;
    connectorList.data = [];
  });

  it("is no override: the chat stays usable and the Model gets no database", async () => {
    seed.provider = true;
    connectorList.data = [{ type: "postgresql", queryLanguage: "sql" }];
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="edit"
        widget={{
          id: "w-off",
          chartType: "table",
          connectionId: "c1",
          database: "sales",
          query: "SELECT 1",
        }}
        connections={[
          {
            id: "c1",
            name: "PostgreSQL",
            type: "postgresql",
            allowPerCardDb: false,
            visibility: "private",
            isOwner: true,
            displayAddress: null,
            widgetCount: 0,
            createdAt: "",
            updatedAt: "",
          },
        ]}
        onSave={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("textbox", { name: "Ask for a chart" }),
    ).toBeEnabled();
    await userEvent.click(screen.getByRole("radio", { name: "Write query" }));
    await userEvent.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.getByTestId("model-pane")).toHaveAttribute(
      "data-database",
      "",
    );
  });
});

// #1951: the Widget Library has no dashboard, and the parameter store still
// holds the last one's values, so neither the Test Seed Query check nor the
// preview may bind a cascade parent there.
describe("WidgetEditorModal — no dashboard in the Widget Library (#1951)", () => {
  it.each([
    ["lab-create", "true"],
    ["add", "false"],
  ] as const)(
    "in %s mode tells the selector editor isLabMode=%s",
    (mode, lab) => {
      render(
        <WidgetEditorModal
          open
          onOpenChange={vi.fn()}
          mode={mode}
          connections={[]}
          onSave={vi.fn()}
        />,
      );
      act(() =>
        useWidgetEditorStore.getState().setChartType("parameter-select"),
      );
      expect(screen.getByTestId("param-config")).toHaveAttribute(
        "data-lab-mode",
        lab,
      );
      expect(screen.getByTestId("widget-preview")).toHaveAttribute(
        "data-lab-mode",
        lab,
      );
    },
  );
});

// #1952: the editor closed on any interaction outside it, and focus leaving
// counts — the card menu hands focus back to its trigger as it closes, so Edit
// Widget opened an editor that dismissed itself at once. The E2E test in
// widgets.spec.ts shows the behaviour; this pins which handler does it.
describe("WidgetEditorModal — what dismisses it (#1952)", () => {
  it("closes on a pointer-down outside it (#404), and not on focus leaving", () => {
    const onOpenChange = vi.fn();
    render(
      <WidgetEditorModal
        open
        onOpenChange={onOpenChange}
        mode="add"
        connections={[]}
        onSave={vi.fn()}
      />,
    );

    expect(dismiss.onInteractOutside).toBeUndefined();
    expect(dismiss.onFocusOutside).toBeUndefined();
    dismiss.onPointerDownOutside?.();
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });
});

// #2054: Escape, a click outside, the close button and Cancel dropped every
// edit without asking. With something changed since the editor opened they
// ask first; with nothing changed they close at once, as before.
describe("WidgetEditorModal — asks before dropping unsaved edits (#2054)", () => {
  const CONFIRM = "Discard your changes";

  beforeEach(() => {
    useWidgetEditorStore.getState().resetForAdd();
  });

  /** The editor takes what it opened with once opening has settled. */
  async function settle() {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }

  async function openEditor(
    props: Partial<React.ComponentProps<typeof WidgetEditorModal>> = {},
  ) {
    const onOpenChange = vi.fn();
    render(
      <WidgetEditorModal
        open
        onOpenChange={onOpenChange}
        mode="add"
        connections={[]}
        onSave={vi.fn()}
        {...props}
      />,
    );
    await settle();
    return onOpenChange;
  }

  const closePaths = [
    [
      "Escape or the close button",
      async () => act(() => dismiss.onOpenChange?.(false)),
    ],
    [
      "a pointer-down outside",
      async () => act(() => dismiss.onPointerDownOutside?.()),
    ],
    [
      "Cancel",
      () => userEvent.click(screen.getByRole("button", { name: "Cancel" })),
    ],
  ] as const;

  it.each(closePaths)(
    "an unchanged editor closes at once on %s",
    async (_path, close) => {
      const onOpenChange = await openEditor();
      await close();
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    },
  );

  it.each(closePaths)(
    "with a changed query, %s asks first and keeps the editor open",
    async (_path, close) => {
      const onOpenChange = await openEditor();
      act(() => useWidgetEditorStore.getState().setQuery("MATCH (n) RETURN n"));
      await close();
      expect(
        screen.getByRole("alertdialog", { name: CONFIRM }),
      ).toBeInTheDocument();
      expect(onOpenChange).not.toHaveBeenCalled();
    },
  );

  it("Discard closes the editor", async () => {
    const onOpenChange = await openEditor();
    act(() => useWidgetEditorStore.getState().setQuery("MATCH (n) RETURN n"));
    await act(async () => dismiss.onOpenChange?.(false));

    await userEvent.click(
      screen.getByRole("button", { name: "Discard changes" }),
    );

    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("Keep editing returns to the editor with the edits intact", async () => {
    const onOpenChange = await openEditor();
    act(() => useWidgetEditorStore.getState().setQuery("MATCH (n) RETURN n"));
    await act(async () => dismiss.onOpenChange?.(false));

    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(useWidgetEditorStore.getState().query).toBe("MATCH (n) RETURN n");
  });

  it("an Edit Widget left as it opened closes without asking", async () => {
    const onOpenChange = await openEditor({
      mode: "edit",
      widget: {
        id: "w-2054",
        chartType: "table",
        connectionId: "c1",
        query: "MATCH (m:Movie) RETURN m.title AS title",
        settings: { title: "Movies", chartOptions: { pageSize: 20 } },
      },
    });
    await act(async () => dismiss.onOpenChange?.(false));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("the chart-options reset that opening runs is not an edit", async () => {
    // The last editor left a bar chart in the store; Create Template opens on
    // a table, and puts a table's default options in on the way.
    useWidgetEditorStore.getState().setChartType("bar");
    const onOpenChange = await openEditor({ mode: "lab-create" });
    await act(async () => dismiss.onOpenChange?.(false));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("an edit to the click-action rules counts, and Keep editing keeps it", async () => {
    const onOpenChange = await openEditor();
    act(() => {
      const s = useWidgetEditorStore.getState();
      s.setActionRules([
        {
          id: "r1",
          type: "set-parameter",
          parameterMapping: { parameterName: "movie", sourceField: "title" },
        },
      ]);
    });
    await act(async () => dismiss.onOpenChange?.(false));
    expect(
      screen.getByRole("alertdialog", { name: CONFIRM }),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(useWidgetEditorStore.getState().actionRules).toHaveLength(1);
  });

  // Radix hears Escape on the document before an inner widget does, so an
  // open suggestion list (CreatableCombobox: the rules step's Parameter Name,
  // a styling or transform value) lost the key to the editor. The E2E in
  // widgets.spec.ts shows it end to end; this pins who keeps the key.
  it.each([
    ["an open suggestion list keeps it", "combobox", "true", true],
    ["a closed combobox passes it on", "combobox", "false", false],
    ["an expanded accordion header passes it on", "button", "true", false],
  ] as const)("Escape from %s", async (_what, role, expanded, kept) => {
    await openEditor();
    const el = document.createElement(role === "combobox" ? "input" : "button");
    el.setAttribute("role", role);
    el.setAttribute("aria-expanded", expanded);
    document.body.appendChild(el);
    el.addEventListener("keydown", (e) => dismiss.onEscapeKeyDown?.(e));
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });

    el.dispatchEvent(escape);

    expect(escape.defaultPrevented).toBe(kept);
    el.remove();
  });

  it("a save that closes the editor takes the confirmation with it", async () => {
    const props = {
      onOpenChange: vi.fn(),
      mode: "add" as const,
      connections: [],
      onSave: vi.fn(),
    };
    const { rerender } = render(<WidgetEditorModal open {...props} />);
    await settle();
    act(() => {
      useWidgetEditorStore.getState().setConnectionId("c1");
      useWidgetEditorStore.getState().setQuery("MATCH (n) RETURN n");
    });
    await act(async () => dismiss.onOpenChange?.(false));
    expect(
      screen.getByRole("alertdialog", { name: CONFIRM }),
    ).toBeInTheDocument();

    // Run-and-save's shortcut, or a save already under way, still lands.
    await userEvent.click(screen.getByRole("button", { name: "Add Widget" }));
    expect(props.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    rerender(<WidgetEditorModal open={false} {...props} />);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    rerender(<WidgetEditorModal open {...props} />);
    await settle();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("Keep editing hands focus back to where it was", async () => {
    await openEditor();
    const expand = screen.getByRole("button", { name: /expand editor/i });
    act(() => {
      useWidgetEditorStore.getState().setQuery("MATCH (n) RETURN n");
      expand.focus();
    });
    await act(async () => dismiss.onOpenChange?.(false));

    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));

    await waitFor(() => expect(expand).toHaveFocus());
  });
});

// #2076: Edit Template loaded the chart type, query, title and chart options
// alone, and the chart-type effect then put the options back to the type's
// defaults whenever the store's last chart type was another one; its save
// wrote all of that over the template. Use in Dashboard dropped the styling
// rules and click action too (transforms were part of #2076; #2423 removed them).
describe("WidgetEditorModal — a template opens as it was saved (#2076)", () => {
  const SETTINGS = {
    title: "Sales by region",
    chartOptions: { saved: true, orientation: "horizontal" },
    stylingConfig: {
      enabled: true,
      rules: [{ id: "s1", operator: ">", value: 10, color: "#dc2626" }],
    },
    clickAction: {
      type: "set-parameter",
      rules: [
        {
          id: "r1",
          type: "set-parameter",
          parameterMapping: { parameterName: "region", sourceField: "label" },
        },
      ],
    },
    conditionalFormatting: {
      colorScales: [
        { column: "value", minColor: "#ffffff", maxColor: "#000000" },
      ],
    },
    // Not built by the lab's save, and kept by it all the same.
    enableCache: false,
  };
  const TEMPLATE: WidgetTemplate = {
    id: "t-2076",
    name: "Regional sales",
    description: "Sales per region",
    tags: ["sales"],
    chartType: "bar",
    connectorType: null,
    connectionId: null,
    query: "RETURN 'north' AS label, 2 AS value",
    params: null,
    settings: SETTINGS,
    previewImageUrl: null,
    createdBy: "u1",
    tenantId: "default",
    createdAt: null,
    updatedAt: null,
  };

  function connection(id: string, type: string): ConnectionListItem {
    return {
      id,
      name: id,
      type,
      visibility: "private",
      isOwner: true,
      createdAt: "",
      updatedAt: "",
    } as ConnectionListItem;
  }

  async function settle() {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }

  /** As the Widget Library does: mounted closed, then opened. */
  async function openEditor(
    props: Partial<React.ComponentProps<typeof WidgetEditorModal>> = {},
  ) {
    const all = {
      onOpenChange: vi.fn(),
      mode: "lab-edit" as const,
      template: TEMPLATE,
      connections: [],
      onSave: vi.fn(),
      ...props,
    };
    const { rerender } = render(<WidgetEditorModal {...all} open={false} />);
    rerender(<WidgetEditorModal {...all} open />);
    await settle();
    return all.onOpenChange;
  }

  function expectTemplateLoaded() {
    const s = useWidgetEditorStore.getState();
    expect(s.chartType).toBe("bar");
    expect(s.chartOptions).toEqual(SETTINGS.chartOptions);
    expect(s.stylingEnabled).toBe(true);
    expect(s.stylingRules).toEqual(SETTINGS.stylingConfig.rules);
    expect(s.clickActionEnabled).toBe(true);
    expect(s.actionRules).toEqual(SETTINGS.clickAction.rules);
    expect(s.colorScales).toEqual(SETTINGS.conditionalFormatting.colorScales);
  }

  beforeEach(() => {
    // A fresh Widget Library page: the store is on a table.
    useWidgetEditorStore.getState().resetForAdd();
    updateTemplate.mockReset();
  });

  it("Edit Template keeps its chart options while the store is on another chart type", async () => {
    expect(useWidgetEditorStore.getState().chartType).toBe("table");
    await openEditor();
    expect(useWidgetEditorStore.getState().chartOptions).toEqual(
      SETTINGS.chartOptions,
    );
  });

  it("Edit Template opens with its styling rules, click action and color scales", async () => {
    await openEditor();
    expectTemplateLoaded();
    const s = useWidgetEditorStore.getState();
    expect(s.labName).toBe("Regional sales");
    expect(s.labDescription).toBe("Sales per region");
    expect(s.labTagsInput).toBe("sales");
    expect(s.templateId).toBeUndefined();
  });

  it("an untouched Edit Template saves back the settings it opened with", async () => {
    await openEditor();
    await userEvent.click(
      screen.getByRole("button", { name: "Save Template" }),
    );
    expect(updateTemplate).toHaveBeenCalledOnce();
    const [payload] = updateTemplate.mock.calls[0];
    expect(payload).toMatchObject({ id: "t-2076", chartType: "bar" });
    // Plus the two defaults it read in for the keys the template lacked.
    expect(payload.settings).toEqual({
      ...SETTINGS,
      cacheTtlMinutes: 5,
    });
  });

  it("an untouched Edit Template keeps a click action whose rules navigate to a page", async () => {
    // The Widget Library has no dashboard, so no pages to check the rule against.
    const clickAction = {
      type: "set-parameter",
      rules: [
        ...SETTINGS.clickAction.rules,
        { id: "r2", type: "navigate-to-page", targetPageId: "page-2" },
      ],
    };
    await openEditor({
      template: { ...TEMPLATE, settings: { ...SETTINGS, clickAction } },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Save Template" }),
    );
    expect(updateTemplate.mock.calls[0][0].settings.clickAction).toEqual(
      clickAction,
    );
  });

  it("Edit Template saves the caching toggle the user changed", async () => {
    await openEditor({
      template: {
        ...TEMPLATE,
        settings: { ...SETTINGS, enableCache: false },
      },
    });
    act(() => {
      const s = useWidgetEditorStore.getState();
      s.setEnableCache(true);
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Save Template" }),
    );
    expect(updateTemplate.mock.calls[0][0].settings).toMatchObject({
      enableCache: true,
    });
  });

  it("an unchanged Edit Template closes without the discard question (#2054)", async () => {
    const onOpenChange = await openEditor();
    await act(async () => dismiss.onOpenChange?.(false));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it.each([
    ["add", {}],
    [
      "edit",
      {
        // On the store's chart type, so opening changes none.
        widget: {
          id: "w-2076",
          chartType: "table",
          connectionId: "c1",
          query: "RETURN 1",
          settings: { chartOptions: { pageSize: 20 } },
        },
      },
    ],
    ["lab-edit", {}],
    ["lab-create", {}],
  ] as const)(
    "in %s mode a chart-type change resets the options to the new type's defaults",
    async (mode, props) => {
      await openEditor({ mode, ...props });
      act(() => selector.onChartTypeChange?.("line"));
      expect(useWidgetEditorStore.getState().chartOptions).toEqual({
        defaultsFor: "line",
      });
    },
  );

  it("Use in Dashboard applies the template's styling rules, click action and color scales", async () => {
    await openEditor({
      mode: "add",
      template: undefined,
      initialTemplate: TEMPLATE,
    });
    await settle();
    expectTemplateLoaded();
    expect(useWidgetEditorStore.getState().templateId).toBe("t-2076");
  });

  // #2085: the template, fetched after opening, read as the user's edit.
  // A connection picked while the template is in flight survives the
  // template, so it is an edit too.
  const store = () => useWidgetEditorStore.getState();
  it.each([
    ["closes at once", false, undefined, undefined],
    [
      "asks first after a query change",
      true,
      undefined,
      () => store().setQuery("x"),
    ],
    [
      "asks first after an earlier connection pick",
      true,
      () => store().setConnectionId("c1"),
      undefined,
    ],
  ])(
    "Use in Dashboard with a template that arrives after opening %s",
    async (_what, edited, editBefore, editAfter) => {
      const all = {
        onOpenChange: vi.fn(),
        mode: "add" as const,
        connections: [],
        onSave: vi.fn(),
      };
      const { rerender } = render(<WidgetEditorModal {...all} open />);
      await settle();
      if (editBefore) act(editBefore);
      rerender(<WidgetEditorModal {...all} open initialTemplate={TEMPLATE} />);
      await settle();
      if (editAfter) act(editAfter);
      await act(async () => dismiss.onOpenChange?.(false));
      expect(screen.queryByRole("alertdialog") !== null).toBe(edited);
      expect(all.onOpenChange).toHaveBeenCalledTimes(edited ? 0 : 1);
    },
  );

  it.each([
    ["the template's own connection", "", { connectionId: "c2" }, "c2"],
    ["one of the template's connector", "", { connectorType: "beta" }, "c2"],
    ["the connection already chosen", "c1", { connectionId: "c2" }, "c1"],
    ["none without a match", "", { connectionId: "gone" }, ""],
  ] as const)(
    "From Template loads the whole template and runs on %s",
    async (_what, chosen, binding, expected) => {
      const updatedAt = new Date("2026-09-01T00:00:00Z");
      await openEditor({
        mode: "add",
        template: undefined,
        connections: [connection("c1", "alpha"), connection("c2", "beta")],
      });
      act(() => {
        const s = useWidgetEditorStore.getState();
        if (chosen) s.setConnectionId(chosen);
        s.setDialogStep("templates");
      });
      act(() => browser.onApply?.({ ...TEMPLATE, ...binding, updatedAt }));
      expectTemplateLoaded();
      const s = useWidgetEditorStore.getState();
      expect(s.connectionId).toBe(expected);
      expect(s.dialogStep).toBe("main");
      expect(s.templateId).toBe("t-2076");
      expect(s.templateSyncedAt).toBe(String(updatedAt));
    },
  );
});

// #2104: the preview maps seed rows as the dashboard selector does, so a
// label column that comes first is still the label.
describe("WidgetEditorModal — Test Seed Query preview (#2104)", () => {
  afterEach(() => {
    seed.data = undefined;
  });

  it("previews the label column when it comes before the value", () => {
    seed.data = { data: [{ label: "Heat", value: 7 }] };
    useWidgetEditorStore.getState().resetForAdd();
    useWidgetEditorStore.getState().setChartType("parameter-select");
    renderModal();
    expect(seed.previewOptions).toEqual([
      { value: "7", label: "Heat", rawValue: 7 },
    ]);
  });
});

// #2068: the modal finds the selected connection's descriptor in useConnectors
// by type. That lookup is what carries supportsWrite to the picker and to the
// connection switch, so it is tested here and not only in the helper.
describe("WidgetEditorModal — the Form widget needs a connection that can write (#2068)", () => {
  const connections = [
    { id: "c-rw", type: "rw" },
    { id: "c-ro", type: "ro" },
  ].map(
    ({ id, type }) =>
      ({
        id,
        name: id,
        type,
        visibility: "private",
        isOwner: true,
        createdAt: "",
        updatedAt: "",
      }) as ConnectionListItem,
  );

  beforeEach(() => {
    useWidgetEditorStore.getState().resetForAdd();
    connectorList.data = [
      { type: "rw", supportsWrite: true },
      { type: "ro", supportsWrite: false },
    ];
  });
  afterEach(() => {
    connectorList.data = [];
  });

  function editWidget(chartType: string, connectionId: string) {
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="edit"
        widget={{
          id: "w-2068",
          chartType,
          connectionId,
          query: "",
          settings: {},
        }}
        connections={connections}
        onSave={vi.fn()}
      />,
    );
  }

  it.each([
    ["c-rw", true],
    ["c-ro", false],
  ])("the picker on %s offers Form: %s", (connectionId, offered) => {
    editWidget("table", connectionId);
    expect(selector.compatibleChartTypes?.includes("form")).toBe(offered);
  });

  // #2137: an existing form on a connection that can't write is flagged.
  it.each([
    ["c-rw", false],
    ["c-ro", true],
  ])(
    "editing a form on %s warns it is incompatible: %s",
    (connectionId, warns) => {
      editWidget("form", connectionId);
      expect(screen.queryByText(/Incompatible connection/) !== null).toBe(
        warns,
      );
    },
  );

  it("moving a form to a connection that cannot write falls back to Table", () => {
    editWidget("form", "c-rw");
    expect(useWidgetEditorStore.getState().chartType).toBe("form");
    act(() => selector.onConnectionChange?.("c-ro"));
    expect(useWidgetEditorStore.getState().chartType).toBe("table");
  });
});

// #2223: a description that only restates the title is noise; none renders, and
// none is wired, for the modes whose title already says it.
describe("WidgetEditorModal — descriptions (#2223)", () => {
  it.each([
    ["add", true],
    ["edit", false],
    ["lab-edit", false],
    ["lab-create", false],
  ] as const)("in %s mode a description renders: %s", (mode, described) => {
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode={mode}
        connections={[]}
        onSave={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(screen.queryByText(/Choose a widget type/) !== null).toBe(described);
    expect(
      screen.queryByText(/Change this|Build a reusable/),
    ).not.toBeInTheDocument();
    expect(dialog).toHaveAttribute(
      "data-describedby-suppressed",
      String(!described),
    );
  });
});

// #2388: each widget kind gets the groups its sections are made of.
describe("WidgetEditorModal — which groups each widget gets (#2388)", () => {
  function groupsOf(
    chartType: string,
    mode: "add" | "lab-create" = "add",
    canWrite = false,
  ) {
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode={mode}
        connections={[]}
        onSave={vi.fn()}
        canWrite={canWrite}
      />,
    );
    act(() => useWidgetEditorStore.getState().setChartType(chartType));
    return Array.from(document.querySelectorAll("[data-group]")).map(
      (el) => el.getAttribute("data-group") ?? "",
    );
  }

  it.each([
    [
      "bar",
      ["Query", "Rules", "Caching", "Interaction"],
      ["Transform", "Fields", "Filter", "After submit", "Write mode"],
    ],
    ["markdown", [], ["Query", "Transform", "Caching", "Interaction", "Rules"]],
    [
      "form",
      ["Query", "Fields", "After submit"],
      ["Transform", "Caching", "Interaction", "Rules", "Filter"],
    ],
    [
      "parameter-select",
      ["Filter"],
      [
        "Connection",
        "Query",
        "Transform",
        "Caching",
        "Interaction",
        "After submit",
      ],
    ],
  ])("%s", (chartType, has, hasNot) => {
    const groups = groupsOf(chartType);
    for (const name of has) expect(groups, name).toContain(name);
    for (const name of hasNot) expect(groups, name).not.toContain(name);
  });

  it("the Widget Library puts the template fields in Data, and no write mode", () => {
    const groups = groupsOf("bar", "lab-create", true);
    expect(groups).toEqual(expect.arrayContaining(["Template", "Query"]));
    expect(groups).not.toContain("Write mode");
  });

  it("write mode is behind canWrite", () => {
    expect(groupsOf("bar", "add", false)).not.toContain("Write mode");
  });

  it("write mode shows for a user who can write", () => {
    expect(groupsOf("bar", "add", true)).toContain("Write mode");
  });
});

describe("WidgetEditorModal — the Card group (#2394)", () => {
  function open(chartType: string) {
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="add"
        connections={[]}
        onSave={vi.fn()}
      />,
    );
    act(() => useWidgetEditorStore.getState().setChartType(chartType));
  }

  it.each([
    ["table", "true"],
    ["markdown", "true"],
    ["parameter-select", "true"],
    ["bar", "false"],
    ["iframe", "false"],
  ])("%s: the Background row is offered: %s", (chartType, tint) => {
    open(chartType);
    expect(screen.getByTestId("card-group")).toHaveAttribute("data-tint", tint);
  });

  it("writes the background and description to the editor, beside the title", async () => {
    open("table");
    await userEvent.click(screen.getByRole("button", { name: "pick rose" }));
    await userEvent.click(screen.getByRole("button", { name: "type text" }));
    const s = useWidgetEditorStore.getState();
    expect(s.cardBackground).toBe("rose");
    expect(s.description).toBe("About it");
    expect(s.chartOptions).not.toHaveProperty("cardBackground");
    expect(screen.getByTestId("card-values")).toHaveTextContent(
      '["rose","About it"]',
    );
  });
});

describe("WidgetEditorModal — the type follows the result (#2847)", () => {
  const connections = [
    { id: "c1", name: "Store", type: "neo4j" },
  ] as ConnectionListItem[];
  const ONE_NUMBER = [{ movies: 38 }];
  const BY_NAME = [
    { genre: "Drama", count: 3 },
    { genre: "Comedy", count: 1 },
  ];
  const state = () => useWidgetEditorStore.getState();
  const onSave = vi.fn();

  function modal() {
    return (
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="add"
        connections={connections}
        onSave={onSave}
      />
    );
  }
  function open(query = "q") {
    const view = render(modal());
    act(() => useWidgetEditorStore.setState({ connectionId: "c1", query }));
    return {
      result(rows: unknown) {
        seed.data = { data: rows };
        view.rerender(modal());
      },
    };
  }

  afterEach(() => {
    seed.data = undefined;
    preview.isError = false;
    preview.realAutoPreview = false;
    preview.mutate.mockReset();
    onSave.mockClear();
  });

  it("keeps click action and styling for a type that can take them again", () => {
    const view = open();
    view.result(BY_NAME);
    act(() =>
      useWidgetEditorStore.setState({
        clickActionEnabled: true,
        stylingEnabled: true,
      }),
    );

    view.result(ONE_NUMBER);
    expect(state().chartType).toBe("single-value");
    view.result(BY_NAME);

    expect(state().chartType).toBe("bar");
    expect(state().clickActionEnabled).toBe(true);
    expect(state().stylingEnabled).toBe(true);
    expect(state().typeNotPicked).toBe(true);
  });

  it.each<[string, () => void]>([
    ["in the row", () => fireEvent.click(screen.getByTestId("chip-bar"))],
    ["in the selector", () => act(() => selector.onChartTypeChange?.("bar"))],
  ])("picking the fitted type %s stops the following", (_where, pick) => {
    const view = open();
    view.result(BY_NAME);
    act(() =>
      useWidgetEditorStore.setState({ chartOptions: { showValues: true } }),
    );

    pick();
    view.result(ONE_NUMBER);

    expect(state().chartType).toBe("bar");
    expect(state().chartOptions).toEqual({ showValues: true });
  });

  it("follows a result that landed while the editor was empty", () => {
    const view = open("");
    view.result(ONE_NUMBER);
    expect(state().chartType).toBe("bar");

    act(() => useWidgetEditorStore.setState({ query: "q" }));

    expect(state().chartType).toBe("single-value");
  });

  it("offers no row after a failed run", () => {
    const view = open();
    view.result(ONE_NUMBER);
    expect(screen.getByTestId("chip-single-value")).toBeInTheDocument();

    preview.isError = true;
    view.result(ONE_NUMBER);

    expect(screen.queryByTestId("chip-single-value")).not.toBeInTheDocument();
  });

  it("run-and-save saves the type its own result fits", () => {
    preview.realAutoPreview = true;
    preview.mutate.mockImplementation(
      (_input, opts?: { onSuccess?: (r: unknown) => void }) =>
        opts?.onSuccess?.({ data: ONE_NUMBER }),
    );
    open();

    fireEvent.keyDown(document, {
      key: "Enter",
      metaKey: true,
      shiftKey: true,
    });

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ chartType: "single-value" }),
    );
  });
});

// #2845: what the editor shows of the chat, and why the box is off.
describe("WidgetEditorModal — the chat (#2845)", () => {
  afterEach(() => {
    seed.provider = undefined;
  });
  const open = (widget: Record<string, unknown>, allowPerCardDb = false) =>
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="edit"
        widget={
          {
            id: "w-chat",
            chartType: "table",
            connectionId: "c1",
            query: "SELECT 1",
            ...widget,
          } as never
        }
        connections={[
          {
            id: "c1",
            name: "PostgreSQL",
            type: "postgresql",
            allowPerCardDb,
            visibility: "private",
            isOwner: true,
            displayAddress: null,
            widgetCount: 0,
            createdAt: "",
            updatedAt: "",
          },
        ]}
        onSave={vi.fn()}
      />,
    );
  const box = () => screen.queryByRole("textbox", { name: "Ask for a chart" });

  it("shows nothing of it with no provider saved", () => {
    open({});
    expect(box()).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Ask AI" })).toBeNull();
  });

  it.each([
    [
      "the widget runs on another database",
      { database: "sales" },
      true,
      /this widget runs on “sales”\. Clear Database to ask/,
    ],
    [
      "the chart type is not written yet",
      { chartType: "gantt" },
      false,
      /cannot write a query for this chart type \(gantt[^)]*\) yet/i,
    ],
    [
      "no connection is chosen",
      { connectionId: "" },
      false,
      /Choose a connection first\./,
    ],
  ])("turns the box off and says why when %s", (_when, widget, perDb, why) => {
    seed.provider = true;
    open(widget, perDb);
    expect(box()).toBeDisabled();
    expect(screen.getByTestId("ask-ai").textContent ?? "").toMatch(why);
  });

  it("has no chat on a form", () => {
    seed.provider = true;
    open({ chartType: "form" });
    expect(box()).not.toBeInTheDocument();
  });
});

// #2845 review F10: what the modal wires between the chat and the editor.
describe("WidgetEditorModal — the chat's wiring (#2845)", () => {
  const ROWS = [
    { year: 1999, count: 3 },
    { year: 2003, count: 1 },
  ];
  const ANSWER = { chart: "bar", query: "AI QUERY", says: "S.", terms: [] };
  const editor = () => useWidgetEditorStore.getState();

  beforeEach(() => {
    editor().resetForAdd();
    seed.provider = true;
    preview.realAutoPreview = true;
    preview.mutate.mockReset();
    preview.mutate.mockImplementation((_input, opts) =>
      opts?.onSuccess?.({ data: ROWS }),
    );
    chatMock.ask.mockReset();
    chatMock.ask.mockResolvedValue(ANSWER);
  });
  afterEach(() => {
    seed.provider = undefined;
    seed.data = undefined;
    seed.models = undefined;
    preview.realAutoPreview = false;
    preview.live = false;
    chatMock.ontology = undefined;
  });

  const open = (layout?: unknown) =>
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="edit"
        layout={layout as never}
        widget={
          {
            id: "w-chat",
            chartType: "table",
            connectionId: "c1",
            query: "SELECT 1",
          } as never
        }
        connections={[
          {
            id: "c1",
            name: "PostgreSQL",
            type: "postgresql",
            allowPerCardDb: false,
            visibility: "private",
            isOwner: true,
            displayAddress: null,
            widgetCount: 0,
            createdAt: "",
            updatedAt: "",
          },
        ]}
        onSave={vi.fn()}
      />,
    );
  const box = () => screen.getByRole("textbox", { name: "Ask for a chart" });
  async function ask(words = "movies") {
    fireEvent.change(box(), { target: { value: words } });
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter" });
    });
  }
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  it("hands the ticked models to the chat, and asks with the one picked (#2854)", async () => {
    seed.models = [
      { id: "m-a", name: "Model A" },
      { id: "m-b", name: "Model B" },
    ];
    // The one this browser remembers, not the first ticked.
    localStorage.setItem("neoboard-ai-model", "m-b");
    const user = userEvent.setup();
    open();
    const picker = screen.getByRole("combobox", { name: "Model" });
    expect(picker).toHaveValue("m-b");
    await user.selectOptions(picker, "m-a");
    expect(picker).toHaveValue("m-a");
    await user.type(
      screen.getByRole("textbox", { name: "Ask for a chart" }),
      "movies{Enter}",
    );
    expect(chatMock.ask.mock.calls[0][0].model).toBe("m-a");
    localStorage.clear();
  });

  it("puts a refused query in the editor and switches to it", async () => {
    preview.mutate.mockImplementation((_input, opts) =>
      opts?.onError?.(new Error("bad")),
    );
    open();
    await ask();
    click("Edit this query");
    expect(editor()).toMatchObject({ query: "AI QUERY", askView: "write" });
  });

  it("keeps hand edits when Edit this query is pressed again", async () => {
    open();
    await ask();
    click("Query");
    click("Edit this query");
    act(() => editor().setQuery("AI QUERY LIMIT 5 -- by hand"));
    fireEvent.click(screen.getByRole("radio", { name: "Ask AI" }));
    click("Query");
    click("Edit this query");
    expect(editor()).toMatchObject({
      query: "AI QUERY LIMIT 5 -- by hand",
      askView: "write",
    });
  });

  it("restores the previous query and runs it", async () => {
    open();
    await ask();
    expect(editor().query).toBe("AI QUERY");
    preview.mutate.mockClear();
    await act(async () => click("Restore previous query"));
    expect(editor()).toMatchObject({ query: "SELECT 1", chartType: "table" });
    // The chat's row cap, as the answer it replaces ran (#2845).
    expect(preview.mutate.mock.calls.at(-1)?.[0]).toMatchObject({
      query: "SELECT 1",
      rowLimit: 1_000,
    });
    expect(screen.getByText("Previous query restored.")).toBeTruthy();
  });

  it("restores the earlier answer's type, not the best fit for its rows", async () => {
    // What the restored query's run returns.
    seed.data = { data: ROWS };
    open();
    act(() => useWidgetEditorStore.setState({ typeNotPicked: true }));
    await ask();
    chatMock.ask.mockResolvedValue({
      ...ANSWER,
      chart: "line",
      query: "SECOND QUERY",
    });
    await ask("as a line");
    expect(editor().chartType).toBe("line");
    await act(async () => {
      fireEvent.click(
        screen
          .getAllByRole("button", { name: "Restore previous query" })
          .at(-1)!,
      );
    });
    expect(editor()).toMatchObject({ query: "AI QUERY", chartType: "bar" });
    // The last reply's "Drawn as" stands only for its own query.
    expect(screen.queryByTestId("chip-bar")).toBeNull();
  });

  it("keeps the type the answer was given while its query stands", async () => {
    open();
    act(() => useWidgetEditorStore.setState({ typeNotPicked: true }));
    await ask();
    // The years would make it a line; the chat answered bar.
    expect(editor().chartType).toBe("bar");
  });

  it("offers Fits this result on Write query only", () => {
    seed.data = { data: ROWS };
    open();
    expect(screen.queryByTestId("chip-bar")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Write query" }));
    expect(screen.getByTestId("chip-bar")).toBeInTheDocument();
  });

  it("switches to Write query with the name picked in the Model", () => {
    open();
    fireEvent.click(screen.getByRole("radio", { name: "Model" }));
    click("Insert title");
    expect(editor()).toMatchObject({
      query: "SELECT 1 title",
      askView: "write",
    });
  });

  it("turns the box off for a Model too large, before any question", () => {
    chatMock.ontology = { terms: [], tooLargeTerms: 1234 };
    open();
    expect(box()).toBeDisabled();
    expect(screen.getByTestId("ask-ai").textContent).toContain("1,234 terms");
    expect(chatMock.ask).not.toHaveBeenCalled();
  });

  const panel = () => screen.getByTestId("widget-preview");

  // R4: an unchanged query run by hand while the chat's own run is out.
  it("shows the applied answer's rows over a run started after its own", async () => {
    preview.live = true;
    let land: (r: unknown) => void = () => {};
    preview.mutate.mockImplementation((_input, opts) => {
      land = opts.onSuccess;
    });
    open();
    await ask();
    await act(() => new Promise((r) => setTimeout(r, 5)));
    fireEvent.click(screen.getByRole("radio", { name: "Write query" }));
    click("Run preview");
    expect(panel().dataset.rows).toBe('[{"ran":"SELECT 1"}]');
    await act(() => new Promise((r) => setTimeout(r, 5)));
    act(() => land({ data: ROWS }));
    expect(editor().query).toBe("AI QUERY");
    expect(panel().dataset.rows).toBe(JSON.stringify(ROWS));
  });

  // R3: only the chat's query is running.
  it("offers Stop on the preview for the chat's run, which stops the chat", async () => {
    preview.live = true;
    preview.mutate.mockImplementation(() => {});
    preview.stop.mockClear();
    open();
    await ask();
    fireEvent.click(screen.getByRole("radio", { name: "Write query" }));
    await vi.waitFor(() => expect(panel().dataset.stoppable).toBe("true"));
    click("Stop preview");
    expect(preview.stop).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Ask AI" }));
    expect(screen.getByText("Stopped.")).toBeTruthy();
  });

  it("sends the names selectors and click actions set", async () => {
    open({
      version: 2,
      pages: [
        {
          id: "p",
          title: "p",
          gridLayout: [],
          widgets: [
            {
              id: "a",
              chartType: "parameter-select",
              settings: {
                chartOptions: {
                  parameterName: "when",
                  parameterType: "date-range",
                },
              },
            },
            {
              id: "b",
              chartType: "bar",
              settings: {
                clickAction: {
                  parameterMapping: { parameterName: "clicked" },
                },
              },
            },
          ],
        },
      ],
    });
    await ask();
    expect(chatMock.ask.mock.calls[0][0].filters).toEqual([
      "when_from",
      "when_to",
      "clicked",
    ]);
  });
});

describe("WidgetEditorModal — what the Summarise button is wired to (#2852)", () => {
  const OFF =
    "Summaries are off. An admin can turn them on in Settings → AI provider.";
  const button = () => screen.queryByRole("button", { name: "Summarise" });

  beforeEach(() => {
    useWidgetEditorStore.getState().resetForAdd();
    seed.provider = true;
    seed.summaries = true;
    preview.realAutoPreview = true;
    preview.mutate.mockReset();
    preview.mutate.mockImplementation((_input, opts) =>
      opts?.onSuccess?.({ data: [{ year: 1999, count: 3 }] }),
    );
    chatMock.ask.mockReset();
    chatMock.ask.mockResolvedValue({
      chart: "bar",
      query: "AI QUERY",
      says: "S.",
      terms: [],
    });
    chatMock.summary.mockReset();
    chatMock.summary.mockReturnValue(new Promise(() => {}));
  });
  afterEach(() => {
    seed.provider = undefined;
    seed.summaries = undefined;
    preview.realAutoPreview = false;
  });

  const open = (database?: string) =>
    render(
      <WidgetEditorModal
        open
        onOpenChange={vi.fn()}
        mode="edit"
        widget={
          {
            id: "w-sum",
            chartType: "table",
            connectionId: "c1",
            query: "SELECT 1",
            ...(database && { database }),
          } as never
        }
        connections={[
          {
            id: "c1",
            name: "PostgreSQL",
            type: "postgresql",
            allowPerCardDb: true,
            visibility: "private",
            isOwner: true,
            displayAddress: null,
            widgetCount: 0,
            createdAt: "",
            updatedAt: "",
          },
        ]}
        onSave={vi.fn()}
      />,
    );
  async function ask() {
    const box = screen.getByRole("textbox", { name: "Ask for a chart" });
    fireEvent.change(box, { target: { value: "movies" } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
  }
  /** A drawn reply for the query the editor holds, without asking for one. */
  const seedDrawn = () =>
    act(() =>
      useWidgetEditorStore.setState({
        chat: [
          {
            id: 1,
            words: "movies",
            reply: {
              kind: "drawn",
              chart: "table",
              query: useWidgetEditorStore.getState().query,
              says: "S.",
              terms: [],
              rows: 1,
              truncated: false,
            },
          },
        ],
      }),
    );

  it("asks for the reply's summary on a press", async () => {
    open();
    await ask();
    fireEvent.click(button()!);
    expect(chatMock.summary.mock.calls[0][0]).toMatchObject({
      query: "AI QUERY",
    });
  });

  it("withdraws it once the editor holds another query", async () => {
    open();
    await ask();
    expect(button()).not.toBeNull();
    act(() => useWidgetEditorStore.getState().setQuery("edited"));
    expect(button()).toBeNull();
  });

  it.each([
    ["the connection's default database", undefined, true],
    ["a database of the widget's own", "sales", false],
  ])("offers it on %s: %s %s", (_, database, offered) => {
    open(database);
    seedDrawn();
    expect(button() !== null).toBe(offered);
  });

  it.each([true, false])(
    "shows neither button nor line with no provider (switch %s)",
    (summaries) => {
      seed.provider = false;
      seed.summaries = summaries;
      open();
      seedDrawn();
      expect(button()).toBeNull();
      expect(screen.queryByText(OFF, { exact: true })).toBeNull();
    },
  );
});
