import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import {
  MockDialog,
  MockDialogContent,
} from "@/__tests__/helpers/dialog-mocks";

// The dialog's own behaviour (#2419): a row for each $param_ name, the name
// proposed from the query's, a refusal shown beside its field.
const {
  mockCreate,
  mockUpdate,
  pendingState,
  connectionsState,
  ToolFieldError,
} = vi.hoisted(() => ({
  connectionsState: { loaded: true },
  mockCreate: vi.fn(),
  mockUpdate: vi.fn(),
  pendingState: { value: false },
  ToolFieldError: class extends Error {
    constructor(
      readonly field: string,
      message: string,
    ) {
      super(message);
    }
  },
}));

vi.mock("@/hooks/use-tools", () => ({
  ToolFieldError,
  useCreateTool: () => ({
    mutateAsync: mockCreate,
    isPending: pendingState.value,
  }),
  useUpdateTool: () => ({ mutateAsync: mockUpdate, isPending: false }),
}));
vi.mock("@/hooks/use-widget-templates", () => ({
  useWidgetTemplates: () => ({
    data: [
      {
        id: "t1",
        name: "Actors per movie",
        chartType: "bar",
        connectorType: "kind-a",
        query:
          "WHERE m.released = $param_year AND m.t = $param_title $param_year",
      },
      { id: "t2", name: "A form", chartType: "form", query: "x" },
      { id: "t3", name: "No query", chartType: "bar", query: " " },
    ],
  }),
}));
vi.mock("@/hooks/use-connections", () => ({
  useConnections: () => ({
    data: !connectionsState.loaded
      ? undefined
      : [
          { id: "c1", name: "Movies", type: "kind-a", allowPerCardDb: true },
          { id: "c2", name: "Orders", type: "kind-b", allowPerCardDb: true },
          { id: "c3", name: "Plain", type: "kind-a", allowPerCardDb: false },
        ],
  }),
}));
// The widget editor's own picker, reused: a stand-in the test can type into.
vi.mock("@/components/widget-editor/database-selector", () => ({
  DatabaseSelector: ({
    database,
    onDatabaseChange,
  }: {
    database: string;
    onDatabaseChange: (v: string) => void;
  }) => (
    <input
      aria-label="Database"
      value={database}
      onChange={(e) => onDatabaseChange(e.target.value)}
    />
  ),
}));
vi.mock("@/hooks/use-connectors", () => ({
  useConnectors: () => ({
    data: [{ type: "kind-a", label: "Kind A" }],
  }),
}));

vi.mock("@neoboard/components", async () => {
  const Plain = ({ children }: { children?: React.ReactNode }) => (
    <>{children}</>
  );
  return {
    Field: (await import("@/__tests__/helpers/field-stub")).FieldStub,
    Dialog: MockDialog,
    DialogContent: MockDialogContent,
    DialogHeader: Plain,
    DialogTitle: ({ children }: { children?: React.ReactNode }) => (
      <h2>{children}</h2>
    ),
    DialogDescription: ({ children }: { children?: React.ReactNode }) => (
      <p>{children}</p>
    ),
    DialogFooter: Plain,
    Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button {...p} />
    ),
    Input: (p: React.InputHTMLAttributes<HTMLInputElement>) => <input {...p} />,
    Textarea: (p: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => (
      <textarea {...p} />
    ),
    // A native <select>: the trigger and value are chrome the stub drops.
    Select: ({
      value,
      onValueChange,
      disabled,
      children,
    }: {
      value: string;
      onValueChange: (v: string) => void;
      disabled?: boolean;
      children?: React.ReactNode;
    }) => (
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onValueChange(e.target.value)}
      >
        <option value="" />
        {children}
      </select>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: Plain,
    SelectItem: ({
      value,
      children,
    }: {
      value: string;
      children?: React.ReactNode;
    }) => <option value={value}>{children}</option>,
  };
});

import { ToolDialog } from "../tool-dialog";

const pick = (select: HTMLElement, value: string) =>
  fireEvent.change(select, { target: { value } });

describe("ToolDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pendingState.value = false;
    connectionsState.loaded = true;
    mockCreate.mockResolvedValue({});
  });

  function open() {
    render(<ToolDialog open onClose={vi.fn()} />);
    const [template, connection] = screen.getAllByRole("combobox");
    return { template, connection };
  }

  it("offers only saved queries that read: no form, no empty query", () => {
    const { template } = open();
    const options = Array.from(template.querySelectorAll("option")).map(
      (o) => o.textContent,
    );
    expect(options).toEqual(["", "Actors per movie"]);
  });

  it("shows one row for each $param_ name, once, and proposes the tool name", () => {
    const { template } = open();
    pick(template, "t1");
    expect(screen.getByTestId("param-row-year")).toBeInTheDocument();
    expect(screen.getByTestId("param-row-title")).toBeInTheDocument();
    expect(screen.getAllByTestId(/^param-row-/)).toHaveLength(2);
    expect(screen.getByDisplayValue("actors_per_movie")).toBeInTheDocument();
  });

  it("offers only connections of the kind the query is written for", () => {
    const { template, connection } = open();
    pick(template, "t1");
    const names = Array.from(connection.querySelectorAll("option")).map(
      (o) => o.textContent,
    );
    expect(names).toEqual(["", "Movies (Kind A)", "Plain (Kind A)"]);
  });

  it("sends the types and descriptions the person set, and only the parameter names of the query", async () => {
    const { template, connection } = open();
    pick(template, "t1");
    pick(connection, "c1");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Movies in a year." },
    });
    const [, , yearType] = screen.getAllByRole("combobox");
    pick(yearType, "number");
    fireEvent.change(screen.getByLabelText("Description of year"), {
      target: { value: "Release year" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create tool" }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][0]).toEqual({
      templateId: "t1",
      slug: "actors_per_movie",
      connectionId: "c1",
      database: null,
      description: "Movies in a year.",
      params: { year: { type: "number", description: "Release year" } },
    });
  });

  it("shows a refused name beside the name field, and stays open", async () => {
    mockCreate.mockRejectedValue(
      new ToolFieldError("slug", "A tool named saved_x already exists."),
    );
    const onClose = vi.fn();
    render(<ToolDialog open onClose={onClose} />);
    const [template, connection] = screen.getAllByRole("combobox");
    pick(template, "t1");
    pick(connection, "c1");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "d" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create tool" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("A tool named saved_x already exists.");
    // In the name field's own block, not under another field.
    expect(alert.parentElement).toHaveTextContent("Tool name");
    expect(alert.parentElement).not.toHaveTextContent("Description");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows the Database field only for a connection that allows one per query (V5)", () => {
    const { template, connection } = open();
    pick(template, "t1");
    expect(screen.queryByLabelText("Database")).not.toBeInTheDocument();
    pick(connection, "c1");
    expect(screen.getByLabelText("Database")).toBeInTheDocument();
    pick(connection, "c3");
    expect(screen.queryByLabelText("Database")).not.toBeInTheDocument();
  });

  it("drops a database typed for a connection that is then swapped for one with none", async () => {
    const { template, connection } = open();
    pick(template, "t1");
    pick(connection, "c1");
    fireEvent.change(screen.getByLabelText("Database"), {
      target: { value: "movies" },
    });
    pick(connection, "c3");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "d" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create tool" }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][0].database).toBeNull();
  });

  it("cannot be cancelled while a save is pending, so the old save cannot close a newer dialog (C1)", () => {
    pendingState.value = true;
    open();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("sends only the fields an edit changed (F6)", async () => {
    mockUpdate.mockResolvedValue({});
    render(
      <ToolDialog
        open
        onClose={vi.fn()}
        tool={{
          id: "tool1",
          slug: "actors",
          name: "saved_actors",
          description: "Old.",
          enabled: true,
          templateId: "t1",
          templateName: "Actors per movie",
          connectionId: "c1",
          connectionName: "Movies",
          connectionType: "kind-a",
          database: null,
          params: {},
          paramNames: [],
          createdByName: null,
          createdAt: null,
          canChange: true,
        }}
      />,
    );
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "New words." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save tool" }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][0]).toEqual({
      id: "tool1",
      description: "New words.",
    });
  });

  it("cannot save an edit until the tool's connection is known, so a loading list never clears its database (D1)", async () => {
    mockUpdate.mockResolvedValue({});
    connectionsState.loaded = false;
    const props = {
      open: true,
      onClose: vi.fn(),
      tool: {
        id: "tool1",
        slug: "actors",
        name: "saved_actors",
        description: "Old.",
        enabled: true,
        templateId: "t1",
        templateName: "Actors per movie",
        connectionId: "c1",
        connectionName: "Movies",
        connectionType: "kind-a",
        database: "analytics",
        params: {},
        paramNames: [],
        createdByName: null,
        createdAt: null,
        canChange: true,
      },
    };
    const { rerender } = render(<ToolDialog {...props} />);
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "New words." },
    });
    expect(screen.getByRole("button", { name: "Save tool" })).toBeDisabled();
    expect(mockUpdate).not.toHaveBeenCalled();

    connectionsState.loaded = true;
    rerender(<ToolDialog {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save tool" }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0][0]).toEqual({
      id: "tool1",
      description: "New words.",
    });
  });

  it("keeps Create off until a query, a connection and a description are set", () => {
    open();
    expect(screen.getByRole("button", { name: "Create tool" })).toBeDisabled();
  });
});
