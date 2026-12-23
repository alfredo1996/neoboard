import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";

/* ---------- mocks (must be declared before imports) ---------- */

const mockUseSession = vi.fn();
vi.mock("next-auth/react", () => ({
  useSession: (...args: unknown[]) => mockUseSession(...args),
}));

// The dashboard route the form is on.
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "dash-1" }),
}));

// Stub component library — only the pieces FormWidgetRenderer imports.
vi.mock("@neoboard/components", async () => ({
  ParamLabelScope: (p: { parentLabel?: string; children: React.ReactNode }) => (
    <div data-parent-label={p.parentLabel}>{p.children}</div>
  ),
  Field: (await import("@/__tests__/helpers/field-stub")).FieldStub,
  ParamSelector: () => <div data-testid="param-selector" />,
  ParamMultiSelector: () => <div data-testid="param-multi-selector" />,
  DatePickerParameter: () => <div data-testid="date-picker" />,
  DateRangeParameter: () => <div data-testid="date-range" />,
  DateRelativePicker: () => <div data-testid="date-relative" />,
  NumberRangeSlider: () => <div data-testid="number-range" />,
  Button: ({
    children,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...rest}>{children}</button>
  ),
  Label: ({
    children,
    htmlFor,
  }: {
    children: React.ReactNode;
    htmlFor?: string;
  }) => <label htmlFor={htmlFor}>{children}</label>,
}));

// DebouncedTextInput pulls in debounce/useEffect — stub to a plain input.
vi.mock("@/components/debounced-text-input", () => ({
  DebouncedTextInput: ({
    parameterName,
    value,
    onChange,
  }: {
    parameterName: string;
    value: string;
    onChange: (v: string) => void;
  }) => (
    <input
      aria-label={parameterName}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      data-testid={`input-${parameterName}`}
    />
  ),
}));

vi.mock("@/stores/parameter-store", () => ({
  useParameterValues: () => ({}),
}));

const mockMutate = vi.fn();
vi.mock("@/hooks/use-write-query-execution", () => ({
  useWriteQueryExecution: () => ({
    mutate: mockMutate,
    isPending: false,
  }),
}));

vi.mock("@/hooks/use-seed-query", () => ({
  useSeedQuery: () => ({ options: [], loading: false }),
}));

vi.mock("@tanstack/react-query", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-query")>(
    "@tanstack/react-query",
  );
  return {
    ...actual,
    useQueryClient: () => ({
      invalidateQueries: vi.fn(),
    }),
  };
});

/* ---------- import under test ---------- */
import { FormWidgetRenderer } from "../form-widget-renderer";
import { useDashboardStore } from "@/stores/dashboard-store";
import { ConnectionNamesProvider } from "../connection-names-context";

const baseProps = {
  connectionId: "conn-1",
  widgetId: "w-form",
  query: "CREATE (n:X {v: $param_v}) RETURN n.v",
  settings: {
    formFields: [
      {
        id: "f1",
        label: "Value",
        parameterName: "v",
        parameterType: "text",
        required: true,
      },
    ],
  },
};

// Everyone who can open a dashboard can submit its forms, whatever their role
// or write permission, and the server runs each form as its dashboard saves it
// (#1831). So the form offers Submit to everyone who can see it.
describe("FormWidgetRenderer — anyone who can see a form can submit it (#1831)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["a reader", { role: "reader", canWrite: false }],
    [
      "a reader whose stored write flag is still on",
      { role: "reader", canWrite: true },
    ],
    [
      "a creator with write permission off",
      { role: "creator", canWrite: false },
    ],
    [
      "a viewer share user with write permission on",
      { role: "creator", canWrite: true },
    ],
    ["an admin", { role: "admin", canWrite: true }],
  ])("lets %s submit, naming the stored form and its dashboard", (_, user) => {
    mockUseSession.mockReturnValue({
      data: { user: { ...user, tenantId: "t1" } },
    });

    render(<FormWidgetRenderer {...baseProps} />);

    expect(screen.queryByTestId("form-readonly-banner")).toBeNull();
    expect(screen.queryByText(/permission to submit/i)).toBeNull();
    const submit = screen.getByRole("button", { name: "Submit" });
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute("title");
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "hello" },
    });
    fireEvent.click(submit);

    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockMutate.mock.calls[0][0]).toEqual({
      connectionId: "conn-1",
      query: baseProps.query,
      params: { param_v: "hello" },
      widgetId: "w-form",
      dashboardId: "dash-1",
    });
  });

  it("offers Submit while the session is still loading", () => {
    mockUseSession.mockReturnValue({ data: undefined });

    render(<FormWidgetRenderer {...baseProps} />);

    expect(screen.queryByTestId("form-readonly-banner")).toBeNull();
    expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled();
  });

  it("renders empty-state when no fields are configured (no session check)", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "admin", canWrite: true, tenantId: "t1" } },
    });

    render(<FormWidgetRenderer {...baseProps} settings={{ formFields: [] }} />);

    expect(screen.getByText(/No fields configured/)).toBeDefined();
  });
});

describe("FormWidgetRenderer — Submit fits its label (#2232)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseSession.mockReturnValue({ data: undefined });
  });

  it("is not stretched across the card and never wraps its label", () => {
    render(<FormWidgetRenderer {...baseProps} />);
    const submit = screen.getByRole("button", { name: "Submit" });
    expect(submit).not.toHaveClass("w-full");
    expect(submit).toHaveClass("whitespace-nowrap");
  });

  it("names the connection the row is written to, beside the button", () => {
    render(
      <ConnectionNamesProvider value={{ "conn-1": "Ecommerce" }}>
        <FormWidgetRenderer {...baseProps} />
      </ConnectionNamesProvider>,
    );
    const note = screen.getByText("Writes to Ecommerce");
    expect(note.parentElement).toContainElement(
      screen.getByRole("button", { name: "Submit" }),
    );
  });

  it("says nothing about a connection it has no name for", () => {
    render(<FormWidgetRenderer {...baseProps} />);
    expect(screen.queryByText(/Writes to/)).toBeNull();
  });
});

// The route answers one 404 for a changed form and for a missing one (#1831),
// so a page older than a save gets "Widget not found". The form says what to do.
describe("FormWidgetRenderer — a form the page no longer matches asks for a reload (#1838)", () => {
  const submitWith = (err: Error) => {
    mockUseSession.mockReturnValue({ data: undefined });
    mockMutate.mockImplementation(
      (_p: unknown, opts: { onError: (e: Error) => void }) => opts.onError(err),
    );
    render(<FormWidgetRenderer {...baseProps} />);
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useDashboardStore.setState({ savedLayout: null, _dirty: false });
  });

  it("shows a reload message and a Reload button that reloads the page", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    submitWith(
      Object.assign(new Error("Widget not found"), { code: "NOT_FOUND" }),
    );

    expect(screen.getByText(/changed since this page loaded/i)).toBeDefined();
    expect(screen.queryByText("Widget not found")).toBeNull();
    expect(screen.getByText("Reloading clears what you typed.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("asks for a save, not a reload, while the dashboard has unsaved edits", () => {
    // The saved copy holds this form as it is (so Submit is enabled); other
    // edits are unsaved.
    const saved = {
      version: 2 as const,
      pages: [
        {
          id: "p1",
          title: "P",
          widgets: [
            {
              id: baseProps.widgetId,
              connectionId: baseProps.connectionId,
              query: baseProps.query,
            },
          ],
        },
      ],
    };
    useDashboardStore.setState({
      savedLayout: saved as never, // partial fixture: only what needsSave reads
      _dirty: true,
    });
    submitWith(
      Object.assign(new Error("Widget not found"), { code: "NOT_FOUND" }),
    );

    expect(
      screen.getByText(
        "Save the dashboard to submit this form with your changes.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("swaps Reload for the save message when an edit lands after the error", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    submitWith(
      Object.assign(new Error("Widget not found"), { code: "NOT_FOUND" }),
    );
    expect(screen.getByRole("button", { name: "Reload" })).toBeDefined();

    act(() => {
      useDashboardStore.setState({
        savedLayout: { version: 2, pages: [] } as never, // dirty needs a saved copy
        _dirty: true,
      });
    });

    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(
      screen.getByText(
        "Save the dashboard to submit this form with your changes.",
      ),
    ).toBeDefined();
    expect(reload).not.toHaveBeenCalled();
  });

  it("leaves a NOT_FOUND about something else as the route worded it", () => {
    submitWith(
      Object.assign(new Error("Connection not found"), { code: "NOT_FOUND" }),
    );

    expect(screen.getByText("Connection not found")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("leaves every other error as the route worded it", () => {
    submitWith(new Error("write failed"));

    expect(screen.getByText("write failed")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });
});
