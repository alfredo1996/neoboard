import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The popover editor pulls every chart plugin; these tests do not open it.
vi.mock("@/components/filter-selector-editor", () => ({
  filterSelectorEditor: () => undefined,
}));
import {
  render,
  screen,
  fireEvent,
  within,
  waitFor,
  act,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useWidgetQuery } from "@/hooks/use-widget-query";
import userEvent from "@testing-library/user-event";
import React from "react";
import { useDashboardStore } from "@/stores/dashboard-store";
import { ownSavedVersions } from "@/hooks/use-dashboards";
import { useParameterStore } from "@/stores/parameter-store";
import { scrollToWidgetWhenReady } from "@/lib/widget/scroll-to-widget";
import type { ConfirmDialogProps } from "@neoboard/components";
import { useCloseAutoFocus } from "@/__tests__/helpers/dialog-mocks";

/* ---------- probes ---------- */

/**
 * Counts DashboardContainer unmounts. Incremented in the effect CLEANUP, so a
 * remount is unambiguous: a re-render never runs cleanup, a remount always
 * does. This is the #1370 invariant — toggling edit mode must not tear the
 * widget tree down.
 */
let unmountCount = 0;
let nextInstanceId = 0;

interface ProbeActions {
  onRemoveWidget?: (id: string) => void;
  onEditWidget?: (w: unknown) => void;
  onDuplicateWidget?: (id: string) => void;
  onLayoutChange?: (g: unknown[]) => void;
  onWidgetSettingsChange?: (id: string, s: Record<string, unknown>) => void;
  onNavigateToPage?: (pageId: string, widgetId?: string) => void;
  onSyncWidget?: (w: unknown) => void;
  onDetachWidget?: (id: string) => void;
}

vi.mock("@/components/dashboard-container", () => ({
  DashboardContainer: ({
    editable,
    refetchInterval,
    actions,
    page,
    canExpandGraph,
  }: {
    canExpandGraph?: (connectionId: string) => boolean;
    editable?: boolean;
    refetchInterval?: number | false;
    actions?: ProbeActions;
    page: { widgets: { id: string }[] };
  }) => {
    const [instance] = React.useState(() => ++nextInstanceId);
    React.useEffect(() => {
      return () => {
        unmountCount += 1;
      };
    }, []);
    const w = page.widgets[0] ?? { id: "" };
    return (
      <div
        data-testid="dashboard-container"
        data-instance={String(instance)}
        data-widget={w.id}
        data-editable={String(!!editable)}
        data-refetch-interval={String(refetchInterval)}
        data-can-expand={String(canExpandGraph?.("c1"))}
      >
        {/* Action probes — the workspace owns these handlers, so they are only
            reachable through the container's `actions` prop. */}
        <button
          data-testid="act-edit"
          onClick={() => actions?.onEditWidget?.(w)}
        />
        <button
          data-testid="act-remove"
          onClick={() => actions?.onRemoveWidget?.(w.id)}
        />
        <button
          data-testid="act-duplicate"
          onClick={() => actions?.onDuplicateWidget?.(w.id)}
        />
        <button
          data-testid="act-navigate"
          onClick={() => actions?.onNavigateToPage?.("p3", "w3")}
        />
        <button
          data-testid="act-navigate-unknown"
          onClick={() => actions?.onNavigateToPage?.("nope")}
        />
        <button
          data-testid="act-sync"
          onClick={() => actions?.onSyncWidget?.(w)}
        />
        <button
          data-testid="act-detach"
          onClick={() => actions?.onDetachWidget?.(w.id)}
        />
        <button
          data-testid="act-settings"
          onClick={() =>
            actions?.onWidgetSettingsChange?.(w.id, { title: "Tweaked" })
          }
        />
        <button
          data-testid="act-layout"
          onClick={() =>
            actions?.onLayoutChange?.([{ i: w.id, x: 2, y: 2, w: 4, h: 3 }])
          }
        />
      </div>
    );
  },
}));

vi.mock("@/lib/widget/scroll-to-widget", () => ({
  scrollToWidgetWhenReady: vi.fn(),
  scrollAndHighlight: vi.fn(),
}));

/* ---------- mocks ---------- */

const mockPush = vi.fn();
const mockReplace = vi.fn();
let searchParams = new URLSearchParams();
let pathname = "/d1";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => searchParams,
  usePathname: () => pathname,
  useParams: () => ({ id: "d1" }),
}));

const mockUseSession = vi.fn();
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

const mockUseDashboard = vi.fn();
const mockMutateAsync = vi.fn().mockResolvedValue({});
const mockToast = vi.fn();
const mockUpdateMutate = vi.fn();
let mockSavePending = false;
vi.mock("@/hooks/use-dashboards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-dashboards")>()),
  useDashboard: () => mockUseDashboard(),
  useUpdateDashboard: () => ({
    mutate: mockUpdateMutate,
    mutateAsync: mockMutateAsync,
    isPending: mockSavePending,
  }),
}));

const mockUseConnections = vi.fn();
vi.mock("@/hooks/use-connections", () => ({
  useConnections: (...args: unknown[]) => mockUseConnections(...args),
}));

const mockUseWidgetTemplates = vi.fn();
vi.mock("@/hooks/use-widget-templates", () => ({
  useWidgetTemplates: (...args: unknown[]) => mockUseWidgetTemplates(...args),
}));

// A real QueryClient, shared with the probes below, so the workspace reads and
// writes the same cache a mounted card's `useWidgetQuery` fills (#1809).
const testQueryClient = vi.hoisted(() => ({
  current: undefined as import("@tanstack/react-query").QueryClient | undefined,
}));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  testQueryClient.current = new actual.QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return { ...actual, useQueryClient: () => testQueryClient.current! };
});

vi.mock("@/components/widget-editor-modal", () => ({
  WidgetEditorModal: ({
    open,
    onOpenChange,
    onCloseAutoFocus,
    initialPreviewData,
    widget,
    onSave,
    onSaveAsTemplate,
    initialTemplate,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCloseAutoFocus?: () => void;
    initialPreviewData?: { data: unknown };
    widget?: unknown;
    onSave?: (w: unknown) => void;
    onSaveAsTemplate?: (w: unknown) => void;
    initialTemplate?: { id: string };
  }) => {
    useCloseAutoFocus(onCloseAutoFocus, open);
    return open ? (
      <div
        data-testid="widget-editor-modal"
        data-template={initialTemplate?.id ?? "none"}
        data-preview={
          initialPreviewData ? JSON.stringify(initialPreviewData.data) : "none"
        }
      >
        <button data-testid="editor-save" onClick={() => onSave?.(widget)} />
        <button
          data-testid="editor-save-as-template"
          onClick={() => onSaveAsTemplate?.(widget)}
        />
        <button
          data-testid="editor-cancel"
          onClick={() => onOpenChange(false)}
        />
      </div>
    ) : null;
  },
}));

vi.mock("@/components/dashboard-assign-panel", () => ({
  DashboardAssignPanel: ({
    onTogglePublic,
  }: {
    onTogglePublic?: (v: boolean) => void;
  }) => (
    <div data-testid="assign-panel">
      <button
        data-testid="toggle-public"
        onClick={() => onTogglePublic?.(true)}
      />
    </div>
  ),
}));

vi.mock("@/components/save-template-dialog", () => ({
  SaveTemplateDialog: ({
    connectorType,
    onOpenChange,
    onCloseAutoFocus,
  }: {
    connectorType?: string;
    onOpenChange: (open: boolean) => void;
    onCloseAutoFocus?: () => void;
  }) => {
    useCloseAutoFocus(onCloseAutoFocus);
    return (
      <div
        data-testid="save-template-dialog"
        data-connector-type={connectorType ?? "none"}
      >
        <button
          data-testid="template-cancel"
          onClick={() => onOpenChange(false)}
        />
      </div>
    );
  },
}));

vi.mock("@/components/filter-bar", () => ({
  FilterBar: () => <div data-testid="filter-bar" />,
}));

vi.mock("@/components/page-tabs", () => ({
  PageTabs: ({
    pages,
    activeIndex,
    editable,
    onSelect,
    onAdd,
    onRemove,
    onRename,
    onReorder,
  }: {
    pages: { id: string; title: string }[];
    activeIndex: number;
    editable?: boolean;
    onSelect: (index: number) => void;
    onAdd?: () => void;
    onRemove?: (i: number) => void;
    onRename?: (i: number, title: string) => void;
    onReorder?: (from: number, to: number) => void;
  }) => (
    <div data-testid="page-tabs" data-editable={String(!!editable)}>
      {pages.map((p, i) => (
        <button
          key={p.id}
          role="tab"
          aria-selected={i === activeIndex}
          data-testid="page-tab"
          onClick={() => onSelect(i)}
        >
          {p.title}
        </button>
      ))}
      <button data-testid="tab-add" onClick={() => onAdd?.()} />
      <button data-testid="tab-remove" onClick={() => onRemove?.(1)} />
      <button
        data-testid="tab-rename"
        onClick={() => onRename?.(0, "Renamed")}
      />
      <button data-testid="tab-reorder" onClick={() => onReorder?.(0, 2)} />
    </div>
  ),
}));

vi.mock("@neoboard/components", () => {
  const passthrough = [
    "Skeleton",
    "Alert",
    "AlertDescription",
    "Sheet",
    "SheetContent",
    "SheetDescription",
    "Label",
    "Select",
    "SelectContent",
    "SelectItem",
    "SelectTrigger",
    "SelectValue",
    "SheetHeader",
    "SheetTitle",
    "SheetTrigger",
    "DropdownMenu",
    "DropdownMenuContent",
    "DropdownMenuLabel",
    "DropdownMenuRadioItem",
    "DropdownMenuSeparator",
    "DropdownMenuTrigger",
    "FieldError",
  ];
  const buttons = ["Button", "LoadingButton"];

  const pass = (name: string) => {
    const C = ({ children }: { children?: React.ReactNode }) => (
      <div data-slot={name}>{children}</div>
    );
    C.displayName = name;
    return C;
  };
  const btn = (name: string) => {
    const C = ({
      children,
      onClick,
      disabled,
      title,
      variant,
      ...rest
    }: {
      children?: React.ReactNode;
      onClick?: () => void;
      disabled?: boolean;
      title?: string;
      variant?: string;
      [key: string]: unknown;
    }) => (
      <button
        data-slot={name}
        data-variant={variant ?? "primary"}
        onClick={onClick}
        disabled={disabled}
        title={title}
        aria-label={rest["aria-label"] as string | undefined}
        data-testid={rest["data-testid"] as string | undefined}
      >
        {children}
      </button>
    );
    C.displayName = name;
    return C;
  };

  return {
    ...Object.fromEntries(passthrough.map((n) => [n, pass(n)])),
    ...Object.fromEntries(buttons.map((n) => [n, btn(n)])),
    Input: ({
      value,
      onChange,
      ...rest
    }: {
      value?: string;
      onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
      [key: string]: unknown;
    }) => (
      <input
        value={value}
        onChange={onChange}
        data-testid={rest["data-testid"] as string | undefined}
      />
    ),
    EmptyState: ({
      title,
      description,
      action,
    }: {
      title?: string;
      description?: string;
      action?: React.ReactNode;
    }) => (
      <div data-slot="EmptyState">
        <h2>{title}</h2>
        <p>{description}</p>
        {action}
      </div>
    ),
    TimeAgo: () => <span>just now</span>,
    // Radix wires onValueChange through context; expose it as two buttons so
    // the interval handler's "off" and numeric branches are reachable.
    DropdownMenuRadioGroup: ({
      children,
      onValueChange,
    }: {
      children?: React.ReactNode;
      onValueChange?: (v: string) => void;
    }) => (
      <div data-slot="DropdownMenuRadioGroup">
        <button data-testid="pick-off" onClick={() => onValueChange?.("off")} />
        <button data-testid="pick-60" onClick={() => onValueChange?.("60")} />
        {children}
      </div>
    ),
    ConfirmDialog: ({
      open,
      action,
      cancelText,
      onCancel,
      onOpenChange,
      onConfirm,
      returnFocusTo,
    }: ConfirmDialogProps) => {
      useCloseAutoFocus(() => returnFocusTo?.focus(), open);
      return open ? (
        <div role="dialog">
          {action}
          <button onClick={() => onConfirm()}>{action}</button>
          <button
            onClick={() => {
              onCancel?.();
              onOpenChange(false);
            }}
          >
            {cancelText}
          </button>
        </div>
      ) : null;
    },
    focusedMenuTrigger: () => menuTrigger,
    useToast: () => ({ toast: mockToast, dismiss: vi.fn() }),
    cn: (...classes: unknown[]) => classes.filter(Boolean).join(" "),
  };
});

/* ---------- import under test ---------- */

import { DashboardWorkspace } from "../dashboard-workspace";
import { NavigationGuardProvider } from "../navigation-guard";

// What `focusedMenuTrigger()` finds: the widget card's menu button.
const menuTrigger = document.body.appendChild(document.createElement("button"));

/* ---------- fixtures ---------- */

function makeDashboard(pageCount = 3, role = "owner") {
  return {
    id: "d1",
    name: "Sales",
    role,
    version: 1,
    updatedAt: new Date("2026-01-01").toISOString(),
    updatedByName: "Alice",
    isPublic: false,
    layoutJson: {
      version: 2 as const,
      pages: Array.from({ length: pageCount }, (_, i) => ({
        id: `p${i + 1}`,
        title: `Page ${i + 1}`,
        widgets: [
          {
            id: `w${i + 1}`,
            chartType: "bar",
            connectionId: "c1",
            query: "SELECT 1",
            settings: {},
          },
        ],
        gridLayout: [{ i: `w${i + 1}`, x: 0, y: 0, w: 4, h: 3 }],
      })),
    },
  };
}

/** A dashboard whose only widget needs no connection — markdown (#1900). */
function makeContentOnlyDashboard() {
  const d = makeDashboard(1);
  d.layoutJson.pages[0].widgets[0] = {
    id: "w1",
    chartType: "markdown",
    connectionId: "",
    query: "",
    settings: { content: "# Notes" },
  };
  return d;
}

/** A stable dashboard object, as a real query cache would hand back. */
let dashboard = makeDashboard();

// jsdom has no scrollIntoView (#2623).
const scrollSpy = vi.fn();

beforeEach(() => {
  scrollSpy.mockClear();
  Element.prototype.scrollIntoView = scrollSpy;
  unmountCount = 0;
  nextInstanceId = 0;
  searchParams = new URLSearchParams();
  pathname = "/d1";
  dashboard = makeDashboard();
  // Both stores are module singletons, and the workspace persists parameters
  // to localStorage on unmount then restores them on the next mount — clear
  // all four or values bleed into the next case.
  sessionStorage.clear();
  localStorage.clear();
  useDashboardStore.getState().reset();
  // clearAll re-seeds the defaults of the previous case, so drop them first.
  useParameterStore.getState().setDefaultSeeds([]);
  useParameterStore.getState().clearAll();
  testQueryClient.current!.clear();
  ownSavedVersions.clear();
  vi.clearAllMocks();
  mockUseDashboard.mockImplementation(() => ({
    data: dashboard,
    isLoading: false,
    isFetching: false,
  }));
  mockUseSession.mockReturnValue({
    data: { user: { role: "admin", canWrite: true } },
  });
  mockUseConnections.mockReturnValue({ data: [] });
  mockUseWidgetTemplates.mockReturnValue({ data: [] });
});

/* ---------- tests ---------- */

describe("DashboardWorkspace", () => {
  // ── #1370: no remount across the mode toggle ────────────────────────
  it("does not unmount the widget tree when edit mode is toggled on", () => {
    const { rerender } = render(
      <DashboardWorkspace id="d1" editMode={false} />,
    );

    const before = screen
      .getByTestId("dashboard-container")
      .getAttribute("data-instance");
    expect(before).toBeTruthy();
    expect(unmountCount).toBe(0);

    pathname = "/d1/edit";
    rerender(<DashboardWorkspace id="d1" editMode={true} />);

    // Same probe instance ⇒ same React element, never torn down.
    expect(
      screen.getByTestId("dashboard-container").getAttribute("data-instance"),
    ).toBe(before);
    expect(unmountCount).toBe(0);
    // The mode still reached the tree as a plain prop.
    expect(
      screen.getByTestId("dashboard-container").getAttribute("data-editable"),
    ).toBe("true");
  });

  it("does not unmount the widget tree when edit mode is toggled off", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);

    const before = screen
      .getByTestId("dashboard-container")
      .getAttribute("data-instance");
    expect(unmountCount).toBe(0);

    pathname = "/d1";
    rerender(<DashboardWorkspace id="d1" editMode={false} />);

    expect(
      screen.getByTestId("dashboard-container").getAttribute("data-instance"),
    ).toBe(before);
    expect(unmountCount).toBe(0);
    expect(
      screen.getByTestId("dashboard-container").getAttribute("data-editable"),
    ).toBe("false");
  });

  // ── #1371: the active page survives the toggle ──────────────────────
  it("keeps the active page when entering and leaving edit mode", () => {
    const { rerender } = render(
      <DashboardWorkspace id="d1" editMode={false} />,
    );

    useDashboardStore.getState().setActivePage(2);
    rerender(<DashboardWorkspace id="d1" editMode={false} />);
    expect(screen.getAllByRole("tab")[2]).toHaveAttribute(
      "aria-selected",
      "true",
    );

    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    expect(useDashboardStore.getState().activePageIndex).toBe(2);
    expect(screen.getAllByRole("tab")[2]).toHaveAttribute(
      "aria-selected",
      "true",
    );

    rerender(<DashboardWorkspace id="d1" editMode={false} />);
    expect(useDashboardStore.getState().activePageIndex).toBe(2);
    expect(screen.getAllByRole("tab")[2]).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("initialises the active page from ?page= on first load", () => {
    searchParams = new URLSearchParams("page=1");
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(useDashboardStore.getState().activePageIndex).toBe(1);
  });

  it("clamps a negative ?page= to the first page", () => {
    searchParams = new URLSearchParams("page=-1");
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(useDashboardStore.getState().activePageIndex).toBe(0);
  });

  it("clamps a non-numeric ?page= to the first page", () => {
    searchParams = new URLSearchParams("page=abc");
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(useDashboardStore.getState().activePageIndex).toBe(0);
  });

  // ── #1371 residual: a refetch must not reset the page ───────────────
  it("keeps the active page when the dashboard query refetches", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);

    useDashboardStore.getState().setActivePage(2);
    // A refetch hands back a fresh object at the same version — as
    // useUpdateDashboard's invalidation does right after a save.
    dashboard = makeDashboard();
    rerender(<DashboardWorkspace id="d1" editMode={true} />);

    expect(useDashboardStore.getState().activePageIndex).toBe(2);
  });

  it("reloads the layout when the server version changes", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);

    const bumped = makeDashboard();
    bumped.version = 2;
    bumped.layoutJson.pages[0].title = "Renamed";
    dashboard = bumped;
    rerender(<DashboardWorkspace id="d1" editMode={true} />);

    expect(useDashboardStore.getState().layout.pages[0].title).toBe("Renamed");
  });

  it("does not discard unsaved edits when the dashboard refetches", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);

    useDashboardStore.getState().renamePage(0, "My unsaved title");
    expect(useDashboardStore.getState().hasUnsavedChanges()).toBe(true);

    const bumped = makeDashboard();
    bumped.version = 2;
    dashboard = bumped;
    rerender(<DashboardWorkspace id="d1" editMode={true} />);

    expect(useDashboardStore.getState().layout.pages[0].title).toBe(
      "My unsaved title",
    );
  });

  it("reloads the server copy after the store is emptied (Back, Leave)", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);

    useDashboardStore.getState().renamePage(0, "Unsaved");
    // Another user's save lands while dirty: skipped, savedLayout goes stale.
    const bumped = makeDashboard();
    bumped.version = 2;
    bumped.layoutJson.pages[0].title = "Server v2";
    dashboard = bumped;
    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    // Leave empties the store.
    act(() => useDashboardStore.getState().reset());

    expect(useDashboardStore.getState().layout.pages[0].title).toBe(
      "Server v2",
    );
  });

  it("a Back, Leave keeps the page the user was editing (#2325)", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    act(() => useDashboardStore.getState().setActivePage(2));
    act(() => useDashboardStore.getState().renamePage(2, "Unsaved"));
    act(() => useDashboardStore.getState().reset());
    expect(useDashboardStore.getState().activePageIndex).toBe(2);
  });

  // ── mode-specific chrome ────────────────────────────────────────────
  it("renders edit chrome in edit mode", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    expect(screen.getByText("Add Widget")).toBeInTheDocument();
    expect(screen.getByText("Save")).toBeInTheDocument();
    expect(
      screen
        .getByRole("navigation", { name: "breadcrumb" })
        .querySelector('[aria-current="page"]'),
    ).toHaveTextContent("Editing");
    expect(screen.getByRole("heading", { name: "Sales" })).toBeInTheDocument();
    expect(screen.queryByText("Edit")).toBeNull();
    expect(screen.getByTestId("page-tabs")).toHaveAttribute(
      "data-editable",
      "true",
    );
  });

  // #1900: a markdown or iframe widget has no connection, so its template has
  // no connector type. It used to be given a hardcoded one purely so this
  // dialog would open — which then offered the template back on that one
  // connector only.
  it("opens the template dialog for a content-only widget, with no connector type", () => {
    dashboard = makeContentOnlyDashboard();
    render(<DashboardWorkspace id="d1" editMode={true} />);

    fireEvent.click(screen.getByTestId("act-edit"));
    fireEvent.click(screen.getByTestId("editor-save-as-template"));

    expect(screen.getByTestId("save-template-dialog")).toHaveAttribute(
      "data-connector-type",
      "none",
    );
  });

  it("renders view chrome in view mode", () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);

    expect(screen.getByText("Edit")).toBeInTheDocument();
    expect(screen.queryByText("Add Widget")).toBeNull();
    expect(screen.queryByText("Save")).toBeNull();
    expect(screen.getByRole("heading", { name: "Sales" })).toBeInTheDocument();
    expect(screen.getByTestId("page-tabs")).toHaveAttribute(
      "data-editable",
      "false",
    );
  });

  it("hides the Edit button when the user cannot edit", () => {
    dashboard = makeDashboard(3, "viewer");
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(screen.queryByText("Edit")).toBeNull();
  });

  // ── auto-refresh is a view-mode concern ─────────────────────────────
  it("disables widget auto-refresh in edit mode", () => {
    const withRefresh = makeDashboard();
    (withRefresh.layoutJson as unknown as { settings: unknown }).settings = {
      autoRefresh: true,
      refreshIntervalSeconds: 30,
    };
    dashboard = withRefresh;

    const { rerender } = render(
      <DashboardWorkspace id="d1" editMode={false} />,
    );
    expect(
      screen
        .getByTestId("dashboard-container")
        .getAttribute("data-refetch-interval"),
    ).toBe("30000");

    pathname = "/d1/edit";
    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    expect(
      screen
        .getByTestId("dashboard-container")
        .getAttribute("data-refetch-interval"),
    ).toBe("false");
  });

  describe("the mounted page cache is bounded (#1475)", () => {
    it("unmounts the least recently visited page past the cap", async () => {
      dashboard = makeDashboard(5);
      render(<DashboardWorkspace id="d1" editMode={false} />);
      for (const i of [1, 2, 3]) {
        await userEvent.click(screen.getAllByTestId("page-tab")[i]);
      }
      expect(screen.getAllByTestId("dashboard-container")).toHaveLength(3);
    });

    const mountedWidgets = () =>
      screen
        .getAllByTestId("dashboard-container")
        .map((el) => el.getAttribute("data-widget"));
    const visit = async (...tabs: number[]) => {
      for (const i of tabs) {
        await userEvent.click(screen.getAllByTestId("page-tab")[i]);
      }
    };

    // The mock stamps each mount with an id: same id = same instance, so the
    // form's state survived; a remount would hand out a new one.
    const instanceOf = (widget: string) =>
      screen
        .getAllByTestId("dashboard-container")
        .find((el) => el.getAttribute("data-widget") === widget)
        ?.getAttribute("data-instance");

    const withForm = (
      d: ReturnType<typeof makeDashboard>,
      pageIndex: number,
    ) => {
      d.layoutJson.pages[pageIndex].widgets[0].chartType = "form";
    };

    it("keeps a page with a form, however many pages are visited after it", async () => {
      dashboard = makeDashboard(6);
      withForm(dashboard, 0);
      render(<DashboardWorkspace id="d1" editMode={false} />);
      await visit(1, 2, 3, 4, 5);
      expect(mountedWidgets()).toEqual(["w1", "w4", "w5", "w6"]);
    });

    it("keeps every page with a form, none counting against the cap", async () => {
      dashboard = makeDashboard(5);
      withForm(dashboard, 0);
      withForm(dashboard, 1);
      withForm(dashboard, 2);
      render(<DashboardWorkspace id="d1" editMode={false} />);
      await visit(1, 2, 3, 4);
      expect(mountedWidgets()).toEqual(["w1", "w2", "w3", "w4", "w5"]);
    });

    it("keeps a form page after an earlier page is deleted", async () => {
      dashboard = makeDashboard(5);
      withForm(dashboard, 1);
      render(<DashboardWorkspace id="d1" editMode={true} />);
      await visit(1, 2);
      const before = instanceOf("w2");
      expect(before).toBeDefined();
      act(() => useDashboardStore.getState().removePage(0));
      await visit(2, 3);
      expect(instanceOf("w2")).toBe(before);
      expect(mountedWidgets()).toHaveLength(4);
    });

    it("keeps a form page after pages are reordered", async () => {
      dashboard = makeDashboard(5);
      withForm(dashboard, 1);
      render(<DashboardWorkspace id="d1" editMode={true} />);
      await visit(1, 2);
      const before = instanceOf("w2");
      expect(before).toBeDefined();
      act(() => useDashboardStore.getState().reorderPages(4, 0));
      await visit(3, 4);
      expect(instanceOf("w2")).toBe(before);
      expect(mountedWidgets()).toHaveLength(4);
    });

    it("a page with no widgets mounts nothing and does not throw", async () => {
      dashboard = makeDashboard(5);
      dashboard.layoutJson.pages[1].widgets = [];
      render(<DashboardWorkspace id="d1" editMode={false} />);
      await visit(1, 2, 3);
      expect(mountedWidgets()).toEqual(["w3", "w4"]);
    });

    it("counts a page opened by a clamped ?page= as visited", async () => {
      dashboard = makeDashboard(5);
      searchParams = new URLSearchParams("page=99");
      render(<DashboardWorkspace id="d1" editMode={false} />);
      await visit(0);
      expect(mountedWidgets()).toEqual(["w1", "w5"]);
    });
  });

  // #1419 — visited pages stay mounted so tab switching is instant, but they
  // kept polling too. Query load scaled with browsing history rather than with
  // what is on screen: 4.81x the /api/query volume for the same 18 visible
  // widgets after touring six pages.
  describe("hidden pages do not auto-refresh (#1419)", () => {
    function withAutoRefresh() {
      const d = makeDashboard();
      (d.layoutJson as unknown as { settings: unknown }).settings = {
        autoRefresh: true,
        refreshIntervalSeconds: 30,
      };
      return d;
    }

    function intervals() {
      return screen
        .getAllByTestId("dashboard-container")
        .map((el) => el.getAttribute("data-refetch-interval"));
    }

    it("only the active page carries the refresh interval", async () => {
      dashboard = withAutoRefresh();
      render(<DashboardWorkspace id="d1" editMode={false} />);

      // Page 1 is active and alone.
      expect(intervals()).toEqual(["30000"]);

      // Visiting page 2 keeps page 1 mounted — that is deliberate — but it
      // must stop polling.
      await userEvent.click(screen.getAllByTestId("page-tab")[1]);
      expect(intervals()).toEqual(["false", "30000"]);
    });

    it("stops the previously active page when returning to the first", async () => {
      dashboard = withAutoRefresh();
      render(<DashboardWorkspace id="d1" editMode={false} />);

      await userEvent.click(screen.getAllByTestId("page-tab")[1]);
      await userEvent.click(screen.getAllByTestId("page-tab")[2]);
      await userEvent.click(screen.getAllByTestId("page-tab")[0]);

      // Three pages mounted, exactly one polling.
      const found = intervals();
      expect(found).toHaveLength(3);
      expect(found.filter((v) => v === "30000")).toHaveLength(1);
      expect(found[0]).toBe("30000");
    });

    it("never polls a hidden page, however many are mounted", async () => {
      dashboard = withAutoRefresh();
      render(<DashboardWorkspace id="d1" editMode={false} />);

      for (const i of [1, 2]) {
        await userEvent.click(screen.getAllByTestId("page-tab")[i]);
      }

      // This is the invariant the 4.8x measurement violated: polling depends on
      // the visible page, not on how much of the dashboard has been explored.
      expect(intervals().filter((v) => v !== "false")).toHaveLength(1);
    });

    it("keeps every page off in edit mode regardless of which is active", async () => {
      dashboard = withAutoRefresh();
      pathname = "/d1/edit";
      render(<DashboardWorkspace id="d1" editMode={true} />);

      await userEvent.click(screen.getAllByTestId("page-tab")[1]);
      expect(intervals().every((v) => v === "false")).toBe(true);
    });
  });

  // ── view mode must not fetch the editor's data ──────────────────────
  it("does not fetch connections or widget templates in view mode", () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(mockUseConnections).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
    expect(mockUseWidgetTemplates).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ enabled: false }),
    );
  });

  it("fetches connections and widget templates in edit mode", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(mockUseConnections).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true }),
    );
    expect(mockUseWidgetTemplates).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ enabled: true }),
    );
  });

  // ── loading / not-found ─────────────────────────────────────────────
  it("renders a skeleton while loading", () => {
    mockUseDashboard.mockReturnValue({
      data: undefined,
      isLoading: true,
      isFetching: true,
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(screen.queryByTestId("dashboard-container")).toBeNull();
  });

  it("paints the loading skeleton on the ground, so the page doesn't flash to it (#2219)", () => {
    mockUseDashboard.mockReturnValue({
      data: undefined,
      isLoading: true,
      isFetching: true,
    });
    const { container } = render(
      <DashboardWorkspace id="d1" editMode={false} />,
    );
    expect(container.firstChild).toHaveClass("bg-page-ground");
  });

  it("renders a not-found state when the dashboard is missing", () => {
    mockUseDashboard.mockReturnValue({
      data: undefined,
      isLoading: false,
      isFetching: false,
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(screen.getByText("Dashboard not found")).toBeInTheDocument();
  });

  it("keeps the not-found page's only action primary (#2224)", () => {
    mockUseDashboard.mockReturnValue({
      data: undefined,
      isLoading: false,
      isFetching: false,
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(
      screen.getByRole("button", { name: /Back to Dashboards/ }),
    ).toHaveAttribute("data-variant", "primary");
  });

  // ── Saving ──────────────────────────────────────────────────────────
  it("saves the store layout and passes the expected version", async () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    await userEvent.click(screen.getByText("Save"));

    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "d1", expectedVersion: 1 }),
    );
    expect(useDashboardStore.getState().hasUnsavedChanges()).toBe(false);
  });

  it("replaces a y: Infinity grid position before saving", async () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    useDashboardStore.getState().addWidget(
      {
        id: "wNew",
        chartType: "bar",
        connectionId: "c1",
        query: "SELECT 1",
        settings: {},
      } as never,
      { i: "wNew", x: 0, y: Infinity, w: 4, h: 3 },
    );

    await userEvent.click(screen.getByText("Save"));

    const sent = mockMutateAsync.mock.calls[0][0] as {
      layoutJson: { pages: { gridLayout: { i: string; y: number }[] }[] };
    };
    const placed = sent.layoutJson.pages[0].gridLayout.find(
      (g) => g.i === "wNew",
    );
    expect(Number.isFinite(placed?.y)).toBe(true);
  });

  it("surfaces a save failure inline", async () => {
    pathname = "/d1/edit";
    mockMutateAsync.mockRejectedValueOnce(new Error("Version conflict"));
    render(<DashboardWorkspace id="d1" editMode={true} />);

    await userEvent.click(screen.getByText("Save"));

    expect(await screen.findByText("Version conflict")).toBeInTheDocument();
  });

  // ── Widget editor ───────────────────────────────────────────────────
  it("opens the widget editor from Add Widget", async () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    expect(screen.queryByTestId("widget-editor-modal")).toBeNull();
    await userEvent.click(screen.getByText("Add Widget"));
    expect(screen.getByTestId("widget-editor-modal")).toBeInTheDocument();
  });

  // The editor applies the template once, over whatever it holds then, so it
  // does not open before both lists have answered. A list that failed has
  // answered, and refetching it raises isLoading again. A failure cached from
  // earlier is not this answer: it is being retried on mount (isFetched stays).
  it.each([
    ["connections", mockUseConnections, "t1"],
    ["templates", mockUseWidgetTemplates, "none"],
  ])(
    "opens the ?templateId= editor once the %s have answered",
    (_list, mockList, templateWhenFailed) => {
      pathname = "/d1/edit";
      searchParams = new URLSearchParams("templateId=t1");
      // Fresh cached data is not fetched again, so data alone has to be enough.
      const loaded = { data: [{ id: "t1" }], isFetched: true };
      const answer = (isFetched: boolean, isFetchedAfterMount: boolean) => ({
        data: undefined,
        isFetched,
        isFetchedAfterMount,
        isLoading: !isFetchedAfterMount,
      });
      mockUseConnections.mockReturnValue(loaded);
      mockUseWidgetTemplates.mockReturnValue(loaded);
      mockList.mockReturnValue(answer(false, false));
      const workspace = () => <DashboardWorkspace id="d1" editMode={true} />;
      const editor = () => screen.queryByTestId("widget-editor-modal");
      const { rerender } = render(workspace());
      expect(editor()).toBeNull();

      // The retry of a cached failure.
      mockList.mockReturnValue(answer(true, false));
      rerender(workspace());
      expect(editor()).toBeNull();

      mockList.mockReturnValue(answer(true, true));
      rerender(workspace());
      expect(editor()).toHaveAttribute("data-template", templateWhenFailed);

      mockList.mockReturnValue({ ...answer(true, true), isLoading: true });
      rerender(workspace());
      expect(editor()).toBeInTheDocument();

      mockList.mockReturnValue(loaded);
      rerender(workspace());
      expect(editor()).toHaveAttribute("data-template", "t1");
    },
  );

  // ── Auto-refresh (view mode only) ────────────────────────────────────
  it("persists a custom auto-refresh interval", async () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);

    await userEvent.type(screen.getByTestId("custom-interval-input"), "45");
    await userEvent.click(screen.getByTestId("custom-interval-apply"));

    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "d1",
        layoutJson: expect.objectContaining({
          settings: { autoRefresh: true, refreshIntervalSeconds: 45 },
        }),
      }),
    );
  });

  it("ignores a custom interval below the 5s floor", async () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);

    await userEvent.type(screen.getByTestId("custom-interval-input"), "2");
    await userEvent.click(screen.getByTestId("custom-interval-apply"));

    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("persists a preset interval and turning auto-refresh off", async () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);

    await userEvent.click(screen.getByTestId("pick-60"));
    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        layoutJson: expect.objectContaining({
          settings: { autoRefresh: true, refreshIntervalSeconds: 60 },
        }),
      }),
    );

    mockMutateAsync.mockClear();
    await userEvent.click(screen.getByTestId("pick-off"));
    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        layoutJson: expect.objectContaining({
          settings: { autoRefresh: false },
        }),
      }),
    );
  });

  // #2483: the view toolbar saves the whole settings object, so an interval
  // pick must carry the dashboard's locale instead of erasing it.
  it("keeps the dashboard locale when an interval is saved in view mode", async () => {
    const withLocale = makeDashboard();
    (withLocale.layoutJson as unknown as { settings: unknown }).settings = {
      locale: "it-IT",
    };
    dashboard = withLocale;
    render(<DashboardWorkspace id="d1" editMode={false} />);

    await userEvent.click(screen.getByTestId("pick-60"));
    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        layoutJson: expect.objectContaining({
          settings: {
            locale: "it-IT",
            autoRefresh: true,
            refreshIntervalSeconds: 60,
          },
        }),
      }),
    );

    mockMutateAsync.mockClear();
    await userEvent.click(screen.getByTestId("pick-off"));
    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        layoutJson: expect.objectContaining({
          settings: { locale: "it-IT", autoRefresh: false },
        }),
      }),
    );
  });

  // ── Pages ───────────────────────────────────────────────────────────
  it("selecting a page tab changes the active page", async () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);

    await userEvent.click(screen.getAllByTestId("page-tab")[1]);
    expect(useDashboardStore.getState().activePageIndex).toBe(1);
  });

  it("shows the view-mode empty state with an editor CTA", () => {
    const empty = makeDashboard(1);
    empty.layoutJson.pages[0].widgets = [];
    empty.layoutJson.pages[0].gridLayout = [];
    dashboard = empty;

    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(screen.getByText("This page has no widgets.")).toBeInTheDocument();
    expect(screen.getByText("Add widgets in the editor")).toBeInTheDocument();
  });

  it("shows the edit-mode empty state with an Add Widget CTA", () => {
    pathname = "/d1/edit";
    const empty = makeDashboard(1);
    empty.layoutJson.pages[0].widgets = [];
    empty.layoutJson.pages[0].gridLayout = [];
    dashboard = empty;

    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(
      screen.getByText('Click "Add Widget" to get started.'),
    ).toBeInTheDocument();
  });

  // #2625: tabs and filter bar are one block under the toolbar, not in the
  // header, so a sticky block is not scrolled away with it.
  it.each([
    ["view", false],
    ["edit", true],
  ])(
    "renders the page tabs and the filter bar in one pinned block in %s mode (#2625)",
    (_n, editMode) => {
      if (editMode) pathname = "/d1/edit";
      render(<DashboardWorkspace id="d1" editMode={editMode} />);
      const block = screen.getByTestId("pinned-block");
      expect(within(block).getByTestId("page-tabs")).toBeInTheDocument();
      expect(within(block).getByTestId("filter-bar")).toBeInTheDocument();
      expect(
        within(screen.getByRole("banner")).queryByTestId("page-tabs"),
      ).toBeNull();
    },
  );

  it("pins the filter bar alone on a one-page dashboard (#2625)", () => {
    dashboard = makeDashboard(1);
    render(<DashboardWorkspace id="d1" editMode={false} />);
    const block = screen.getByTestId("pinned-block");
    expect(within(block).queryByTestId("page-tabs")).toBeNull();
    expect(within(block).getByTestId("filter-bar")).toBeInTheDocument();
  });

  it("hides the page tabs for a single-page dashboard in view mode", () => {
    dashboard = makeDashboard(1);
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(screen.queryByTestId("page-tabs")).toBeNull();
  });

  // ── Someone else saved while the page is open (#2790) ───────────────
  it.each([
    ["announces a save that changes an open view page", false, 1],
    ["stays quiet about it in edit mode", true, 0],
  ])("%s", (_name, editMode, times) => {
    if (editMode) pathname = "/d1/edit";
    const { rerender } = render(
      <DashboardWorkspace id="d1" editMode={editMode} />,
    );
    // What a fresh load shows is up to date: nothing to announce.
    expect(mockToast).not.toHaveBeenCalled();

    dashboard = { ...makeDashboard(), version: 2 };
    rerender(<DashboardWorkspace id="d1" editMode={editMode} />);

    expect(mockToast).toHaveBeenCalledTimes(times);
    if (times) {
      expect(mockToast).toHaveBeenCalledWith({
        title: "Dashboard updated by Alice",
      });
    }
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  });

  // The hook records every own save (toolbar, refresh interval, list rename),
  // before the refetch that carries it lands.
  it("does not announce an own save, left before its refetch lands", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode />);
    ownSavedVersions.set("d1", 2);
    pathname = "/d1";
    rerender(<DashboardWorkspace id="d1" editMode={false} />);

    dashboard = { ...makeDashboard(), version: 2 };
    rerender(<DashboardWorkspace id="d1" editMode={false} />);
    expect(mockToast).not.toHaveBeenCalled();

    // Someone else's save on top of it still is.
    dashboard = { ...makeDashboard(), version: 3 };
    rerender(<DashboardWorkspace id="d1" editMode={false} />);
    expect(mockToast).toHaveBeenCalledOnce();
  });

  // ── Readers never reach the editor ──────────────────────────────────
  it("redirects a reader out of edit mode", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "reader", canWrite: false } },
    });
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(mockReplace).toHaveBeenCalledWith("/d1", { scroll: false });
  });

  it("leaves a reader alone in view mode", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "reader", canWrite: false } },
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(mockReplace).not.toHaveBeenCalledWith("/d1", { scroll: false });
  });

  // ── Graph Expand is not offered to a reader (#1794) ─────────────────
  it.each([
    ["a reader with an editor share", { role: "reader" }, "false"],
    [
      "a creator without write permission",
      { role: "creator", canWrite: false },
      "true",
    ],
    ["a session still loading", undefined, "false"],
  ])("offers Expand or not to %s", (_n, user, offered) => {
    dashboard = makeDashboard(1, "editor");
    mockUseSession.mockReturnValue(
      user ? { data: { user } } : { data: null, status: "loading" },
    );
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(screen.getByTestId("dashboard-container")).toHaveAttribute(
      "data-can-expand",
      offered,
    );
  });

  // ── Write permission gates editing (#2313) ──────────────────────────
  describe.each(["owner", "editor"])(
    "a %s without write permission (#2313)",
    (role) => {
      beforeEach(() => {
        dashboard = makeDashboard(3, role);
        mockUseSession.mockReturnValue({
          data: { user: { role: "creator", canWrite: false } },
          status: "authenticated",
        });
      });

      it("gets no Edit button", () => {
        render(<DashboardWorkspace id="d1" editMode={false} />);
        expect(screen.queryByText("Edit")).toBeNull();
      });

      it("Cmd+E does nothing in view mode", () => {
        render(<DashboardWorkspace id="d1" editMode={false} />);
        fireEvent.keyDown(document, { key: "e", metaKey: true });
        expect(mockPush).not.toHaveBeenCalledWith(
          expect.stringContaining("/d1/edit"),
          expect.anything(),
        );
      });

      it("is sent back from /<id>/edit", () => {
        pathname = "/d1/edit";
        render(<DashboardWorkspace id="d1" editMode={true} />);
        expect(mockReplace).toHaveBeenCalledWith("/d1", { scroll: false });
      });
    },
  );

  it("a viewer share is sent back from /<id>/edit", () => {
    dashboard = makeDashboard(3, "viewer");
    mockUseSession.mockReturnValue({
      data: { user: { role: "creator", canWrite: true } },
      status: "authenticated",
    });
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(mockReplace).toHaveBeenCalledWith("/d1", { scroll: false });
  });

  it("an admin whose flag is off keeps Edit", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "admin", canWrite: false } },
      status: "authenticated",
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(screen.getByText("Edit")).toBeInTheDocument();
  });

  it("does not bounce an owner out of edit mode while the session is loading", () => {
    mockUseSession.mockReturnValue({ data: null, status: "loading" });
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("bounces a write-off owner once the session finishes loading", () => {
    mockUseSession.mockReturnValue({ data: null, status: "loading" });
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(mockReplace).not.toHaveBeenCalled();
    mockUseSession.mockReturnValue({
      data: { user: { role: "creator", canWrite: false } },
      status: "authenticated",
    });
    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    expect(mockReplace).toHaveBeenCalledWith("/d1", { scroll: false });
  });

  it("keeps an owner in edit mode when write is revoked mid-edit", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "creator", canWrite: true } },
      status: "authenticated",
    });
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);
    mockUseSession.mockReturnValue({
      data: { user: { role: "creator", canWrite: false } },
      status: "authenticated",
    });
    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("does not bounce an owner out of edit mode while the dashboard is loading", () => {
    mockUseDashboard.mockImplementation(() => ({
      data: undefined,
      isLoading: true,
      isFetching: true,
    }));
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  // ── Keyboard shortcuts — the #1370 trigger ──────────────────────────
  it("Cmd+E from view mode navigates to edit, carrying the page", () => {
    const { rerender } = render(
      <DashboardWorkspace id="d1" editMode={false} />,
    );
    useDashboardStore.getState().setActivePage(2);
    rerender(<DashboardWorkspace id="d1" editMode={false} />);

    fireEvent.keyDown(document, { key: "e", metaKey: true });

    expect(mockPush).toHaveBeenCalledWith("/d1/edit?page=2", { scroll: false });
  });

  it("Cmd+E from edit mode navigates back to view without a page param", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    fireEvent.keyDown(document, { key: "e", metaKey: true });

    expect(mockPush).toHaveBeenCalledWith("/d1", { scroll: false });
  });

  it("Cmd+E is inert for a user who cannot edit", () => {
    dashboard = makeDashboard(3, "viewer");
    render(<DashboardWorkspace id="d1" editMode={false} />);

    fireEvent.keyDown(document, { key: "e", metaKey: true });

    expect(mockPush).not.toHaveBeenCalled();
  });

  it("Cmd+E out of edit mode is blocked by unsaved changes", () => {
    pathname = "/d1/edit";
    render(
      <NavigationGuardProvider>
        <DashboardWorkspace id="d1" editMode={true} />
      </NavigationGuardProvider>,
    );
    useDashboardStore.getState().renamePage(0, "Dirty");

    fireEvent.keyDown(document, { key: "e", metaKey: true });

    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Leave without saving",
    );
  });

  it("Cmd+S saves in edit mode only", () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);
    fireEvent.keyDown(document, { key: "s", metaKey: true });
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("Cmd+S does not save the dashboard under the widget editor (#2790)", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    fireEvent.click(screen.getByTestId("act-edit"));

    fireEvent.keyDown(document, { key: "s", metaKey: true });

    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("leaving edit mode closes the widget editor for good (#2790)", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);
    fireEvent.click(screen.getByTestId("act-edit"));

    rerender(<DashboardWorkspace id="d1" editMode={false} />);
    rerender(<DashboardWorkspace id="d1" editMode={true} />);

    expect(screen.queryByTestId("widget-editor-modal")).toBeNull();
  });

  it("Cmd+Shift+N opens the widget editor in edit mode", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    fireEvent.keyDown(document, { key: "n", metaKey: true, shiftKey: true });

    expect(screen.getByTestId("widget-editor-modal")).toBeInTheDocument();
  });

  // #2054: the editor decides what Escape does — with unsaved edits it asks
  // first. A workspace shortcut that closed it on the same key went around
  // that question.
  it("leaves Escape to the widget editor", async () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    await userEvent.click(screen.getByText("Add Widget"));
    expect(screen.getByTestId("widget-editor-modal")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.getByTestId("widget-editor-modal")).toBeInTheDocument();
  });

  // #2054: leaving edit mode unmounts the editor and its unsaved edits with
  // it, without the editor's question. Focus on a button in the editor does
  // not hold the shortcut back the way a text field does.
  it("Cmd+E leaves edit mode alone while the widget editor is open", async () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    await userEvent.click(screen.getByText("Add Widget"));

    fireEvent.keyDown(document, { key: "e", metaKey: true });

    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByTestId("widget-editor-modal")).toBeInTheDocument();
  });

  // ── Widget actions are wired only in edit mode ───────────────────────
  it("does not wire widget mutations in view mode", () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);
    const before = useDashboardStore.getState().layout;
    fireEvent.click(screen.getByTestId("act-remove"));
    expect(useDashboardStore.getState().layout).toBe(before);
  });

  it("removes, duplicates and re-settings a widget in edit mode", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    fireEvent.click(screen.getByTestId("act-duplicate"));
    expect(useDashboardStore.getState().layout.pages[0].widgets).toHaveLength(
      2,
    );

    fireEvent.click(screen.getByTestId("act-settings"));
    expect(
      useDashboardStore.getState().layout.pages[0].widgets[0].settings,
    ).toMatchObject({ title: "Tweaked" });

    fireEvent.click(screen.getByTestId("act-layout"));
    expect(
      useDashboardStore.getState().layout.pages[0].gridLayout[0],
    ).toMatchObject({ x: 2, y: 2 });

    fireEvent.click(screen.getByTestId("act-remove"));
    expect(useDashboardStore.getState().layout.pages[0].widgets).toHaveLength(
      1,
    );
  });

  it("opens the editor for an existing widget", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    fireEvent.click(screen.getByTestId("act-edit"));
    expect(screen.getByTestId("widget-editor-modal")).toBeInTheDocument();
  });

  // ── #1809: the editor reads the card's cached result by its real key ──
  describe("widget query cache", () => {
    const QUERY = "SELECT $param_v";
    const CARD_STALE_TIME = 5 * 60_000; // w1 has no cache settings: the default

    /** Rows echo `param_v`, so each params variant is recognisable. */
    function stubQueryApi(rows = 1) {
      const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
        const { params } = JSON.parse(init.body) as {
          params?: { param_v?: string };
        };
        const v = params?.param_v;
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            data: { data: Array.from({ length: rows }, () => ({ v })) },
            error: null,
            meta: { resultId: `r-${v}` },
          }),
        };
      });
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    /** The real hook for widget `w1`, mounted as CardContainer mounts it. */
    function CardProbe({
      staleTime = CARD_STALE_TIME,
      testId = "probe",
    }: {
      staleTime?: number;
      testId?: string;
    }) {
      const { data } = useWidgetQuery(
        { connectionId: "c1", query: QUERY },
        { staleTime },
      );
      return (
        <div data-testid={testId}>
          {data ? JSON.stringify(data.data) : "loading"}
        </div>
      );
    }

    const workspace = (probe: boolean, other?: boolean) => (
      <QueryClientProvider client={testQueryClient.current!}>
        <DashboardWorkspace id="d1" editMode={true} />
        {probe && <CardProbe />}
        {other && <CardProbe staleTime={0} testId="probe-other" />}
      </QueryClientProvider>
    );

    function setV(v: string) {
      act(() => {
        useParameterStore.getState().setParameter("v", v, "test", "v");
      });
    }

    async function probeShows(v: string, testId = "probe") {
      await waitFor(() =>
        expect(screen.getByTestId(testId).textContent).toBe(
          JSON.stringify([{ v }]),
        ),
      );
    }

    const preview = () =>
      screen.getByTestId("widget-editor-modal").getAttribute("data-preview");

    beforeEach(() => {
      pathname = "/d1/edit";
      dashboard = makeDashboard();
      dashboard.layoutJson.pages[0].widgets[0].query = QUERY;
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("Edit Widget previews the variant the card shows, not an older one", async () => {
      stubQueryApi();
      render(workspace(true));
      setV("old");
      await probeShows("old");
      setV("new");
      await probeShows("new");

      fireEvent.click(screen.getByTestId("act-edit"));

      expect(preview()).toBe(JSON.stringify([{ v: "new" }]));
    });

    it("Edit Widget previews its own card's rows when a widget with another cache TTL ran the query later", async () => {
      let calls = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          const n = ++calls;
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => ({
              data: { data: [{ n }] },
              error: null,
              meta: { resultId: `r-${n}` },
            }),
          };
        }),
      );
      const { rerender } = render(workspace(true));
      setV("x");
      await waitFor(() =>
        expect(screen.getByTestId("probe").textContent).toBe('[{"n":1}]'),
      );
      await new Promise((r) => setTimeout(r, 5));
      rerender(workspace(true, true));
      await waitFor(() =>
        expect(screen.getByTestId("probe-other").textContent).toBe('[{"n":2}]'),
      );

      fireEvent.click(screen.getByTestId("act-edit"));

      expect(preview()).toBe(JSON.stringify([{ n: 1 }]));
    });

    it("Edit Widget caps the card's cached rows at the 25-row preview limit (#1043)", async () => {
      // The editor labels its preview "up to 25 rows" and skips its capped
      // run when handed cached data, so the card's full result must be cut.
      stubQueryApi(30);
      render(workspace(true));
      setV("big");
      await waitFor(() =>
        expect(screen.getByTestId("probe").textContent).not.toBe("loading"),
      );

      fireEvent.click(screen.getByTestId("act-edit"));

      expect(JSON.parse(preview()!) as unknown[]).toHaveLength(25);
    });

    it("Edit Widget passes no preview while the current variant has no cached result, so the editor runs it", async () => {
      stubQueryApi();
      const { rerender } = render(workspace(true));
      setV("old");
      await probeShows("old");
      rerender(workspace(false));
      setV("new");

      fireEvent.click(screen.getByTestId("act-edit"));

      expect(preview()).toBe("none");
    });

    it("saving the editor does not invalidate the card's query", async () => {
      // Keys are content-addressed: a saved change to what runs gets a new
      // key and fetches by itself; an unchanged query has nothing new.
      const fetchMock = stubQueryApi();
      render(workspace(true));
      setV("old");
      await probeShows("old");
      const invalidate = vi.spyOn(
        testQueryClient.current!,
        "invalidateQueries",
      );

      fireEvent.click(screen.getByTestId("act-edit"));
      fireEvent.click(screen.getByTestId("editor-save"));

      expect(invalidate).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      invalidate.mockRestore();
    });
  });

  it("navigates to another page from a click action", () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);
    fireEvent.click(screen.getByTestId("act-navigate"));
    expect(useDashboardStore.getState().activePageIndex).toBe(2);
  });

  it("ignores a click action pointing at a page that no longer exists", () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);
    fireEvent.click(screen.getByTestId("act-navigate-unknown"));
    expect(useDashboardStore.getState().activePageIndex).toBe(0);
  });

  // ── Template sync / detach ──────────────────────────────────────────
  // A fetched template's updatedAt is the JSON string, not a Date (#2084).
  it.each([
    ["an ISO string", "2026-02-02T10:00:00.000Z", "2026-02-02T10:00:00.000Z"],
    ["none", null, "2026-09-29T12:00:00.000Z"],
  ])("syncs from its template, updatedAt %s", (_, updatedAt, synced) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-09-29T12:00:00.000Z");
    pathname = "/d1/edit";
    const linked = makeDashboard(1);
    linked.layoutJson.pages[0].widgets[0] = {
      ...linked.layoutJson.pages[0].widgets[0],
      templateId: "t1",
    } as never;
    dashboard = linked;
    mockUseWidgetTemplates.mockReturnValue({
      data: [{ id: "t1", chartType: "line", query: "SELECT 2", updatedAt }],
    });

    render(<DashboardWorkspace id="d1" editMode={true} />);
    fireEvent.click(screen.getByTestId("act-sync"));
    vi.useRealTimers();

    const w = useDashboardStore.getState().layout.pages[0].widgets[0];
    expect(w.chartType).toBe("line");
    expect(w.query).toBe("SELECT 2");
    expect(w.templateSyncedAt).toBe(synced);
  });

  it("syncing from a template with Default and no description clears both on the widget (#2394)", () => {
    pathname = "/d1/edit";
    const linked = makeDashboard(1);
    linked.layoutJson.pages[0].widgets[0] = {
      ...linked.layoutJson.pages[0].widgets[0],
      templateId: "t1",
      settings: { cardBackground: "rose", description: "Old", keep: 1 },
    } as never;
    dashboard = linked;
    mockUseWidgetTemplates.mockReturnValue({
      data: [{ id: "t1", chartType: "line", query: "SELECT 2", settings: {} }],
    });

    render(<DashboardWorkspace id="d1" editMode={true} />);
    fireEvent.click(screen.getByTestId("act-sync"));

    const w = useDashboardStore.getState().layout.pages[0].widgets[0];
    expect(w.settings?.cardBackground).toBeUndefined();
    expect(w.settings?.description).toBeUndefined();
    expect(w.settings?.keep).toBe(1);
  });

  it("leaves the widget alone when its template was deleted", () => {
    pathname = "/d1/edit";
    const linked = makeDashboard(1);
    linked.layoutJson.pages[0].widgets[0] = {
      ...linked.layoutJson.pages[0].widgets[0],
      templateId: "gone",
    } as never;
    dashboard = linked;

    render(<DashboardWorkspace id="d1" editMode={true} />);
    fireEvent.click(screen.getByTestId("act-sync"));

    expect(
      useDashboardStore.getState().layout.pages[0].widgets[0].chartType,
    ).toBe("bar");
  });

  it("detaches a widget from its template", () => {
    pathname = "/d1/edit";
    const linked = makeDashboard(1);
    linked.layoutJson.pages[0].widgets[0] = {
      ...linked.layoutJson.pages[0].widgets[0],
      templateId: "t1",
    } as never;
    dashboard = linked;

    render(<DashboardWorkspace id="d1" editMode={true} />);
    fireEvent.click(screen.getByTestId("act-detach"));

    expect(
      useDashboardStore.getState().layout.pages[0].widgets[0].templateId,
    ).toBeUndefined();
  });

  // ── Page management (edit mode) ─────────────────────────────────────
  it("adds, renames, removes and reorders pages", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    fireEvent.click(screen.getByTestId("tab-add"));
    expect(useDashboardStore.getState().layout.pages).toHaveLength(4);

    fireEvent.click(screen.getByTestId("tab-rename"));
    expect(useDashboardStore.getState().layout.pages[0].title).toBe("Renamed");

    fireEvent.click(screen.getByTestId("tab-reorder"));
    expect(useDashboardStore.getState().layout.pages[2].title).toBe("Renamed");

    fireEvent.click(screen.getByTestId("tab-remove"));
    expect(useDashboardStore.getState().layout.pages).toHaveLength(3);
  });

  // #2297 — a row in the header Filters list jumps to its selector, across pages.
  it("a Filters row whose selector is on another page switches to that page and scrolls to it", async () => {
    const d = makeDashboard(2);
    d.layoutJson.pages[1].widgets.push({
      id: "sel",
      chartType: "parameter-select",
      connectionId: "c1",
      query: "",
      settings: {
        chartOptions: { parameterName: "region", parameterType: "select" },
      },
    } as unknown as (typeof d.layoutJson.pages)[0]["widgets"][0]);
    mockUseDashboard.mockReturnValue({
      data: d,
      isLoading: false,
      isFetching: false,
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(useDashboardStore.getState().activePageIndex).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /Filters/ }));
    fireEvent.click(screen.getByRole("button", { name: /Region/ }));
    expect(useDashboardStore.getState().activePageIndex).toBe(1);
    expect(scrollToWidgetWhenReady).toHaveBeenCalledWith("sel");
    // the widget scrolls itself; the page-top reset stays out of its way (#2623)
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  // #2623 — the pages share one scroll container, so a switch kept the old offset.
  describe("scroll on page switch (#2623)", () => {
    it("does not scroll on the mount commit", () => {
      mockUseDashboard.mockReturnValue({
        data: makeDashboard(2),
        isLoading: false,
        isFetching: false,
      });
      render(<DashboardWorkspace id="d1" editMode={false} />);
      expect(scrollSpy).not.toHaveBeenCalled();
    });

    it("scrolls the dashboard root to the top when the active page changes", () => {
      mockUseDashboard.mockReturnValue({
        data: makeDashboard(2),
        isLoading: false,
        isFetching: false,
      });
      render(<DashboardWorkspace id="d1" editMode={false} />);
      fireEvent.click(screen.getAllByTestId("page-tab")[1]);
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(scrollSpy).toHaveBeenCalledWith({ block: "start" });
      expect(scrollSpy.mock.contexts[0]).toBe(
        screen.getByTestId("dashboard-root"),
      );
    });

    it("the first switch after a cold load scrolls to the top", () => {
      mockUseDashboard.mockReturnValue({
        data: undefined,
        isLoading: true,
        isFetching: true,
      });
      const { rerender } = render(
        <DashboardWorkspace id="d1" editMode={false} />,
      );
      mockUseDashboard.mockReturnValue({
        data: makeDashboard(2),
        isLoading: false,
        isFetching: false,
      });
      rerender(<DashboardWorkspace id="d1" editMode={false} />);
      scrollSpy.mockClear();
      fireEvent.click(screen.getAllByTestId("page-tab")[1]);
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(scrollSpy.mock.contexts[0]).toBe(
        screen.getByTestId("dashboard-root"),
      );
    });

    it("a refetch that reloads the layout keeps the scroll, and the next switch scrolls to the top", () => {
      const { rerender } = render(
        <DashboardWorkspace id="d1" editMode={true} />,
      );
      scrollSpy.mockClear();
      const bumped = makeDashboard();
      bumped.version = 2;
      dashboard = bumped;
      rerender(<DashboardWorkspace id="d1" editMode={true} />);
      expect(scrollSpy).not.toHaveBeenCalled();
      fireEvent.click(screen.getAllByTestId("page-tab")[1]);
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(scrollSpy.mock.contexts[0]).toBe(
        screen.getByTestId("dashboard-root"),
      );
    });

    it("a widget jump within the current page does not swallow the next tab switch", () => {
      const d = makeDashboard(2);
      d.layoutJson.pages[0].widgets.push({
        id: "sel",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "",
        settings: {
          chartOptions: { parameterName: "region", parameterType: "select" },
        },
      } as unknown as (typeof d.layoutJson.pages)[0]["widgets"][0]);
      mockUseDashboard.mockReturnValue({
        data: d,
        isLoading: false,
        isFetching: false,
      });
      render(<DashboardWorkspace id="d1" editMode={false} />);
      fireEvent.click(screen.getByRole("button", { name: /Filters/ }));
      fireEvent.click(screen.getByRole("button", { name: /Region/ }));
      expect(scrollToWidgetWhenReady).toHaveBeenCalledWith("sel");
      expect(scrollSpy).not.toHaveBeenCalled();
      fireEvent.click(screen.getAllByTestId("page-tab")[1]);
      expect(scrollSpy).toHaveBeenCalledTimes(1);
    });
  });

  // ── Parameter defaults (#1421) ──────────────────────────────────────
  // `extractParamDefaults` walked the layout correctly and had its own unit
  // test, but zero production callers — so the editor's "Default value" field
  // wrote into the saved layout and was read only by a test. The seeded Chart
  // Playground carries 21 defaults and rendered "Waiting for parameters…" on
  // every chart until the user configured each knob by hand.
  describe("parameter defaults are applied on load (#1421)", () => {
    function withDefaults() {
      const d = makeDashboard(1);
      d.layoutJson.pages[0].widgets.push({
        id: "pw1",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "",
        settings: {
          chartOptions: {
            parameterName: "dimension",
            parameterType: "select",
            defaultValue: "category",
          },
        },
      } as unknown as (typeof d.layoutJson.pages)[0]["widgets"][0]);
      return d;
    }

    function renderWithDefaults() {
      mockUseDashboard.mockReturnValue({
        data: withDefaults(),
        isLoading: false,
        isFetching: false,
      });
      return render(<DashboardWorkspace id="d1" editMode={false} />);
    }

    it("seeds the store from a widget's configured default", () => {
      renderWithDefaults();
      const entry = useParameterStore.getState().parameters.dimension;
      expect(entry?.value).toBe("category");
      // Provenance matters: without this, seeding could label the value as a
      // user selection and the assertion above would not notice.
      expect(entry?.sourceType).toBe("default");
    });

    it("a URL parameter beats the default", () => {
      searchParams = new URLSearchParams("param_dimension=revenue");
      renderWithDefaults();
      expect(useParameterStore.getState().parameters.dimension?.value).toBe(
        "revenue",
      );
    });

    it("a restored session value beats the default", () => {
      // Must go through localStorage, not the store: `restoreFromDashboard`
      // runs on mount and *replaces* the store wholesale, so anything set
      // beforehand is wiped before the defaults effect ever runs.
      // Shape matters: `restoreFromDashboard` drops any entry missing a string
      // `source`, `field` or `type`, so a near-miss fixture would restore
      // nothing and this test would "pass" against a broken implementation.
      localStorage.setItem(
        "nb-params:d1",
        JSON.stringify({
          dimension: {
            value: "region",
            source: "Dimension",
            field: "dimension",
            type: "text",
            sourceType: "selector-widget",
            sourceWidgetId: "pw1",
          },
        }),
      );
      renderWithDefaults();
      expect(useParameterStore.getState().parameters.dimension?.value).toBe(
        "region",
      );
    });

    // The dangerous regression: re-seeding on every render would make a
    // parameter impossible to clear — it would snap back instantly.
    it("does not re-apply the default after the user clears it", () => {
      const { rerender } = renderWithDefaults();
      expect(useParameterStore.getState().parameters.dimension?.value).toBe(
        "category",
      );

      useParameterStore.getState().clearParameter("dimension");

      // A plain rerender is not enough: it reuses the same dashboard object, so
      // `serverLayout` keeps its identity, the effect's deps never change, and
      // the effect does not re-run — the test would pass with the ref guard
      // deleted. Handing back a fresh object forces the effect to fire again,
      // which is the only thing that actually exercises the guard.
      mockUseDashboard.mockReturnValue({
        data: withDefaults(),
        isLoading: false,
        isFetching: false,
      });
      rerender(<DashboardWorkspace id="d1" editMode={false} />);

      expect(useParameterStore.getState().parameters.dimension).toBeUndefined();
    });

    it("leaves a parameter-select with no default alone", () => {
      const d = makeDashboard(1);
      d.layoutJson.pages[0].widgets.push({
        id: "pw2",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "",
        settings: { chartOptions: { parameterName: "unset" } },
      } as unknown as (typeof d.layoutJson.pages)[0]["widgets"][0]);
      mockUseDashboard.mockReturnValue({
        data: d,
        isLoading: false,
        isFetching: false,
      });

      render(<DashboardWorkspace id="d1" editMode={false} />);
      expect(useParameterStore.getState().parameters.unset).toBeUndefined();
    });
  });

  // ── Parameters ↔ URL ────────────────────────────────────────────────
  it("applies param_ values from the URL on mount", () => {
    searchParams = new URLSearchParams("param_year=1999");
    render(<DashboardWorkspace id="d1" editMode={false} />);
    expect(useParameterStore.getState().parameters.year?.value).toBe("1999");
  });

  it("clears a child filter whose page was never opened, but not on the URL load (#2780)", () => {
    // Child first: its value is in the store when the parent's arrives.
    for (const [parameterName, parentParameterName] of [
      ["child", "cont"],
      ["cont"],
    ]) {
      dashboard.layoutJson.pages[1].widgets.push({
        id: parameterName,
        chartType: "parameter-select",
        connectionId: "c1",
        query: "",
        settings: { chartOptions: { parameterName, parentParameterName } },
      } as unknown as (typeof dashboard.layoutJson.pages)[0]["widgets"][0]);
    }
    searchParams = new URLSearchParams("param_cont=Europe&param_child=CEU");
    render(<DashboardWorkspace id="d1" editMode={false} />);
    const { parameters } = useParameterStore.getState();
    expect(parameters.child?.value).toBe("CEU");

    useParameterStore.getState().clearParameter("cont");
    expect(useParameterStore.getState().parameters.child).toBeUndefined();
  });

  // An inbound link is typed by its widget, not restored as text (#2097).
  it("restores a linked value under its widget's parameter type", () => {
    searchParams = new URLSearchParams(
      "param_tags=a&param_tags=b%2Cc&param_price_min=10&param_price_max=20",
    );
    dashboard = makeDashboard(1);
    for (const [id, parameterName, parameterType] of [
      ["pt", "tags", "multi-select"],
      ["pp", "price", "number-range"],
    ]) {
      dashboard.layoutJson.pages[0].widgets.push({
        id,
        chartType: "parameter-select",
        connectionId: "c1",
        query: "",
        settings: { chartOptions: { parameterName, parameterType } },
      });
    }
    render(<DashboardWorkspace id="d1" editMode={false} />);

    const { tags, price, price_max } = useParameterStore.getState().parameters;
    expect(tags).toMatchObject({
      value: ["a", "b,c"],
      type: "multi-select",
      field: "tags",
      sourceWidgetId: "pt",
    });
    expect(price?.value).toEqual([10, 20]);
    expect(price_max?.value).toBe(20);
  });

  // A range is one value: a link's half-range must not keep the session's
  // other bound, which the picker would hide but the query would still bind.
  it("a linked date range with one bound drops the restored session's other bound", () => {
    const entry = (value: unknown, type: string) => ({
      value,
      source: "Parameter Selector",
      field: "period",
      type,
      sourceType: "selector-widget",
      sourceWidgetId: "pd",
    });
    localStorage.setItem(
      "nb-params:d1",
      JSON.stringify({
        period: entry({ from: "2024-01-01", to: "2024-01-31" }, "date-range"),
        period_from: entry("2024-01-01", "date"),
        period_to: entry("2024-01-31", "date"),
      }),
    );
    searchParams = new URLSearchParams("param_period_from=2024-02-01");
    dashboard = makeDashboard(1);
    dashboard.layoutJson.pages[0].widgets.push({
      id: "pd",
      chartType: "parameter-select",
      connectionId: "c1",
      query: "",
      settings: {
        chartOptions: { parameterName: "period", parameterType: "date-range" },
      },
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);

    const { period, period_from, period_to } =
      useParameterStore.getState().parameters;
    expect(period?.value).toEqual({ from: "2024-02-01", to: "" });
    expect(period_from?.value).toBe("2024-02-01");
    expect(period_to).toBeUndefined();
  });

  // URL sync is OPT-IN per widget (#1388): only a parameter-select widget that
  // sets `syncToUrl: true` may put its parameter in the address bar. These two
  // cases pin both directions of that contract — without the negative one, an
  // implementation that synced everything would still pass.
  function withSyncableParam() {
    const d = makeDashboard(1);
    d.layoutJson.pages[0].widgets.push({
      id: "pw1",
      chartType: "parameter-select",
      connectionId: "c1",
      query: "",
      settings: { chartOptions: { parameterName: "dept", syncToUrl: true } },
    } as unknown as (typeof d.layoutJson.pages)[0]["widgets"][0]);
    return d;
  }

  it("mirrors an opted-in parameter into the URL", () => {
    mockUseDashboard.mockReturnValue({
      data: withSyncableParam(),
      isLoading: false,
      isFetching: false,
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);

    useParameterStore
      .getState()
      .setParameter(
        "dept",
        "Sales",
        "Sales",
        "dept",
        "text",
        "selector-widget",
        "pw1",
      );

    expect(mockReplace).toHaveBeenCalledWith("/d1?param_dept=Sales", {
      scroll: false,
    });
  });

  it("keeps a default out of the URL, so a shared link never freezes it as a set value (#1851)", () => {
    mockUseDashboard.mockReturnValue({
      data: withSyncableParam(),
      isLoading: false,
      isFetching: false,
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);

    act(() => {
      useParameterStore
        .getState()
        .setParameter(
          "dept",
          "Sales",
          "Default value",
          "dept",
          "text",
          "default",
          "pw1",
        );
    });

    expect(mockReplace).not.toHaveBeenCalledWith(
      expect.stringContaining("param_dept"),
      expect.anything(),
    );
  });

  it("does NOT mirror a parameter whose widget never opted in", () => {
    mockUseDashboard.mockReturnValue({
      data: withSyncableParam(),
      isLoading: false,
      isFetching: false,
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);

    useParameterStore
      .getState()
      .setParameter(
        "region",
        "EMEA",
        "EMEA",
        "region",
        "text",
        "selector-widget",
        "w1",
      );

    expect(mockReplace).not.toHaveBeenCalledWith(
      expect.stringContaining("param_region"),
      expect.anything(),
    );
  });

  it("drops the query string once every opted-in parameter is cleared", () => {
    mockUseDashboard.mockReturnValue({
      data: withSyncableParam(),
      isLoading: false,
      isFetching: false,
    });
    render(<DashboardWorkspace id="d1" editMode={false} />);
    const store = useParameterStore.getState();

    // Put it in the URL first — the drop is a transition, so there has to be
    // something to drop. Asserting the bare pathname from a standing start
    // would pass even if sync were broken entirely.
    store.setParameter(
      "dept",
      "Sales",
      "Sales",
      "dept",
      "text",
      "selector-widget",
      "pw1",
    );
    expect(mockReplace).toHaveBeenCalledWith("/d1?param_dept=Sales", {
      scroll: false,
    });

    store.setParameter(
      "dept",
      "",
      "",
      "dept",
      "text",
      "selector-widget",
      "pw1",
    );
    expect(mockReplace).toHaveBeenCalledWith("/d1", { scroll: false });
  });

  // ── Toolbar odds and ends ───────────────────────────────────────────
  it("shows the tabs row only with 2+ pages, and a header Add page action below that", () => {
    pathname = "/d1/edit";
    dashboard = makeDashboard(1);
    const { unmount } = render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(screen.queryByTestId("page-tabs")).toBeNull();
    expect(useDashboardStore.getState().layout.pages).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    expect(useDashboardStore.getState().layout.pages).toHaveLength(2);
    unmount();

    dashboard = makeDashboard(3);
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(screen.getByTestId("page-tabs")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add page" })).toBeNull();
  });

  it("offers Add page on a layout with no pages, so the user is not stuck", () => {
    pathname = "/d1/edit";
    dashboard = makeDashboard(0);
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(screen.queryByTestId("page-tabs")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    expect(useDashboardStore.getState().layout.pages).toHaveLength(1);
  });

  it("toggles public sharing from the edit toolbar", async () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);

    expect(screen.getByTestId("assign-panel")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("toggle-public"));
    expect(mockMutateAsync).toHaveBeenCalledWith(
      { id: "d1", isPublic: true },
      expect.anything(),
    );
  });

  it("hides the sharing sheet from non-admins", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "creator", canWrite: true } },
    });
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(screen.queryByTestId("assign-panel")).toBeNull();
  });

  it("the Dashboards crumb returns to the list from view mode", async () => {
    render(<DashboardWorkspace id="d1" editMode={false} />);
    await userEvent.click(screen.getByRole("link", { name: "Dashboards" }));
    expect(mockPush).toHaveBeenCalledWith("/");
  });
});

// #2146: the editor, Save as template and the unsaved-changes guard have no
// Trigger: closing one puts focus back on what opened it.
describe("DashboardWorkspace — where focus goes when a dialog closes (#2146)", () => {
  beforeEach(() => {
    pathname = "/d1/edit";
    menuTrigger.blur();
  });

  it("the editor, closed: on Add Widget", async () => {
    render(<DashboardWorkspace id="d1" editMode={true} />);

    const add = screen.getByRole("button", { name: "Add Widget" });
    await userEvent.click(add);
    await userEvent.click(screen.getByTestId("editor-cancel"));

    expect(add).toHaveFocus();
  });

  it("Save as template, closed: on the menu button Edit Widget came from", () => {
    render(<DashboardWorkspace id="d1" editMode={true} />);

    fireEvent.click(screen.getByTestId("act-edit"));
    fireEvent.click(screen.getByTestId("editor-save-as-template"));
    fireEvent.click(screen.getByTestId("template-cancel"));

    expect(menuTrigger).toHaveFocus();
  });

  it("Stay on the unsaved-changes guard: on the dashboard crumb", async () => {
    render(
      <NavigationGuardProvider>
        <DashboardWorkspace id="d1" editMode={true} />
      </NavigationGuardProvider>,
    );
    act(() => useDashboardStore.getState().renamePage(0, "Dirty"));

    await userEvent.click(screen.getByRole("link", { name: "Sales" }));
    await userEvent.click(screen.getByRole("button", { name: "Stay" }));

    expect(screen.getByRole("link", { name: "Sales" })).toHaveFocus();
  });

  // Radix focuses Stay as the question opens; a second ask must not record it.
  it.each([
    ["Cmd+E", () => fireEvent.keyDown(document, { key: "e", metaKey: true })],
    [
      "the browser's Back",
      () => act(() => window.dispatchEvent(new PopStateEvent("popstate"))),
    ],
  ])(
    "Stay on the unsaved-changes guard, asked again by %s: on the dashboard crumb",
    async (_, askAgain) => {
      render(
        <NavigationGuardProvider>
          <DashboardWorkspace id="d1" editMode={true} />
        </NavigationGuardProvider>,
      );
      act(() => useDashboardStore.getState().renamePage(0, "Dirty"));

      await userEvent.click(screen.getByRole("link", { name: "Sales" }));
      const stay = screen.getByRole("button", { name: "Stay" });
      stay.focus();
      askAgain();
      await userEvent.click(stay);

      expect(screen.getByRole("link", { name: "Sales" })).toHaveFocus();
    },
  );
});

describe("DashboardWorkspace — the Dashboards crumb in edit mode", () => {
  beforeEach(() => {
    pathname = "/d1/edit";
    mockPush.mockClear();
  });

  it("goes to the list at once when nothing is unsaved", async () => {
    render(
      <NavigationGuardProvider>
        <DashboardWorkspace id="d1" editMode={true} />
      </NavigationGuardProvider>,
    );
    await userEvent.click(screen.getByRole("link", { name: "Dashboards" }));
    expect(mockPush).toHaveBeenCalledWith("/");
  });

  describe("Cancel button (#2352)", () => {
    const renderGuarded = () =>
      render(
        <NavigationGuardProvider>
          <DashboardWorkspace id="d1" editMode={true} />
        </NavigationGuardProvider>,
      );

    it("leaves at once when nothing changed", async () => {
      renderGuarded();
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(mockPush).toHaveBeenCalledWith("/d1", { scroll: false });
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("asks first when edits are unsaved; Stay keeps them", async () => {
      renderGuarded();
      act(() => useDashboardStore.getState().renamePage(0, "Dirty"));
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "Leave without saving",
      );
      await userEvent.click(screen.getByRole("button", { name: "Stay" }));
      expect(mockPush).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(useDashboardStore.getState()._dirty).toBe(true);
    });

    describe("while a save is in flight", () => {
      beforeEach(() => {
        mockSavePending = true;
      });
      afterEach(() => {
        mockSavePending = false;
      });

      it("Cancel is disabled and Cmd+E does not open the dialog", () => {
        renderGuarded();
        act(() => useDashboardStore.getState().renamePage(0, "Dirty"));
        expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
        fireEvent.keyDown(document, { key: "e", metaKey: true });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(mockPush).not.toHaveBeenCalled();
      });
    });

    it("Leave goes to view mode", async () => {
      // The guard leaves by a full-page navigation, which jsdom cannot do.
      const original = window.location;
      const loc = { href: "" };
      Object.defineProperty(window, "location", {
        value: loc,
        configurable: true,
      });
      try {
        renderGuarded();
        act(() => useDashboardStore.getState().renamePage(0, "Dirty again"));
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await userEvent.click(
          screen.getByRole("button", { name: "Leave without saving" }),
        );
        expect(loc.href).toBe("/d1");
      } finally {
        Object.defineProperty(window, "location", {
          value: original,
          configurable: true,
        });
      }
    });
  });

  it("asks first (Stay) when edits are unsaved, and does not go yet", async () => {
    render(
      <NavigationGuardProvider>
        <DashboardWorkspace id="d1" editMode={true} />
      </NavigationGuardProvider>,
    );
    act(() => useDashboardStore.getState().renamePage(0, "Dirty"));

    await userEvent.click(screen.getByRole("link", { name: "Dashboards" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stay" })).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

// ── #2353: undo and redo in edit mode ─────────────────────────────────
describe("DashboardWorkspace undo and redo (#2353)", () => {
  const store = () => useDashboardStore.getState();
  const undoKey = (target: Element | Document = document) =>
    fireEvent.keyDown(target, { key: "z", metaKey: true });
  const renameFirstPage = () =>
    fireEvent.click(screen.getByTestId("tab-rename"));
  const refetchAt = (version: number) => {
    const next = makeDashboard();
    next.version = version;
    dashboard = next;
  };

  it("Cmd+Z undoes a rename and Cmd+Shift+Z redoes it", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    undoKey();
    expect(store().layout.pages[0].title).toBe("Page 1");
    fireEvent.keyDown(document, { key: "z", metaKey: true, shiftKey: true });
    expect(store().layout.pages[0].title).toBe("Renamed");
  });

  it("Cmd+Z in a text field changes nothing", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    undoKey(input);
    input.remove();
    expect(store().layout.pages[0].title).toBe("Renamed");
  });

  it("Cmd+Z with focus inside a dialog changes nothing", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    const button = dialog.appendChild(document.createElement("button"));
    button.focus();
    undoKey(button);
    dialog.remove();
    expect(store().layout.pages[0].title).toBe("Renamed");
  });

  it("Cmd+Z with the widget editor open changes nothing", async () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    await userEvent.click(screen.getByText("Add Widget"));
    undoKey();
    expect(store().layout.pages[0].title).toBe("Renamed");
  });

  it("leaving edit mode empties the history", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    expect(store().canUndo()).toBe(true);
    rerender(<DashboardWorkspace id="d1" editMode={false} />);
    expect(store().canUndo()).toBe(false);
  });

  it("Save keeps the history through the refetch that follows it", async () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    mockMutateAsync.mockResolvedValueOnce({ version: 2 });
    await userEvent.click(screen.getByText("Save"));
    refetchAt(2);
    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    expect(store().canUndo()).toBe(true);
    act(() => store().undo());
    expect(store().hasUnsavedChanges()).toBe(true);
  });

  it("an edit made while Save is pending stays unsaved", async () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    let resolveSave: (v: unknown) => void = () => {};
    mockMutateAsync.mockReturnValueOnce(
      new Promise((r) => {
        resolveSave = r;
      }),
    );
    await userEvent.click(screen.getByText("Save"));
    act(() => store().addPage());
    await act(async () => resolveSave({ version: 2 }));
    expect(store().hasUnsavedChanges()).toBe(true);
  });

  it("a Public toggle answer that skips a version is not adopted", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);
    fireEvent.click(screen.getByTestId("toggle-public"));
    const options = mockMutateAsync.mock.calls[0][1] as {
      onSuccess: (r: unknown) => void;
    };
    act(() => options.onSuccess({ version: 3 }));
    const theirs = makeDashboard();
    theirs.version = 3;
    theirs.layoutJson.pages[0].title = "Theirs";
    dashboard = theirs;
    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    expect(store().layout.pages[0].title).toBe("Theirs");
  });

  it("the Public toggle keeps the history through its refetch", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    fireEvent.click(screen.getByTestId("toggle-public"));
    const options = mockMutateAsync.mock.calls[0][1] as {
      onSuccess: (r: unknown) => void;
    };
    act(() => options.onSuccess({ version: 2 }));
    refetchAt(2);
    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    expect(store().canUndo()).toBe(true);
  });

  it("undoing back to clean applies a version another user saved meanwhile", () => {
    pathname = "/d1/edit";
    const { rerender } = render(<DashboardWorkspace id="d1" editMode={true} />);
    renameFirstPage();
    const bumped = makeDashboard();
    bumped.version = 2;
    bumped.layoutJson.pages[0].title = "Server v2";
    dashboard = bumped;
    rerender(<DashboardWorkspace id="d1" editMode={true} />);
    expect(store().layout.pages[0].title).toBe("Renamed");
    act(() => store().undo());
    expect(store().layout.pages[0].title).toBe("Server v2");
  });

  // ── #2628: the gate reads the layout the chips are drawn from ────────
  it("counts a selector switched to optional in the edit draft before it is saved", () => {
    pathname = "/d1/edit";
    render(<DashboardWorkspace id="d1" editMode={true} />);
    expect(useParameterStore.getState().optionalNames.has("hotel")).toBe(false);

    const draft = structuredClone(useDashboardStore.getState().layout);
    draft.pages[0].widgets.push({
      id: "sel",
      chartType: "parameter-select",
      connectionId: "",
      query: "",
      settings: { chartOptions: { parameterName: "hotel", optional: true } },
    });
    act(() => useDashboardStore.getState().setLayout(draft));

    expect(useParameterStore.getState().optionalNames.get("hotel")).toBe("All");
  });
});
