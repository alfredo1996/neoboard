import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import type { ConfirmDialogProps } from "@neoboard/components";
import { MockClosingDialog } from "@/__tests__/helpers/dialog-mocks";

const { mockCreate, mockToast } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockToast: vi.fn(),
}));

/**
 * #1899 — the widget library reads connector facts from the descriptor list
 * (`useConnectors`), not from a map of the connectors somebody knew about. The
 * fixture connector below exists nowhere else in the repo.
 */

const connectors = [
  { type: "acme-sheets", label: "Acme Sheets", queryLanguage: "acmeql" },
  { type: "acme-graph", label: "Acme Graph" },
];

const BASE_TEMPLATES = [
  {
    id: "t1",
    name: "Budget rows",
    createdBy: "u1",
    chartType: "table",
    connectorType: "acme-sheets",
    query: "SHEET budget",
    tags: [],
  },
  {
    id: "t2",
    name: "Orphaned",
    chartType: "table",
    connectorType: "uninstalled",
    query: "whatever this was",
    tags: [],
  },
];

type Template = Omit<(typeof BASE_TEMPLATES)[number], "tags"> & {
  tags: string[];
  description?: string;
  connectionId?: string;
  toolNames?: string[];
  params?: Record<string, unknown>;
};
let templates: Template[] = BASE_TEMPLATES;
let connections: { id: string; name: string }[] = [];
let connectionsFailed = false;

vi.mock("@/hooks/use-connectors", () => ({
  useConnectors: () => ({ data: connectors }),
}));
vi.mock("@/hooks/use-connections", () => ({
  useConnections: () =>
    connectionsFailed
      ? { data: undefined, isError: true }
      : { data: connections, isError: false },
}));
let managesTools = false;
vi.mock("@/hooks/use-tools", () => ({
  useCanManageTools: () => managesTools,
}));
let latestCreate = 0;
vi.mock("@/hooks/use-widget-templates", () => {
  const idle = () => ({ mutate: vi.fn(), mutateAsync: vi.fn() });
  return {
    useWidgetTemplates: () => ({ data: templates, isLoading: false }),
    useDeleteWidgetTemplate: idle,
    // As TanStack v5: mutate's per-call callbacks fire for the LATEST call
    // only; mutateAsync settles every call (#2476).
    useCreateWidgetTemplate: () => ({
      mutate: (
        input: unknown,
        cb?: { onSuccess?: () => void; onError?: (e: Error) => void },
      ) => {
        const mine = ++latestCreate;
        mockCreate(input).then(
          () => mine === latestCreate && cb?.onSuccess?.(),
          (e: Error) => mine === latestCreate && cb?.onError?.(e),
        );
      },
      mutateAsync: mockCreate,
    }),
  };
});
let sessionUser: { id: string; role: string; canWrite?: boolean } | undefined =
  {
    id: "u1",
    role: "creator",
  };
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: sessionUser } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/plugin/chart-helpers", () => ({
  getChartConfig: (type: string) => ({ label: type }),
}));
vi.mock("@/components/widget-editor-modal", () => ({
  // A lab save, as the real one: onLabSaved once the create resolves, then
  // close. The list has not refetched yet.
  WidgetEditorModal: (
    props: React.ComponentProps<typeof MockClosingDialog> & {
      onLabSaved: () => void;
    },
  ) => (
    <>
      <MockClosingDialog {...props} />
      {props.open && (
        <button
          onClick={() => {
            props.onLabSaved();
            props.onOpenChange(false);
          }}
        >
          Save template
        </button>
      )}
    </>
  ),
}));
vi.mock("@/components/dashboard-picker-dialog", () => ({
  DashboardPickerDialog: MockClosingDialog,
}));

vi.mock("@neoboard/components", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  );
  return {
    EmptyState: ({
      title,
      description,
      action,
      secondaryAction,
    }: {
      title?: string;
      description?: string;
      action?: React.ReactNode;
      secondaryAction?: React.ReactNode;
    }) => (
      <div>
        <p>{title}</p>
        <p>{description}</p>
        {action}
        {secondaryAction}
      </div>
    ),
    LoadingOverlay: Box,
    Tag: Box,
    // Only the two props the page's own row actions need — forwarding the rest
    // would put `variant` and `size` on a DOM button.
    Button: ({
      children,
      onClick,
      "aria-label": label,
    }: {
      children?: React.ReactNode;
      onClick?: () => void;
      "aria-label"?: string;
    }) => (
      <button onClick={onClick} aria-label={label}>
        {children}
      </button>
    ),
    Input: () => null,
    // Hands focus back after the render that closes it, as Radix does.
    ConfirmDialog: function ConfirmDialog({
      open,
      onOpenChange,
      onConfirm,
      consequences,
      returnFocusTo,
    }: ConfirmDialogProps) {
      React.useEffect(() => {
        if (!open) returnFocusTo?.focus();
      }, [open, returnFocusTo]);
      return open ? (
        <div role="dialog">
          <p>{consequences}</p>
          <button onClick={() => onOpenChange(false)}>Cancel</button>
          <button onClick={onConfirm}>Delete</button>
        </div>
      ) : null;
    },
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
    Select: Box,
    SelectTrigger: ({
      children,
      "aria-label": label,
    }: {
      children?: React.ReactNode;
      "aria-label"?: string;
    }) => (
      <div data-testid="select-trigger" aria-label={label}>
        {children}
      </div>
    ),
    SelectValue: ({ placeholder }: { placeholder: string }) => (
      <span>{placeholder}</span>
    ),
    SelectContent: Box,
    SelectItem: ({
      value,
      children,
    }: {
      value: string;
      children?: React.ReactNode;
    }) => <option value={value}>{children}</option>,
    focusedMenuTrigger: () => menuTrigger,
    useToast: () => ({ toast: mockToast }),
  };
});

import WidgetLibraryPage from "../page";

// What `focusedMenuTrigger()` finds: the row's "⋯" button.
const menuTrigger = document.body.appendChild(document.createElement("button"));

/** A template's kit row, found by its name. */
const rowOf = (name: string) =>
  screen.getByText(name).closest("tr") as HTMLElement;

beforeEach(() => {
  sessionUser = { id: "u1", role: "creator" };
  templates = BASE_TEMPLATES;
  connections = [];
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({});
  mockToast.mockReset();
  latestCreate = 0;
});

/**
 * #1900: `connectorType` is nullable — a template whose widget needs no
 * connection has none. The column is null; the create API takes absent.
 */
describe("WidgetLibraryPage duplicate", () => {
  it("duplicates a connector-less template without inventing a connector", () => {
    templates = [
      {
        id: "t3",
        name: "Release notes",
        chartType: "markdown",
        connectorType: null as unknown as string,
        query: "# Notes",
        tags: [],
      },
    ];
    render(<WidgetLibraryPage />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const payload = mockCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.name).toBe("Release notes (copy)");
    expect(payload.connectorType).toBeUndefined();
    expect("connectorType" in payload).toBe(true);
  });

  it("keeps the connector when the template has one", () => {
    render(<WidgetLibraryPage />);

    fireEvent.click(screen.getAllByRole("menuitem", { name: "Duplicate" })[0]);

    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      connectorType: "acme-sheets",
    });
  });

  it("keeps the first duplicate's failure toast when a second succeeds (#2476)", async () => {
    mockCreate.mockRejectedValueOnce(new Error("nope"));
    render(<WidgetLibraryPage />);

    const items = screen.getAllByRole("menuitem", { name: "Duplicate" });
    fireEvent.click(items[0]);
    fireEvent.click(items[1]);

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Failed to duplicate template" }),
      );
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Template duplicated" }),
      );
    });
  });
});

describe("WidgetLibraryPage — Test query behind a proxy (#2480)", () => {
  it("shows a readable message when a proxy answers with HTML", async () => {
    templates = [{ ...BASE_TEMPLATES[0], connectionId: "c1" }];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("<html>403 ERROR</html>", {
          status: 403,
          headers: { "content-type": "text/html" },
        }),
      ),
    );
    render(<WidgetLibraryPage />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Test query" }));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Query failed",
          description: expect.stringContaining("HTTP 403"),
        }),
      ),
    );
    vi.unstubAllGlobals();
  });
});

describe("WidgetLibraryPage — Test query on a template with filters (#2799)", () => {
  const query = "MATCH (p) WHERE p.g = $param_g AND p.n = $param_n RETURN p";

  const needs = (names: string) => ({
    title: "Needs a filter value",
    description: expect.stringContaining(
      `uses ${names}, which has no value here. The query was not run.`,
    ),
  });

  it.each([
    ["names both and sends nothing", {}, needs("$param_g, $param_n"), 0],
    [
      "names only the one with no value",
      { param_g: "a" },
      needs("$param_n"),
      0,
    ],
    [
      "sends a template that holds every value",
      { param_g: "a", param_n: 0 },
      { title: "Query executed successfully" },
      1,
    ],
  ])("%s", async (_name, params, shown, sent) => {
    templates = [
      { ...BASE_TEMPLATES[0], connectionId: "c1", query, params } as Template,
    ];
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WidgetLibraryPage />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Test query" }));
    await waitFor(() =>
      expect(mockToast).toHaveBeenLastCalledWith(
        expect.objectContaining(shown),
      ),
    );
    expect(fetchMock).toHaveBeenCalledTimes(sent);
    vi.unstubAllGlobals();
  });
});

describe("WidgetLibraryPage — connector facts come from the descriptor list (#1899)", () => {
  it("offers one connector filter option per installed connector, by label", () => {
    render(<WidgetLibraryPage />);
    const filter = screen.getByText("Connector").closest("div")!
      .parentElement as HTMLElement;
    const options = within(filter)
      .getAllByRole("option")
      .map((o) => [o.getAttribute("value"), o.textContent]);
    expect(options).toEqual([
      ["all", "All connectors"],
      ["acme-sheets", "Acme Sheets"],
      ["acme-graph", "Acme Graph"],
    ]);
  });

  it("names each filter dropdown (#1676)", () => {
    templates = [{ ...BASE_TEMPLATES[0], tags: ["finance"] }];
    render(<WidgetLibraryPage />);
    for (const name of [
      "Filter by chart type",
      "Filter by connector",
      "Filter by tag",
    ]) {
      expect(screen.getByLabelText(name)).toBeInTheDocument();
    }
  });

  // #1905: the connector was printed as the raw `connectorType`.
  it("names an unbound template's connection by its connector's label, the type when it is gone", () => {
    render(<WidgetLibraryPage />);
    expect(
      within(rowOf("Budget rows")).getByText("Any Acme Sheets connection"),
    ).toBeInTheDocument();
    expect(
      within(rowOf("Orphaned")).getByText("Any uninstalled connection"),
    ).toBeInTheDocument();
  });
});

describe("WidgetLibraryPage — kit rows (#2254)", () => {
  it("shows a bound template's connection by name, the chart by label and the tags", () => {
    connections = [{ id: "c1", name: "Movies graph" }];
    templates = [
      {
        ...BASE_TEMPLATES[0],
        connectionId: "c1",
        description: "Ranked bar",
        tags: ["movies", "kpi"],
      },
    ];
    render(<WidgetLibraryPage />);

    const cells = within(rowOf("Budget rows"))
      .getAllByRole("cell")
      .slice(0, 4)
      .map((c) => c.textContent);
    expect(cells).toEqual([
      "Budget rowsRanked bar",
      "table",
      "Movies graph",
      "movieskpi",
    ]);
  });

  it("reads 'Connection not available', not '…', when the connections request fails", () => {
    connectionsFailed = true;
    templates = [{ ...BASE_TEMPLATES[0], connectionId: "c1" }];
    try {
      render(<WidgetLibraryPage />);
      expect(
        within(rowOf("Budget rows")).getByText("Connection not available"),
      ).toBeInTheDocument();
    } finally {
      connectionsFailed = false;
    }
  });

  it("subtitles the page with the template count", () => {
    render(<WidgetLibraryPage />);
    expect(
      screen.getByText(
        "Reusable widgets you can drop into any dashboard · 2 templates",
      ),
    ).toBeInTheDocument();
  });

  it("offers every current action on a template the user owns, and only Use and Duplicate on another's", () => {
    render(<WidgetLibraryPage />);
    const items = (name: string) =>
      within(rowOf(name))
        .getAllByRole("menuitem")
        .map((i) => i.textContent);
    expect(items("Budget rows")).toEqual([
      "Use in Dashboard",
      "Duplicate",
      "Edit",
      "Delete…",
    ]);
    expect(items("Orphaned")).toEqual(["Use in Dashboard", "Duplicate"]);
  });

  describe("a template a tool uses (#2419, AC12)", () => {
    const items = (name: string) =>
      within(rowOf(name))
        .queryAllByRole("menuitem")
        .map((i) => i.textContent);

    beforeEach(() => {
      templates = [
        { ...BASE_TEMPLATES[0], toolNames: ["saved_budget"] } as Template,
      ];
    });
    afterEach(() => {
      templates = BASE_TEMPLATES;
      managesTools = false;
    });

    it("shows the badge, and locks its owner out of Edit and Delete with a line saying why", () => {
      render(<WidgetLibraryPage />);
      const row = within(rowOf("Budget rows"));
      expect(row.getByText("Tool saved_budget")).toBeInTheDocument();
      expect(items("Budget rows")).toEqual(["Use in Dashboard", "Duplicate"]);
      expect(
        row.getByText(/Used by the tool saved_budget\./),
      ).toHaveTextContent("Someone who manages tools can change or delete it.");
    });

    it("names the tool in the Delete confirmation: it goes with the template (F2)", () => {
      managesTools = true;
      render(<WidgetLibraryPage />);
      const row = within(rowOf("Budget rows"));
      fireEvent.click(row.getByRole("menuitem", { name: "Delete…" }));
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "The tool saved_budget is deleted with it.",
      );
    });

    it("gives Edit and Delete to a tool manager, whoever made the template", () => {
      managesTools = true;
      sessionUser = { id: "someone-else", role: "creator" };
      render(<WidgetLibraryPage />);
      expect(items("Budget rows")).toEqual([
        "Use in Dashboard",
        "Duplicate",
        "Edit",
        "Delete…",
      ]);
      sessionUser = { id: "u1", role: "creator" };
    });
  });
});

describe("WidgetLibraryPage — write permission gates (#2313)", () => {
  const owned = () => within(rowOf("Budget rows"));
  it.each([
    [
      "a creator with write off",
      { id: "u1", role: "creator", canWrite: false },
    ],
    ["a reader", { id: "u1", role: "reader" }],
  ])(
    "%s gets no New template, no Edit, Delete, Duplicate or Use in Dashboard, and no empty menu",
    (_n, user) => {
      sessionUser = user;
      render(<WidgetLibraryPage />);
      expect(screen.queryByRole("button", { name: "New template" })).toBeNull();
      // Nothing is left in the menu, so there is no trigger either.
      expect(
        within(rowOf("Budget rows")).queryByRole("button", {
          name: /Template actions/,
        }),
      ).toBeNull();
    },
  );

  it("offers a reader no Test query, so a connected template has no menu (#1794)", () => {
    sessionUser = { id: "u1", role: "reader" };
    templates = [{ ...BASE_TEMPLATES[0], connectionId: "c1" }];
    render(<WidgetLibraryPage />);
    expect(screen.queryByRole("menuitem", { name: "Test query" })).toBeNull();
    expect(
      owned().queryByRole("button", { name: /Template actions/ }),
    ).toBeNull();
  });

  it("offers no Test query before the session names a user (#1794)", () => {
    sessionUser = undefined;
    templates = [{ ...BASE_TEMPLATES[0], connectionId: "c1" }];
    render(<WidgetLibraryPage />);
    expect(screen.queryByRole("menuitem", { name: "Test query" })).toBeNull();
  });

  it("leaves a user without write only Test query, on a template that has a connection", () => {
    sessionUser = { id: "u1", role: "creator", canWrite: false };
    templates = [{ ...BASE_TEMPLATES[0], connectionId: "c1" }];
    render(<WidgetLibraryPage />);
    const items = owned()
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(items).toEqual(["Test query"]);
  });

  it("does not tell a user without write to create a template when the library is empty", () => {
    sessionUser = { id: "u1", role: "reader" };
    templates = [];
    render(<WidgetLibraryPage />);
    expect(screen.queryByRole("button", { name: /template$/i })).toBeNull();
    expect(screen.getByText("No widget templates yet")).toBeInTheDocument();
  });

  it("keeps New template and the row actions for an admin whose flag is off", () => {
    sessionUser = { id: "a1", role: "admin", canWrite: false };
    render(<WidgetLibraryPage />);
    expect(
      screen.getByRole("button", { name: "New template" }),
    ).toBeInTheDocument();
    expect(
      owned()
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Use in Dashboard", "Duplicate", "Edit", "Delete…"]);
  });
});

describe("WidgetLibraryPage — where focus goes after Delete template (#2125)", () => {
  it.each([
    ["Cancel", () => menuTrigger],
    ["Delete", () => screen.getByRole("heading", { name: "Widget Library" })],
  ])(
    "%s hands focus back: the button, or the heading once the row is gone",
    (button, target) => {
      menuTrigger.blur();
      render(<WidgetLibraryPage />);

      fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
      fireEvent.click(screen.getByRole("button", { name: button }));

      expect(target()).toHaveFocus();
    },
  );
});

// #2146: the editor and Use in Dashboard have no Trigger either.
it.each([
  ["New template", "button"],
  ["Edit", "menuitem"],
  ["Use in Dashboard", "menuitem"],
] as const)(
  "Cancel on what %s opened puts focus back on its opener (#2146)",
  (name, role) => {
    menuTrigger.blur();
    render(<WidgetLibraryPage />);
    const opener = screen.getAllByRole(role, { name })[0];

    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // A menu item has no focus of its own: the row's "⋯" button gets it back.
    expect(role === "button" ? opener : menuTrigger).toHaveFocus();
  },
);

it("the empty state has one action, no docs link (#2224)", () => {
  templates = [];
  render(<WidgetLibraryPage />);
  expect(
    screen.getByRole("button", { name: "Create a template" }),
  ).toBeVisible();
  expect(screen.queryByText("Read the docs")).toBeNull();
});

// #2146: the empty state and its button leave once the list refetches, which
// is after the editor has closed: focus lands on the heading, not the button.
it("a template saved from the empty state puts focus on the heading (#2146)", () => {
  templates = [];
  render(<WidgetLibraryPage />);

  fireEvent.click(screen.getByRole("button", { name: "Create a template" }));
  fireEvent.click(screen.getByRole("button", { name: "Save template" }));

  expect(screen.getByRole("heading", { name: "Widget Library" })).toHaveFocus();
});
