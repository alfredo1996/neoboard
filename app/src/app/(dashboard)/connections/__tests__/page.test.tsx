import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { QueueFullError } from "@/lib/api/api-client";
import { useConnectionStatusStore } from "@/stores/connection-status-store";
import {
  MockDialog,
  MockDialogContent,
} from "@/__tests__/helpers/dialog-mocks";

/**
 * #2168 — the Connections page tests on arrival what this tab has not tested
 * in 5 minutes, through the same three-at-a-time run as "Test all" (#1426),
 * and refreshes while it stays visible.
 */

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

interface Row {
  id: string;
  name: string;
  type: string;
  visibility: "private" | "shared";
  isOwner: boolean;
  widgetCount?: number;
}

let mockRole: string | undefined = "creator";
let mockCanWrite: boolean | undefined;
let mockSessionStatus = "authenticated";
let mockConnections: Row[] = [];
let mockConnectionsLoading = false;
/** What the delete dialog reads to offer "Re-assign widgets…" (#1905). */
let mockUsage:
  | {
      widgetCount: number;
      dashboards: { id: string; name: string; widgetCount: number }[];
      tools: string[];
    }
  | undefined;

// What GET /api/connectors serves (#1899). Fixture connectors only: the page
// must work for a connector nothing in app/ has heard of.
const ICON = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>';
const INSTALLED = [
  { type: "any", label: "Any", category: "database", fields: [] },
  {
    type: "acme-sheets",
    label: "Acme Sheets",
    category: "file",
    iconSvg: ICON,
    fields: [
      {
        key: "uri",
        label: "Workbook",
        type: "uri",
        group: "connection",
        placeholder: "acme://host/book",
        protocols: ["acme:"],
      },
      {
        key: "pageSize",
        label: "Page Size",
        type: "number",
        group: "advanced",
      },
    ],
  },
];
let mockConnectors: {
  data: typeof INSTALLED | undefined;
  isLoading: boolean;
  isError: boolean;
};
const mockRefetch = vi.fn();
const mockTest = vi.fn();
const mockTestInline = vi.fn();
const mockToast = vi.fn();
const mockUpdate = vi.fn();
const mockCreate = vi.fn();
const mockDeleteConn = vi.fn();
const mockReassignConn = vi.fn();
const mockConnectionConfig = vi.fn();

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { role: mockRole, canWrite: mockCanWrite } },
    status: mockSessionStatus,
  }),
}));

vi.mock("@/hooks/use-connections", () => {
  const idle = () => ({
    mutateAsync: vi.fn(),
    mutate: vi.fn(),
    isPending: false,
  });
  return {
    useConnections: () => ({
      data: mockConnections,
      isLoading: mockConnectionsLoading,
    }),
    useConnectionUsage: () => ({ data: mockUsage, isLoading: false }),
    // What the edit and Duplicate dialogs pre-fill from (#1901).
    useConnectionConfig: (id?: string) => ({
      data: mockConnectionConfig(id),
      isLoading: false,
    }),
    useCreateConnection: () => ({ ...idle(), mutateAsync: mockCreate }),
    useUpdateConnection: () => ({ ...idle(), mutateAsync: mockUpdate }),
    useDeleteConnection: () => ({ ...idle(), mutateAsync: mockDeleteConn }),
    useReassignConnection: () => ({
      ...idle(),
      mutateAsync: mockReassignConn,
    }),
    useTestInlineConnection: () => ({ ...idle(), mutateAsync: mockTestInline }),
    useTestConnection: () => ({ mutateAsync: mockTest }),
  };
});

vi.mock("@/hooks/use-connectors", () => {
  const useConnectors = () => ({ ...mockConnectors, refetch: mockRefetch });
  return {
    useConnectors,
    useConnector: (type?: string | null) =>
      mockConnectors.data?.find((c) => c.type === type),
  };
});

vi.mock("@neoboard/components", async () => {
  const { FieldStub } = await import("@/__tests__/helpers/field-stub");
  const Box = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  );
  const Button = ({
    children,
    onClick,
    disabled,
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
  const { controlSizes, fieldBaseClasses } =
    await import("@neoboard/components/ui");
  return {
    Field: FieldStub,
    controlSizes,
    fieldBaseClasses,
    Button,
    LoadingButton: Button,
    Input: ({ id, placeholder }: { id?: string; placeholder?: string }) => (
      <input id={id} placeholder={placeholder} />
    ),
    Label: Box,
    Switch: () => null,
    Skeleton: () => <div data-testid="skeleton" />,
    PasswordInput: () => null,
    // The form renders this once per group (name, connection, advanced,
    // advanced booleans, maxRows), so the fill button is keyed by the first
    // field it was handed — a fixed id matched five elements. It fills the
    // fields it was GIVEN: naming uri/username/password here would be this
    // suite asserting a built-in connector's shape (#1901).
    DynamicConnectionFields: ({
      fields,
      onChange,
    }: {
      fields: { name: string; label: string; placeholder?: string }[];
      onChange: (name: string, value: string) => void;
    }) => (
      <>
        <ul data-testid="connection-fields">
          {fields.map((f) => (
            <li key={f.label}>{f.label}</li>
          ))}
        </ul>
        <button
          data-testid={`fill-${fields[0]?.name ?? "none"}`}
          // The field's own placeholder, so a value satisfies whatever the
          // connector declared — a literal "typed" fails a uri field with
          // protocols, and the form then refuses to submit.
          onClick={() =>
            fields.forEach((f) => onChange(f.name, f.placeholder ?? "typed"))
          }
        />
      </>
    ),
    // Renders its description while open, the way Dialog below does — the
    // delete dialog is where "Re-assign widgets…" lives. Hands focus back
    // after the render that closes it, as Radix does.
    ConfirmDialog: function ConfirmDialog({
      open,
      consequences,
      onOpenChange,
      onConfirm,
      action,
      object,
      returnFocusTo,
    }: {
      open: boolean;
      consequences?: React.ReactNode;
      onOpenChange: (open: boolean) => void;
      onConfirm: () => void;
      action: string;
      object?: string;
      returnFocusTo?: HTMLElement | null;
    }) {
      const wasOpen = React.useRef(open);
      React.useEffect(() => {
        if (wasOpen.current && !open) returnFocusTo?.focus();
        wasOpen.current = open;
      });
      return open ? (
        <div role="alertdialog">
          {consequences}
          <button onClick={() => onOpenChange(false)}>Cancel</button>
          <button
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {object ? `${action} ${object}` : action}
          </button>
        </div>
      ) : null;
    },
    Dialog: MockDialog,
    DialogContent: MockDialogContent,
    DialogHeader: Box,
    DialogTitle: Box,
    DialogDescription: Box,
    DialogFooter: Box,
    Alert: Box,
    AlertDescription: Box,
    EmptyState: ({
      title,
      description,
      action,
    }: {
      title: string;
      description?: string;
      action?: React.ReactNode;
    }) => (
      <div>
        {title}
        <p>{description}</p>
        {action}
      </div>
    ),
    LoadingOverlay: Box,
    Tag: Box,
    Status: Box,
    // The menu's items render in place: jsdom cannot open a Radix menu.
    DropdownMenu: Box,
    DropdownMenuTrigger: ({ children }: { children?: React.ReactNode }) =>
      children,
    DropdownMenuContent: Box,
    DropdownMenuSeparator: () => <hr />,
    DropdownMenuItem: ({
      children,
      onClick,
    }: {
      children?: React.ReactNode;
      onClick?: () => void;
    }) => (
      <button role="menuitem" onClick={onClick}>
        {children}
      </button>
    ),
    useToast: () => ({ toast: mockToast }),
    focusedMenuTrigger: () => menuTrigger,
  };
});

import ConnectionsPage from "../page";

// What `focusedMenuTrigger()` finds: the card's "Connection actions" button.
const menuTrigger = document.body.appendChild(document.createElement("button"));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function rows(count: number, over: Partial<Row> = {}): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `c${i + 1}`,
    name: `conn-${i + 1}`,
    type: "any",
    visibility: "private" as const,
    isOwner: true,
    widgetCount: 0,
    ...over,
  }));
}

/** Probes the test settles by hand, keyed by connection id. */
function manualProbes() {
  const settle = new Map<string, (result: unknown) => void>();
  const fail = new Map<string, (error: unknown) => void>();
  mockTest.mockImplementation(
    ({ id }: { id: string }) =>
      new Promise((resolve, reject) => {
        settle.set(id, resolve);
        fail.set(id, reject);
      }),
  );
  return { settle, fail };
}

/** A connection's row: the kit's `<tr>` that holds its name. */
const rowOf = (name: string) =>
  within(screen.getByText(name).closest("tr") as HTMLElement);

/** Clicks one of a row's "⋯" menu actions. */
const pick = (
  name: string,
  action: "Test" | "Edit" | "Duplicate" | "Delete",
) => {
  const labels = { Test: "Test Connection", Delete: "Delete…" } as Record<
    string,
    string
  >;
  const label = labels[action] ?? action;
  fireEvent.click(rowOf(name).getByRole("menuitem", { name: label }));
};

const STATES: Record<string, string> = {
  Connected: "connected",
  "Can't connect": "error",
  "Checking…": "connecting",
  "Not checked": "unknown",
};
/** The state a row's status cell shows, read off its words. */
const statusOf = (name: string) =>
  STATES[rowOf(name).getByRole("status").textContent ?? ""];

/** The labels of every field the dialog renders, in order. */
const fieldGroups = (dialog: ReturnType<typeof within>) =>
  dialog.getAllByTestId("connection-fields").flatMap((group: HTMLElement) =>
    within(group)
      .queryAllByRole("listitem")
      .map((item) => item.textContent),
  );

const flush = () => act(async () => {});

// The tab's visibility, which gates the arrival run (#2168).
let visibility: DocumentVisibilityState = "hidden";
Object.defineProperty(document, "visibilityState", {
  configurable: true,
  get: () => visibility,
});
const showTab = () =>
  act(async () => {
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });

beforeEach(() => {
  vi.resetAllMocks();
  mockRole = "creator";
  mockCanWrite = undefined;
  mockSessionStatus = "authenticated";
  mockConnections = [];
  mockConnectionsLoading = false;
  mockUsage = undefined;
  mockDeleteConn.mockResolvedValue({});
  mockConnectors = { data: INSTALLED, isLoading: false, isError: false };
  useConnectionStatusStore.getState().reset();
  // A background tab: the rest of the suite probes only what it clicks.
  visibility = "hidden";
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ConnectionsPage — first load (#2224)", () => {
  it("shows no empty state while the list is still loading", () => {
    mockConnectionsLoading = true;
    render(<ConnectionsPage />);
    expect(screen.queryByText("No connections yet")).toBeNull();
  });
});

describe("ConnectionsPage — arrival (#2168)", () => {
  it("tests every probeable connection three at a time, as a batch, and starts no second run", async () => {
    visibility = "visible";
    mockConnections = rows(4);
    const { settle } = manualProbes();
    render(<ConnectionsPage />);
    await flush();
    await showTab(); // a second trigger while the run is in flight

    expect(mockTest.mock.calls.map(([input]) => input)).toEqual(
      ["c1", "c2", "c3"].map((id) => ({ id, batch: true })),
    );
    // Nothing known yet: progress is all there is to show.
    expect(statusOf("conn-1")).toBe("connecting");
    await act(async () => settle.get("c1")!({ success: true }));
    expect(mockTest).toHaveBeenCalledTimes(4);
    expect(mockTest).toHaveBeenLastCalledWith({ id: "c4", batch: true });
  });

  // #1544: a run nobody asked for must not flicker a known badge (a live
  // region) through "Checking…", nor hide its error while it runs.
  it("a refresh keeps each known badge and its error until its result lands, and starts no second run", async () => {
    vi.useFakeTimers();
    visibility = "visible";
    mockConnections = rows(2);
    const store = useConnectionStatusStore.getState();
    store.setStatus("c1", "connected", undefined, 0);
    store.setStatus("c2", "error", "refused", 0);
    const { settle } = manualProbes();
    render(<ConnectionsPage />);
    await flush();
    // Still in flight 5 minutes on: its rows are stale again, but the run
    // has not ended, so no second one starts over it.
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));

    expect(mockTest).toHaveBeenCalledTimes(2);
    expect(statusOf("conn-1")).toBe("connected");
    expect(statusOf("conn-2")).toBe("error");
    expect(useConnectionStatusStore.getState().getError("c2")).toBe("refused");

    await act(async () => settle.get("c2")!({ success: true }));
    expect(statusOf("conn-2")).toBe("connected");
  });

  it("waits 5 minutes before retrying a connection the server turned away", async () => {
    vi.useFakeTimers();
    visibility = "visible";
    mockConnections = rows(1);
    mockTest.mockRejectedValue(new QueueFullError("queue full", 2000));
    render(<ConnectionsPage />);
    await flush();
    expect(mockTest).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(mockTest).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
    expect(mockTest).toHaveBeenCalledTimes(2);
  });

  it("a remount mid-run shows that run's progress, with Test all disabled", async () => {
    visibility = "visible";
    mockConnections = rows(2);
    const { settle } = manualProbes();
    render(<ConnectionsPage />).unmount();
    await flush();
    render(<ConnectionsPage />);
    await flush();

    expect(mockTest).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("button", { name: /Tested 0 of 2/ }),
    ).toBeDisabled();
    await act(async () => {
      for (const id of ["c1", "c2"]) settle.get(id)!({ success: true });
    });
    expect(screen.getByRole("button", { name: "Test all" })).toBeEnabled();
  });

  it("re-tests nothing on a revisit, and refreshes once results are 5 minutes old", async () => {
    vi.useFakeTimers();
    visibility = "visible";
    mockConnections = rows(2);
    mockTest.mockResolvedValue({ success: true });
    render(<ConnectionsPage />).unmount();
    await flush();
    render(<ConnectionsPage />);
    await flush();
    expect(mockTest).toHaveBeenCalledTimes(2);

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(mockTest).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["the connector descriptors", () => (mockConnectors.data = undefined)],
    ["the role", () => (mockSessionStatus = "loading")],
  ])("waits for %s before its arrival run", async (_, loading) => {
    visibility = "visible";
    mockConnections = rows(1);
    mockTest.mockResolvedValue({ success: true });
    loading();
    const view = render(<ConnectionsPage />);
    await flush();
    expect(mockTest).not.toHaveBeenCalled();

    mockConnectors.data = INSTALLED;
    mockSessionStatus = "authenticated";
    view.rerender(<ConnectionsPage />);
    await flush();
    expect(mockTest).toHaveBeenCalledExactlyOnceWith({ id: "c1", batch: true });
  });

  it("a hidden tab tests nothing until it is shown", async () => {
    mockConnections = rows(1);
    mockTest.mockResolvedValue({ success: true });
    render(<ConnectionsPage />);
    await flush();
    expect(mockTest).not.toHaveBeenCalled();

    await showTab();
    expect(mockTest).toHaveBeenCalledExactlyOnceWith({ id: "c1", batch: true });
    expect(statusOf("conn-1")).toBe("connected");
  });

  it("a busy automatic run keeps each row's badge and its age, and toasts nothing", async () => {
    visibility = "visible";
    mockConnections = rows(2);
    useConnectionStatusStore.getState().setStatus("c2", "error", "refused", 0);
    mockTest.mockRejectedValue(new QueueFullError("queue full", 2000));
    render(<ConnectionsPage />);
    await flush();

    expect(mockTest).toHaveBeenCalledTimes(2);
    expect(statusOf("conn-1")).toBe("unknown");
    expect(statusOf("conn-2")).toBe("error");
    expect(useConnectionStatusStore.getState().testedAt.c2).toBe(0);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("offers Test all, enabled, without being asked", () => {
    mockConnections = rows(2);
    render(<ConnectionsPage />);
    expect(screen.getByRole("button", { name: "Test all" })).toBeEnabled();
  });

  it("offers no Test all when nothing on the page is the user's to probe", () => {
    mockConnections = rows(2, { isOwner: false, visibility: "shared" });
    render(<ConnectionsPage />);
    expect(screen.queryByRole("button", { name: "Test all" })).toBeNull();
  });
});

describe("ConnectionsPage — single Test (#1426)", () => {
  it("probes that one connection, as an interactive request", async () => {
    mockConnections = rows(3);
    mockTest.mockResolvedValue({ success: true });
    render(<ConnectionsPage />);

    pick("conn-2", "Test");
    await flush();

    expect(mockTest).toHaveBeenCalledExactlyOnceWith({ id: "c2" });
    expect(statusOf("conn-2")).toBe("connected");
    expect(statusOf("conn-1")).toBe("unknown");
  });

  it("says the server is busy — not that the connection failed — on backpressure", async () => {
    mockConnections = rows(1);
    mockTest.mockRejectedValue(new QueueFullError("queue full", 2000));
    render(<ConnectionsPage />);

    pick("conn-1", "Test");
    await flush();

    expect(statusOf("conn-1")).toBe("unknown");
    expect(mockToast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: "Server busy", variant: "pending" }),
    );
  });

  it("keeps a verdict it already had when a re-test is turned away", async () => {
    mockConnections = rows(1);
    useConnectionStatusStore.getState().setStatus("c1", "error", "refused");
    mockTest.mockRejectedValue(new QueueFullError("queue full", 2000));
    render(<ConnectionsPage />);

    pick("conn-1", "Test");
    await flush();

    // A busy server is no information: it must not erase what was known.
    expect(statusOf("conn-1")).toBe("error");
    expect(useConnectionStatusStore.getState().getError("c1")).toBe("refused");
  });

  it("still reports any other failure as an error", async () => {
    mockConnections = rows(1);
    mockTest.mockRejectedValue(new Error("Not found"));
    render(<ConnectionsPage />);

    pick("conn-1", "Test");
    await flush();

    expect(statusOf("conn-1")).toBe("error");
    expect(mockToast).not.toHaveBeenCalled();
  });
});

describe("ConnectionsPage — Test all (#1426)", () => {
  it("probes only what the user may probe: owned connections, not shared ones (#1545)", async () => {
    mockConnections = [
      ...rows(2),
      { ...rows(1)[0], id: "s1", name: "shared-1", isOwner: false },
      { ...rows(1)[0], id: "s2", name: "shared-2", isOwner: false },
    ];
    mockTest.mockResolvedValue({ success: true });
    render(<ConnectionsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Test all" }));
    await flush();

    expect(mockTest.mock.calls.map(([input]) => input)).toEqual([
      { id: "c1", batch: true },
      { id: "c2", batch: true },
    ]);
    expect(statusOf("shared-1")).toBe("unknown");
    expect(statusOf("shared-2")).toBe("unknown");
  });

  it("probes every connection for an admin", async () => {
    mockRole = "admin";
    mockConnections = [
      ...rows(1),
      { ...rows(1)[0], id: "o1", name: "other-1", isOwner: false },
    ];
    mockTest.mockResolvedValue({ success: true });
    render(<ConnectionsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Test all" }));
    await flush();

    expect(mockTest.mock.calls.map(([input]) => input.id)).toEqual([
      "c1",
      "o1",
    ]);
  });

  it("runs three at a time, updates each row as its result lands, and shows progress", async () => {
    mockConnections = rows(7);
    const { settle } = manualProbes();
    render(<ConnectionsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Test all" }));
    await flush();

    // Three in flight, never seven.
    expect(mockTest).toHaveBeenCalledTimes(3);
    const running = screen.getByRole("button", { name: /Tested 0 of 7/ });
    expect(running).toBeDisabled();
    expect(statusOf("conn-1")).toBe("connecting");
    expect(statusOf("conn-4")).toBe("unknown");

    // conn-1 hangs. Its neighbours land, their rows update at once, and the
    // freed slots go to the next two — the hang holds one slot, not the run.
    await act(async () => {
      settle.get("c2")!({ success: true });
      settle.get("c3")!({ success: false, error: "refused" });
    });
    expect(statusOf("conn-2")).toBe("connected");
    expect(statusOf("conn-3")).toBe("error");
    expect(statusOf("conn-1")).toBe("connecting");
    expect(mockTest).toHaveBeenCalledTimes(5);
    expect(
      screen.getByRole("button", { name: /Tested 2 of 7/ }),
    ).toBeDisabled();

    await act(async () => {
      for (const id of ["c4", "c5"]) settle.get(id)!({ success: true });
    });
    await act(async () => {
      for (const id of ["c6", "c7", "c1"]) settle.get(id)!({ success: true });
    });

    expect(mockTest).toHaveBeenCalledTimes(7);
    expect(screen.getByRole("button", { name: "Test all" })).toBeEnabled();
    for (const c of mockConnections) {
      expect(statusOf(c.name)).toMatch(/connected|error/);
    }
  });

  it("shows progress over a known badge: the user asked for this run", async () => {
    mockConnections = rows(1);
    useConnectionStatusStore.getState().setStatus("c1", "connected");
    manualProbes();
    render(<ConnectionsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Test all" }));
    await flush();

    expect(statusOf("conn-1")).toBe("connecting");
  });

  it("reports busy once for the whole run, and leaves those rows unchecked", async () => {
    mockConnections = rows(4);
    mockTest.mockImplementation(({ id }: { id: string }) =>
      id === "c1" || id === "c3"
        ? Promise.reject(new QueueFullError("queue full", 2000))
        : Promise.resolve({ success: true }),
    );
    render(<ConnectionsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Test all" }));
    await flush();

    expect(statusOf("conn-1")).toBe("unknown");
    expect(statusOf("conn-2")).toBe("connected");
    expect(statusOf("conn-3")).toBe("unknown");
    expect(mockToast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        title: "Server busy",
        description: expect.stringContaining("2 connections"),
      }),
    );
  });
});

describe("ConnectionsPage — connector facts come from the descriptors (#1899)", () => {
  it("a connection whose connector is not installed says so, and can only be deleted", () => {
    mockConnections = rows(1, { name: "orphan", type: "uninstalled" });
    render(<ConnectionsPage />);

    const row = rowOf("orphan");
    expect(
      row.getByText("uninstalled — connector not installed"),
    ).toBeInTheDocument();
    expect(row.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Delete…",
    ]);
    expect(row.queryByRole("link", { name: "Model" })).toBeNull();
  });

  it("leaves a not-installed connection out of Test all", async () => {
    mockConnections = [
      ...rows(1),
      { ...rows(1)[0], id: "gone", name: "orphan", type: "uninstalled" },
    ];
    mockTest.mockResolvedValue({ success: true });
    render(<ConnectionsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Test all" }));
    await flush();

    expect(mockTest.mock.calls.map(([input]) => input.id)).toEqual(["c1"]);
  });

  it("passes no verdict before the descriptors arrive, or when they cannot be loaded", () => {
    mockConnections = rows(1, { type: "uninstalled" });
    mockConnectors = { data: undefined, isLoading: false, isError: true };
    render(<ConnectionsPage />);

    expect(rowOf("conn-1").getByText("uninstalled")).toBeInTheDocument();
    expect(
      rowOf("conn-1").getByRole("menuitem", { name: "Test Connection" }),
    ).toBeEnabled();
  });

  it("builds the type picker, the dialog title and the form from the picked connector", () => {
    render(<ConnectionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "New connection" }));

    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Choose Connection Type")).toBeInTheDocument();
    fireEvent.click(dialog.getByTestId("pick-acme-sheets"));

    expect(dialog.getByText("New Acme Sheets Connection")).toBeInTheDocument();
    // The app's name field, then the descriptor's `connection` group; the
    // advanced group waits inside its collapsed section (#1901).
    expect(fieldGroups(dialog)).toEqual(["Name", "Workbook"]);
  });

  // #1903: the app has no example of its own to offer — it would be an example
  // of some connector it is not supposed to know.
  it("a failed Test's hint carries the picked connector's own example", async () => {
    mockTestInline.mockResolvedValue({
      success: false,
      code: "bad_uri",
      error: "rejected",
    });
    render(<ConnectionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "New connection" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByTestId("pick-acme-sheets"));
    // This suite's own installed connector declares one connection field,
    // "uri" — the fill button is keyed by it, not by a built-in's key.
    fireEvent.click(dialog.getByTestId("fill-uri"));

    await act(async () => {
      fireEvent.click(dialog.getByRole("button", { name: "Test Connection" }));
    });

    expect(mockTestInline).toHaveBeenCalledOnce();
    expect(dialog.getByText("rejected")).toBeInTheDocument();
    expect(dialog.getByText(/acme:\/\/host\/book/)).toBeInTheDocument();
  });

  it("shows an error with a retry when the connectors cannot be loaded — no fallback type", () => {
    mockConnectors = { data: undefined, isLoading: false, isError: true };
    render(<ConnectionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "New connection" }));

    const dialog = within(screen.getByRole("dialog"));
    expect(
      dialog.getByText(/could not load the available connectors/i),
    ).toBeInTheDocument();
    expect(dialog.queryByTestId(/^pick-/)).toBeNull();

    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("edits through the same generated form, pre-filled from that connection's stored config", () => {
    mockConnections = rows(1, { name: "sheets", type: "acme-sheets" });
    render(<ConnectionsPage />);

    pick("sheets", "Edit");

    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Edit sheets")).toBeInTheDocument();
    expect(mockConnectionConfig).toHaveBeenCalledWith("c1");
    // Edit opens collapsed like create (#2338); the descriptor's group and the
    // app's own row cap show once the section is opened.
    fireEvent.click(dialog.getByRole("button", { name: /Advanced Settings/ }));
    expect(fieldGroups(dialog)).toEqual([
      "Name",
      "Workbook",
      "Page Size",
      "Max Rows per Query",
    ]);
  });

  it("duplicates into a new connection of the source's type, pre-filled from it", () => {
    mockConnections = rows(1, { name: "sheets", type: "acme-sheets" });
    render(<ConnectionsPage />);

    pick("sheets", "Duplicate");

    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("New Acme Sheets Connection")).toBeInTheDocument();
    expect(mockConnectionConfig).toHaveBeenCalledWith("c1");
  });

  it("after a save: closes the dialog, says so, and tests that one connection", async () => {
    mockConnections = rows(1, { name: "sheets", type: "acme-sheets" });
    mockUpdate.mockResolvedValue({ id: "c1" });
    mockTest.mockResolvedValue({ success: true });
    render(<ConnectionsPage />);

    pick("sheets", "Edit");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();

    expect(mockUpdate).toHaveBeenCalledExactlyOnceWith({
      id: "c1",
      name: "sheets",
      config: {},
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockToast).toHaveBeenCalledWith({ title: "Connection updated" });
    expect(mockTest).toHaveBeenCalledExactlyOnceWith({ id: "c1" });
    expect(statusOf("sheets")).toBe("connected");
  });
});

// #2419 (F2): a connection's tools go with it, so the dialog names them and
// the delete is sent as confirmed (`force`), which the server refuses without.
describe("ConnectionsPage — the delete dialog names the tools that go with the connection (F2)", () => {
  it("lists them when no widget uses it, and sends the delete as forced", async () => {
    mockConnections = rows(1, { name: "source" });
    mockUsage = { widgetCount: 0, dashboards: [], tools: ["saved_actors"] };
    render(<ConnectionsPage />);
    pick("source", "Delete");
    expect(screen.getByText("saved_actors")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete connection" }));
    await flush();
    expect(mockDeleteConn).toHaveBeenCalledWith({ id: "c1", force: true });
  });
});

// #1905: the re-assign dialog used to interpolate the raw type, so a user was
// asked to "Pick a acme-sheets connection". It names the connector by the
// label its descriptor declares — the only place a label comes from.
describe("ConnectionsPage — re-assign names the connector by its label (#1905)", () => {
  function openReassign() {
    mockUsage = {
      widgetCount: 2,
      dashboards: [{ id: "d1", name: "Budget", widgetCount: 2 }],
      tools: [],
    };
    render(<ConnectionsPage />);
    pick("source", "Delete");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Re-assign widgets to another connection…",
      }),
    );
    return screen.getByRole("dialog");
  }

  it("hides the Re-assign button from a user without write, whose call the server refuses (#2313)", () => {
    mockCanWrite = false;
    mockConnections = rows(1, { name: "source" });
    mockUsage = {
      widgetCount: 2,
      dashboards: [{ id: "d1", name: "Budget", widgetCount: 2 }],
      tools: [],
    };
    render(<ConnectionsPage />);
    pick("source", "Delete");
    expect(screen.getByText(/will stop loading/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "Re-assign widgets to another connection…",
      }),
    ).toBeNull();
  });

  it("offers the other connections of the same connector, by its label", () => {
    mockConnections = [
      ...rows(1, { name: "source", type: "acme-sheets" }),
      { ...rows(1)[0], id: "c2", name: "target", type: "acme-sheets" },
    ];

    const dialog = openReassign();

    expect(dialog).toHaveTextContent("Pick another Acme Sheets connection");
    expect(dialog).not.toHaveTextContent("acme-sheets");
  });

  it("gives the target select the field fill (#2383)", () => {
    mockConnections = [
      ...rows(1, { name: "source", type: "acme-sheets" }),
      { ...rows(1)[0], id: "c2", name: "target", type: "acme-sheets" },
    ];
    openReassign();
    expect(document.getElementById("reassign-target")).toHaveClass(
      "bg-field",
      "border-input",
    );
  });

  it("says so by label when there is none to move to", () => {
    mockConnections = rows(1, { name: "source", type: "acme-sheets" });

    const dialog = openReassign();

    expect(dialog).toHaveTextContent("No other Acme Sheets connection");
    expect(dialog).not.toHaveTextContent("acme-sheets");
  });

  it("falls back to the type when the connector is not installed", () => {
    mockConnections = rows(1, { name: "source", type: "uninstalled" });

    const dialog = openReassign();

    // Nothing else could name it: the descriptor is gone.
    expect(dialog).toHaveTextContent("No other uninstalled connection");
  });

  // #2125: no Trigger here either. The card's menu button started the flow.
  it("Cancel hands focus back to the card's menu button (#2125)", () => {
    mockConnections = rows(1, { name: "source" });
    const cancel = within(openReassign()).getByRole("button", {
      name: "Cancel",
    });
    cancel.focus(); // where Radix puts it on open

    fireEvent.click(cancel);

    expect(menuTrigger).toHaveFocus();
  });
});

// #2146: the add, edit and Duplicate dialog has no Trigger either.
it.each([
  [
    "New connection",
    true,
    () => screen.getByRole("button", { name: "New connection" }),
  ],
  ["Edit sheets", false, () => menuTrigger],
  ["Duplicate sheets", false, () => menuTrigger],
])(
  "Cancel after %s hands focus back to its opener (#2146)",
  (opener, picks, target) => {
    menuTrigger.blur();
    mockConnections = rows(1, { name: "sheets", type: "acme-sheets" });
    render(<ConnectionsPage />);

    if (picks) fireEvent.click(screen.getByRole("button", { name: opener }));
    else pick("sheets", opener.split(" ")[0] as "Edit" | "Duplicate");
    const dialog = within(screen.getByRole("dialog"));
    if (picks) fireEvent.click(dialog.getByTestId("pick-acme-sheets"));
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));

    expect(target()).toHaveFocus();
  },
);

// #2254: opening a connection from its name has no menu: focus goes back to the
// name, not to the heading.
it("Cancel after opening a connection from its name hands focus back to that name", () => {
  menuTrigger.blur();
  mockConnections = rows(1, { name: "sheets", type: "acme-sheets" });
  render(<ConnectionsPage />);
  const name = screen.getByRole("button", { name: "sheets" });

  fireEvent.click(name);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );

  expect(name).toHaveFocus();
});

// #2146: the empty state and its button leave once the list refetches, which
// is after the dialog has closed: focus lands on the heading, not the button.
it("a create from the empty state puts focus on the heading (#2146)", async () => {
  mockCreate.mockResolvedValue({ id: "c9" });
  mockTest.mockResolvedValue({ success: true });
  render(<ConnectionsPage />);

  fireEvent.click(
    screen.getByRole("button", { name: "Create your first connection" }),
  );
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByTestId("pick-any"));
  fireEvent.click(dialog.getByTestId("fill-name"));
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));
  await flush();

  expect(mockCreate).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("heading", { name: "Connections" })).toHaveFocus();
});

describe("ConnectionsPage — success is confirmed (#2337)", () => {
  it("a create says so", async () => {
    mockCreate.mockResolvedValue({ id: "c9" });
    mockTest.mockResolvedValue({ success: true });
    render(<ConnectionsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Create your first connection" }),
    );
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByTestId("pick-any"));
    fireEvent.click(dialog.getByTestId("fill-name"));
    fireEvent.click(dialog.getByRole("button", { name: "Create" }));
    await flush();

    expect(mockToast).toHaveBeenCalledWith({ title: "Connection created" });
  });

  it("a confirmed delete says so once the server has deleted it", async () => {
    mockDeleteConn.mockResolvedValue({});
    mockConnections = rows(1);
    render(<ConnectionsPage />);

    pick("conn-1", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete connection" }));
    await flush();

    expect(mockToast).toHaveBeenCalledWith({ title: "Connection deleted" });
  });

  it("a refused delete does not say it worked", async () => {
    mockDeleteConn.mockRejectedValue(new Error("no"));
    mockConnections = rows(1);
    render(<ConnectionsPage />);

    pick("conn-1", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete connection" }));
    await flush();

    expect(mockToast).not.toHaveBeenCalledWith({ title: "Connection deleted" });
  });

  it("a re-assign says how many widgets moved, and to which connection", async () => {
    mockReassignConn.mockResolvedValue({
      dashboardsUpdated: 1,
      widgetsReassigned: 2,
    });
    mockConnections = [
      ...rows(1, { name: "source", type: "acme-sheets" }),
      { ...rows(1)[0], id: "c2", name: "target", type: "acme-sheets" },
    ];
    mockUsage = {
      widgetCount: 2,
      dashboards: [{ id: "d1", name: "Budget", widgetCount: 2 }],
      tools: [],
    };
    render(<ConnectionsPage />);
    pick("source", "Delete");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Re-assign widgets to another connection…",
      }),
    );
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(document.getElementById("reassign-target")!, {
      target: { value: "c2" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Re-assign" }));
    await flush();

    expect(mockToast).toHaveBeenCalledWith({
      title: "Moved 2 widgets to target",
    });
  });
});

describe("ConnectionsPage — where focus goes after Delete (#2086)", () => {
  it("Cancel puts focus back on the card's menu button", () => {
    mockConnections = rows(1);
    render(<ConnectionsPage />);

    pick("conn-1", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(menuTrigger).toHaveFocus();
  });

  it("a confirmed Delete puts focus on the page heading: the card is leaving", () => {
    mockConnections = rows(1);
    render(<ConnectionsPage />);

    pick("conn-1", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete connection" }));

    expect(screen.getByRole("heading", { name: "Connections" })).toHaveFocus();
  });
});

describe("ConnectionsPage — kit rows (#2254)", () => {
  it("lists each connection with its connector, status, visibility and widgets", () => {
    mockConnections = [
      ...rows(1, { name: "Movies", type: "acme-sheets", widgetCount: 14 }),
      ...rows(1, {
        id: "c2",
        name: "Sales",
        visibility: "shared",
        widgetCount: 0,
      }),
    ];
    useConnectionStatusStore.getState().setStatus("c1", "connected");
    useConnectionStatusStore.getState().setStatus("c2", "error", "refused");
    render(<ConnectionsPage />);

    // Name and connector, status, visibility, widgets; the menu cell last.
    const cells = (name: string) =>
      rowOf(name)
        .getAllByRole("cell")
        .slice(0, 4)
        .map((c) => c.textContent);
    expect(cells("Movies")).toEqual([
      "MoviesAcme SheetsModel",
      "Connected",
      "Private",
      "14",
    ]);
    expect(cells("Sales")).toEqual([
      "SalesAnyModel",
      "Can't connect",
      "Shared",
      "0",
    ]);
  });

  it("subtitles the page with the count and how many are shared", () => {
    mockConnections = [
      ...rows(1, { visibility: "shared" }),
      ...rows(1, { id: "c2", name: "other" }),
    ];
    render(<ConnectionsPage />);
    expect(
      screen.getByText("2 connections · 1 shared with the workspace"),
    ).toBeInTheDocument();
  });

  it("has no search box", () => {
    mockConnections = rows(2);
    render(<ConnectionsPage />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("gives a connection the user cannot manage a Model link and no actions menu", () => {
    mockConnections = rows(1, { isOwner: false, visibility: "shared" });
    render(<ConnectionsPage />);
    const row = rowOf("conn-1");
    expect(row.getByRole("link", { name: "Model" })).toHaveAttribute(
      "href",
      "/model#connection-c1",
    );
    expect(row.queryAllByRole("menuitem")).toHaveLength(0);
  });

  // #2791: PATCH matches on the owner, so it answers an admin 404.
  it.each([
    { isOwner: true, edit: 1 },
    { isOwner: false, edit: 0 },
  ])(
    "offers an admin Edit only on a connection they own (isOwner: $isOwner)",
    ({ isOwner, edit }) => {
      mockRole = "admin";
      mockConnections = rows(1, { isOwner });
      render(<ConnectionsPage />);
      const row = rowOf("conn-1");
      const count = (role: string, name: RegExp) =>
        row.queryAllByRole(role, { name }).length;
      expect(count("menuitem", /Edit/)).toBe(edit);
      // The row's name opens the same form.
      expect(count("button", /^conn-1$/)).toBe(edit);
      expect(count("menuitem", /Test Connection/)).toBe(1);
      expect(count("menuitem", /Delete/)).toBe(1);
    },
  );

  // #2328: the server refuses a reader every management call.
  it("offers a reader no New connection, no first-connection button and a Model link and no menu on a connection they still own", () => {
    mockRole = "reader";
    mockConnections = rows(1, { isOwner: true });
    const { unmount } = render(<ConnectionsPage />);
    expect(screen.queryByRole("button", { name: "New connection" })).toBeNull();
    expect(rowOf("conn-1").queryAllByRole("menuitem")).toHaveLength(0);
    expect(
      rowOf("conn-1").getByRole("link", { name: "Model" }),
    ).toBeInTheDocument();
    unmount();
    mockConnections = [];
    render(<ConnectionsPage />);
    expect(screen.getByText("No connections yet")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Create your first connection" }),
    ).toBeNull();
  });

  it("offers a reader who owns a connection no Test all and probes nothing", async () => {
    mockRole = "reader";
    mockConnections = rows(1, { isOwner: true });
    render(<ConnectionsPage />);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Test all" })).toBeNull();
    expect(mockTest).not.toHaveBeenCalled();
  });

  it("tells a reader to ask for a share, and a creator to connect a database", () => {
    mockConnections = [];
    mockRole = "reader";
    const { unmount } = render(<ConnectionsPage />);
    expect(
      screen.getByText(/Ask one to share a connection with you/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Connect a database/)).toBeNull();
    unmount();
    mockRole = "creator";
    render(<ConnectionsPage />);
    expect(screen.getByText(/Connect a database/)).toBeInTheDocument();
  });

  it("treats a session without a role as a creator, as the server does", () => {
    mockRole = undefined;
    mockConnections = [];
    render(<ConnectionsPage />);
    expect(
      screen.getByRole("button", { name: "New connection" }),
    ).toBeInTheDocument();
  });

  it.each(["creator", "admin"])("still offers a %s New connection", (role) => {
    mockRole = role;
    mockConnections = [];
    render(<ConnectionsPage />);
    expect(
      screen.getByRole("button", { name: "New connection" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Create your first connection" }),
    ).toBeInTheDocument();
  });
});
