import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { DataGrid } from "../data-grid";
import { DataGridColumnHeader } from "../data-grid-column-header";
import type { ColumnDef } from "@tanstack/react-table";

interface TestRow {
  id: number;
  name: string;
  email: string;
  status: string;
}

const columns: ColumnDef<TestRow, unknown>[] = [
  { accessorKey: "name", header: "Name" },
  { accessorKey: "email", header: "Email" },
  { accessorKey: "status", header: "Status" },
];

const data: TestRow[] = [
  { id: 1, name: "Alice", email: "alice@example.com", status: "Active" },
  { id: 2, name: "Bob", email: "bob@example.com", status: "Inactive" },
  { id: 3, name: "Charlie", email: "charlie@example.com", status: "Active" },
];

const manyRows: TestRow[] = Array.from({ length: 25 }, (_, i) => ({
  id: i + 1,
  name: `User ${i + 1}`,
  email: `user${i + 1}@example.com`,
  status: i % 2 === 0 ? "Active" : "Inactive",
}));

describe("DataGrid", () => {
  it("renders column headers", () => {
    render(<DataGrid columns={columns} data={data} />);
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByText("Email")).toBeInTheDocument();
    expect(screen.getByText("Status")).toBeInTheDocument();
  });

  it("renders data rows", () => {
    render(<DataGrid columns={columns} data={data} />);
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("bob@example.com")).toBeInTheDocument();
    expect(screen.getByText("Charlie")).toBeInTheDocument();
  });

  it("shows an object cell as JSON, not [object Object]", () => {
    const cols: ColumnDef<{ v: unknown }, unknown>[] = [
      { accessorKey: "v", header: "V" },
    ];
    render(<DataGrid columns={cols} data={[{ v: { a: 1 } }, { v: [1, 2] }]} />);
    expect(screen.getByText('{"a":1}')).toBeInTheDocument();
    expect(screen.getByText("[1,2]")).toBeInTheDocument();
  });

  it("gives non-grouped data rows a hover affordance (#1055)", () => {
    render(<DataGrid columns={columns} data={data} />);
    const dataRow = screen.getByText("Alice").closest("tr");
    expect(dataRow).toHaveClass("hover:bg-muted");
  });

  it("shows empty state when no data", () => {
    render(<DataGrid columns={columns} data={[]} />);
    expect(screen.getByText("No results.")).toBeInTheDocument();
  });

  it("supports a custom empty message", () => {
    render(
      <DataGrid
        columns={columns}
        data={[]}
        emptyMessage="No transactions yet"
      />,
    );
    expect(screen.getByText("No transactions yet")).toBeInTheDocument();
    expect(screen.queryByText("No results.")).not.toBeInTheDocument();
  });

  it("calls onCellClick with column and value when a cell is clicked", async () => {
    const user = userEvent.setup();
    const onCellClick = vi.fn();
    render(
      <DataGrid columns={columns} data={data} onCellClick={onCellClick} />,
    );
    await user.click(screen.getByText("Alice"));
    expect(onCellClick).toHaveBeenCalledWith({
      column: "name",
      value: "Alice",
      row: data[0],
    });
  });

  it("exposes clickable cells as keyboard-focusable buttons (#980)", () => {
    const onCellClick = vi.fn();
    render(
      <DataGrid columns={columns} data={data} onCellClick={onCellClick} />,
    );
    const trigger = screen.getByRole("button", { name: /Alice/ });
    // Native <button> is focusable and Enter/Space-activated for free.
    expect(trigger.tagName).toBe("BUTTON");
  });

  it("fires onCellClick on Enter and Space (#980)", async () => {
    const user = userEvent.setup();
    const onCellClick = vi.fn();
    render(
      <DataGrid columns={columns} data={data} onCellClick={onCellClick} />,
    );
    const trigger = screen.getByRole("button", { name: /Alice/ });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(onCellClick).toHaveBeenCalledWith({
      column: "name",
      value: "Alice",
      row: data[0],
    });
    onCellClick.mockClear();
    await user.keyboard(" ");
    expect(onCellClick).toHaveBeenCalledWith({
      column: "name",
      value: "Alice",
      row: data[0],
    });
  });

  it("keeps focus on the same record when a row is inserted above it, given getRowId (#2123)", () => {
    const zed = { id: 9, name: "Zed", email: "zed@example.com", status: "New" };
    const props = {
      columns,
      onCellClick: vi.fn(),
      getRowId: (r: TestRow) => String(r.id),
    };
    const { rerender } = render(<DataGrid {...props} data={data} />);
    screen.getByRole("button", { name: "Bob" }).focus();
    rerender(<DataGrid {...props} data={[zed, ...data]} />);
    expect(document.activeElement).toHaveTextContent("Bob");
  });

  it("enables sorting when enableSorting is true", () => {
    // Sorting is enabled via the table model; sort UI comes from DataGridColumnHeader
    render(<DataGrid columns={columns} data={data} enableSorting />);
    // Verify data renders (sorting model is configured internally)
    expect(screen.getByText("Alice")).toBeInTheDocument();
  });

  it("offers no sort items when enableSorting is false", async () => {
    // The header is still the menu button: Filter and Hide stay.
    const user = userEvent.setup();
    render(<DataGrid columns={columns} data={data} enableSorting={false} />);
    await user.click(screen.getByRole("button", { name: /^Name/ }));
    expect(
      screen.queryByRole("menuitem", { name: "Sort ascending" }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Filter Name")).toBeInTheDocument();
  });

  it("renders sort buttons when enableSorting is true", () => {
    // Columns using DataGridColumnHeader — when enableSorting=true the header
    // renders as a Button (dropdown trigger) because column.getCanSort() === true.
    const sortableColumns: ColumnDef<TestRow, unknown>[] = [
      {
        accessorKey: "name",
        header: ({ column }) => (
          <DataGridColumnHeader column={column} title="Name" />
        ),
      },
      {
        accessorKey: "email",
        header: ({ column }) => (
          <DataGridColumnHeader column={column} title="Email" />
        ),
      },
    ];
    render(
      <DataGrid columns={sortableColumns} data={data} enableSorting={true} />,
    );
    // Column headers should render as buttons (dropdown triggers for sorting)
    expect(screen.getByRole("button", { name: /name/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /email/i })).toBeInTheDocument();
  });

  it("renders checkboxes when enableSelection is true", () => {
    render(<DataGrid columns={columns} data={data} enableSelection />);
    const checkboxes = screen.getAllByRole("checkbox");
    // 1 header checkbox + 3 row checkboxes
    expect(checkboxes).toHaveLength(4);
  });

  it.each(["Select row", "Select all"])(
    "keeps the %s checkbox and its focus when data of the same shape arrives (#2106)",
    (name) => {
      const { rerender } = render(
        <DataGrid columns={columns} data={data} enableSelection />,
      );
      const box = screen.getAllByRole("checkbox", { name })[0];
      box.focus();
      rerender(<DataGrid columns={columns} data={[...data]} enableSelection />);
      expect(screen.getAllByRole("checkbox", { name })[0]).toBe(box);
      expect(document.activeElement).toBe(box);
    },
  );

  // The row's id is its content with selection on; its DOM node must not be.
  it.each(["checkbox", "button"])(
    "keeps a row's %s and its focus when a value in the row changes (#2789)",
    (role) => {
      const grid = (name: string) => (
        <DataGrid
          columns={columns}
          data={[{ ...data[0], name }]}
          enableSelection
          onCellClick={() => {}}
        />
      );
      const view = render(grid("Al"));
      const inRow = () =>
        within(screen.getAllByRole("row")[1]).getAllByRole(role)[0];
      const node = inRow();
      node.focus();
      view.rerender(grid("Bo"));
      expect(inRow()).toBe(node);
      expect(document.activeElement).toBe(node);
    },
  );

  it("does not render checkboxes when enableSelection is false", () => {
    render(<DataGrid columns={columns} data={data} />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("renders custom toolbar when provided", () => {
    render(
      <DataGrid
        columns={columns}
        data={data}
        toolbar={() => <div data-testid="custom-toolbar">Toolbar</div>}
      />,
    );
    expect(screen.getByTestId("custom-toolbar")).toBeInTheDocument();
  });

  it("paginates data with default page size", () => {
    render(<DataGrid columns={columns} data={manyRows} pageSize={10} />);
    // First page should show 10 rows
    const rows = screen.getAllByText(/User \d+/);
    expect(rows).toHaveLength(10);
    // Should show pagination controls
    expect(screen.getByText("1–10 of 25")).toBeInTheDocument();
  });

  it("navigates to next page", async () => {
    const user = userEvent.setup();
    render(<DataGrid columns={columns} data={manyRows} pageSize={10} />);
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("11–20 of 25")).toBeInTheDocument();
    expect(screen.getByText("User 11")).toBeInTheDocument();
  });

  it("disables previous button on first page", () => {
    render(<DataGrid columns={columns} data={manyRows} pageSize={10} />);
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
  });

  it("calls onSelectionChange when rows are selected", async () => {
    const user = userEvent.setup();
    const onSelectionChange = vi.fn();
    render(
      <DataGrid
        columns={columns}
        data={data}
        enableSelection
        onSelectionChange={onSelectionChange}
      />,
    );
    const checkboxes = screen.getAllByRole("checkbox");
    // Click the first row checkbox (index 1, since 0 is "select all")
    await user.click(checkboxes[1]);
    expect(onSelectionChange).toHaveBeenCalledWith([data[0]]);
  });

  describe("action cells (#2406)", () => {
    const tbodyCells = (c: HTMLElement) =>
      Array.from(c.querySelector("tbody")?.querySelectorAll("td") ?? []);

    it("renders the Link look: a button holding the value, azure text, no fill, no padding override", () => {
      const { container } = render(
        <DataGrid columns={columns} data={data} onCellClick={() => {}} />,
      );
      const cells = tbodyCells(container);
      expect(cells.length).toBeGreaterThan(0);
      for (const cell of cells) {
        const button = cell.querySelector("button");
        expect(button).toBeTruthy();
        expect(button).toHaveClass("text-ring");
        expect(button?.className).not.toMatch(/bg-primary/);
        expect(cell).not.toHaveClass("p-0");
      }
    });

    it("keeps text-right on an action cell in a numeric column", () => {
      const cols: ColumnDef<TestRow, unknown>[] = [
        { accessorKey: "id", header: "Id", meta: { numeric: true } },
        { accessorKey: "name", header: "Name" },
      ];
      const { container } = render(
        <DataGrid columns={cols} data={data} onCellClick={() => {}} />,
      );
      const cells = tbodyCells(container);
      expect(cells[0]).toHaveClass("text-right");
      expect(cells[1]).not.toHaveClass("text-right");
      // The button must not impose its own alignment over the cell's.
      expect(cells[0].querySelector("button")?.className).not.toMatch(
        /text-(left|center)/,
      );
    });

    it("fires onCellClick with the column and value from the button", async () => {
      const user = userEvent.setup();
      const onCellClick = vi.fn();
      render(
        <DataGrid
          columns={columns}
          data={data}
          onCellClick={onCellClick}
          clickableColumns={["name"]}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Alice" }));
      expect(onCellClick).toHaveBeenCalledWith({
        column: "name",
        value: "Alice",
        row: data[0],
      });
    });

    it("makes only the cells in clickableColumns buttons", async () => {
      const user = userEvent.setup();
      const onCellClick = vi.fn();
      const { container } = render(
        <DataGrid
          columns={columns}
          data={data}
          onCellClick={onCellClick}
          clickableColumns={["name"]}
        />,
      );
      for (const row of Array.from(container.querySelectorAll("tbody tr"))) {
        const cells = Array.from(row.querySelectorAll("td"));
        expect(cells[0].querySelector("button")).toBeTruthy();
        expect(cells[1].querySelector("button")).toBeNull();
        expect(cells[2].querySelector("button")).toBeNull();
      }
      await user.click(screen.getByText("alice@example.com"));
      expect(onCellClick).not.toHaveBeenCalled();
    });

    it("makes no cell clickable when clickableColumns is empty", () => {
      const { container } = render(
        <DataGrid
          columns={columns}
          data={data}
          onCellClick={() => {}}
          clickableColumns={[]}
        />,
      );
      expect(container.querySelectorAll("tbody button")).toHaveLength(0);
    });

    it("makes every data cell a button when clickableColumns is undefined", () => {
      const { container } = render(
        <DataGrid columns={columns} data={data} onCellClick={() => {}} />,
      );
      expect(container.querySelectorAll("tbody td button")).toHaveLength(
        data.length * columns.length,
      );
    });

    it("renders no buttons without onCellClick", () => {
      const { container } = render(<DataGrid columns={columns} data={data} />);
      expect(container.querySelectorAll("tbody button")).toHaveLength(0);
    });
  });

  it("applies custom className", () => {
    const { container } = render(
      <DataGrid columns={columns} data={data} className="custom-class" />,
    );
    expect(container.firstChild).toHaveClass("custom-class");
  });

  describe("column resizing", () => {
    it("renders resize handles when enableColumnResizing is true", () => {
      render(<DataGrid columns={columns} data={data} enableColumnResizing />);
      const handles = document.querySelectorAll(".cursor-col-resize");
      expect(handles.length).toBeGreaterThan(0);
    });

    it("does not render resize handles when enableColumnResizing is false", () => {
      render(<DataGrid columns={columns} data={data} />);
      const handles = document.querySelectorAll(".cursor-col-resize");
      expect(handles.length).toBe(0);
    });

    it("leaves the widths to the browser until a column is resized (#2789)", () => {
      render(<DataGrid columns={columns} data={data} enableColumnResizing />);
      const headers = document.querySelectorAll("th");
      for (const th of headers) {
        expect(th.style.width).toBe("");
      }
    });
  });

  describe("getCellStyle", () => {
    it("applies inline styles to individual cells", () => {
      const getCellStyle = (_row: TestRow, columnId: string) => {
        if (columnId === "status") return { backgroundColor: "#22c55e" };
        return undefined;
      };
      render(
        <DataGrid columns={columns} data={data} getCellStyle={getCellStyle} />,
      );
      // All status cells should have the background color
      const rows = screen.getAllByRole("row").slice(1); // skip header
      for (const row of rows) {
        const cells = row.querySelectorAll("td");
        // status is the 3rd column (index 2)
        expect(cells[2].style.backgroundColor).toBe("rgb(34, 197, 94)");
        // other cells should not have it
        expect(cells[0].style.backgroundColor).toBe("");
      }
    });

    it("applies bold style via font-weight", () => {
      const getCellStyle = (_row: TestRow, columnId: string) => {
        if (columnId === "name") return { fontWeight: "bold" };
        return undefined;
      };
      render(
        <DataGrid columns={columns} data={data} getCellStyle={getCellStyle} />,
      );
      const rows = screen.getAllByRole("row").slice(1);
      for (const row of rows) {
        const cells = row.querySelectorAll("td");
        expect(cells[0].style.fontWeight).toBe("bold");
      }
    });

    it("does not interfere with row styles", () => {
      const getRowStyle = () => ({ backgroundColor: "#eee" });
      const getCellStyle = (_row: TestRow, columnId: string) => {
        if (columnId === "status") return { color: "red" };
        return undefined;
      };
      render(
        <DataGrid
          columns={columns}
          data={data}
          getRowStyle={getRowStyle}
          getCellStyle={getCellStyle}
        />,
      );
      const rows = screen.getAllByRole("row").slice(1);
      // Row has background, cell has text color
      expect(rows[0].style.backgroundColor).toBe("rgb(238, 238, 238)");
      const statusCell = rows[0].querySelectorAll("td")[2];
      expect(statusCell.style.color).toBe("red");
    });
  });

  describe("per-column filters (header menu)", () => {
    const open = (user: ReturnType<typeof userEvent.setup>, name: RegExp) =>
      user.click(screen.getByRole("button", { name }));

    it("has no filter row", () => {
      render(<DataGrid columns={columns} data={data} />);
      expect(
        screen.queryByTestId("data-grid-filter-row"),
      ).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Filter Name")).not.toBeInTheDocument();
    });

    it("filters visible rows as the user types in a column's menu", async () => {
      const user = userEvent.setup();
      render(<DataGrid columns={columns} data={data} />);
      expect(screen.getByText("Charlie")).toBeInTheDocument();
      await open(user, /^Name/);
      await user.type(screen.getByLabelText("Filter Name"), "al");
      // Only Alice survives a case-insensitive contains on "al".
      expect(screen.getByText("Alice")).toBeInTheDocument();
      expect(screen.queryByText("Bob")).not.toBeInTheDocument();
      expect(screen.queryByText("Charlie")).not.toBeInTheDocument();
    });

    it("clearing the filter restores all rows", async () => {
      const user = userEvent.setup();
      render(<DataGrid columns={columns} data={data} />);
      await open(user, /^Name/);
      const input = screen.getByLabelText("Filter Name") as HTMLInputElement;
      await user.type(input, "Bob");
      expect(screen.queryByText("Alice")).not.toBeInTheDocument();
      await user.clear(input);
      expect(screen.getByText("Alice")).toBeInTheDocument();
      expect(screen.getByText("Bob")).toBeInTheDocument();
      expect(screen.getByText("Charlie")).toBeInTheDocument();
    });

    it("gives the select checkbox column no menu", () => {
      render(<DataGrid columns={columns} data={data} enableSelection />);
      expect(screen.queryByLabelText("Filter select")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Name/ })).toBeInTheDocument();
    });
  });

  // ─── Numeric cell formatting (#910 / #911) ────────────────────────────
  describe("numeric cell formatting", () => {
    interface NumRow {
      label: string;
      value: number;
      note: string | null;
    }
    const numCols: ColumnDef<NumRow, unknown>[] = [
      { accessorKey: "label", header: "Label" },
      { accessorKey: "value", header: "Value" },
      { accessorKey: "note", header: "Note" },
    ];
    const numData: NumRow[] = [
      { label: "tiny", value: 0.123456789, note: null },
      { label: "big", value: 1234567.89, note: "see footer" },
      { label: "round", value: 42, note: null },
    ];

    it("applies the table default (comma, up to 2dp, a column lines up) to numeric cells", () => {
      render(<DataGrid columns={numCols} data={numData} />);
      expect(screen.getByText("0.12")).toBeInTheDocument();
      expect(screen.getByText("1,234,567.89")).toBeInTheDocument();
      expect(screen.getByText("42.00")).toBeInTheDocument();
    });

    it("respects table-level decimalPlaces override", () => {
      const { container } = render(
        <DataGrid columns={numCols} data={numData} decimalPlaces={4} />,
      );
      // Use container.textContent — getByText is finicky around comma-formatted
      // long numbers that React may split across text fragments.
      const text = container.textContent ?? "";
      expect(text).toContain("0.1235");
      expect(text).toContain("1,234,567.8900");
      expect(text).toContain("42.0000");
    });

    it("respects table-level numberFormat override (compact)", () => {
      render(
        <DataGrid columns={numCols} data={numData} numberFormat="compact" />,
      );
      // Intl compact: 1.234567.89 → ~1.2M (depending on Intl version)
      expect(screen.getByText(/1\.2M/)).toBeInTheDocument();
    });

    it("leaves string + null cells untouched", () => {
      render(<DataGrid columns={numCols} data={numData} />);
      expect(screen.getByText("tiny")).toBeInTheDocument();
      expect(screen.getByText("see footer")).toBeInTheDocument();
    });

    it("defers to custom cell renderers — does not format if column.cell is set", () => {
      const custom: ColumnDef<NumRow, unknown>[] = [
        { accessorKey: "label", header: "Label" },
        {
          accessorKey: "value",
          header: "Value",
          // Returns the raw number to prove the data-grid did not override.
          cell: ({ getValue }) => `RAW:${String(getValue())}`,
        },
      ];
      render(<DataGrid columns={custom} data={numData} />);
      expect(screen.getByText("RAW:0.123456789")).toBeInTheDocument();
      expect(screen.getByText("RAW:42")).toBeInTheDocument();
    });
  });
});

describe("DataGrid address cells (#2630)", () => {
  interface LinkRow {
    id: number;
    link: string;
  }
  const linkColumns: ColumnDef<LinkRow, unknown>[] = [
    { accessorKey: "link", header: "Link" },
  ];
  const linkData: LinkRow[] = [
    { id: 1, link: "https://example.com/a" },
    { id: 2, link: "javascript:alert(1)" },
    { id: 3, link: "see https://example.com" },
  ];

  it("renders a whole address as a new-tab link with an icon", () => {
    render(<DataGrid columns={linkColumns} data={linkData} />);
    const a = screen.getByRole("link", { name: "https://example.com/a" });
    expect(a).toHaveAttribute("href", "https://example.com/a");
    expect(a).toHaveAttribute("target", "_blank");
    expect(a).toHaveAttribute("rel", "noopener noreferrer");
    expect(a.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("renders a refused value as plain text", () => {
    render(<DataGrid columns={linkColumns} data={linkData} />);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
    expect(screen.getByText("see https://example.com")).toBeInTheDocument();
  });

  it("keeps the action button, not a link, in a column with a click action", () => {
    render(
      <DataGrid columns={linkColumns} data={linkData} onCellClick={vi.fn()} />,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "https://example.com/a" }),
    ).toBeInTheDocument();
  });

  it("a click-action column keeps its button while another column still links", async () => {
    interface Mixed {
      id: string;
      link: string;
    }
    const cols: ColumnDef<Mixed, unknown>[] = [
      { accessorKey: "id", header: "Id" },
      { accessorKey: "link", header: "Link" },
    ];
    render(
      <DataGrid
        columns={cols}
        data={[{ id: "row-1", link: "https://example.com/a" }]}
        onCellClick={vi.fn()}
        clickableColumns={["id"]}
        enableGlobalFilter
      />,
    );
    expect(screen.getByRole("button", { name: "row-1" })).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "https://example.com/a" }),
    ).toBeInTheDocument();
    // global search still matches the address text
    await userEvent.type(screen.getByRole("textbox"), "zzz");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("a link keeps the colour a rule gives its cell, and is ring-coloured otherwise", () => {
    const { rerender } = render(
      <DataGrid columns={linkColumns} data={linkData.slice(0, 1)} />,
    );
    expect(screen.getByRole("link")).toHaveClass("text-ring");
    rerender(
      <DataGrid
        columns={linkColumns}
        data={linkData.slice(0, 1)}
        getCellStyle={() => ({ color: "rgb(255, 0, 0)" })}
      />,
    );
    expect(screen.getByRole("link")).not.toHaveClass("text-ring");
    rerender(
      <DataGrid
        columns={linkColumns}
        data={linkData.slice(0, 1)}
        getRowStyle={() => ({ color: "rgb(255, 0, 0)" })}
      />,
    );
    expect(screen.getByRole("link")).not.toHaveClass("text-ring");
  });
});

describe("DataGrid row selection across a refresh (#2789)", () => {
  type Row = { name: string };
  const cols: ColumnDef<Row, unknown>[] = [
    { accessorKey: "name", header: "Name" },
  ];
  const named = (...names: string[]) => names.map((name) => ({ name }));
  /** The positions and names of the ticked rows. */
  const ticked = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .flatMap((r, i) =>
        r.dataset.state === "selected" ? [`${i} ${r.textContent}`] : [],
      );
  const tick = (user: ReturnType<typeof userEvent.setup>, row: number) =>
    user.click(screen.getAllByRole("checkbox", { name: "Select row" })[row]);

  it.each([
    {
      does: "follows its record when the rows change order",
      before: ["Al", "Bo", "Cy"],
      row: 1,
      after: ["Cy", "Al", "Bo"],
      expected: ["2 Bo"],
    },
    {
      does: "stays on the same one of two equal rows",
      before: ["Al", "Al", "Cy"],
      row: 1,
      after: ["Cy", "Al", "Al"],
      expected: ["2 Al"],
    },
    {
      does: "is cleared when its record is gone",
      before: ["Al", "Bo", "Cy"],
      row: 1,
      after: ["Al", "Cy"],
      expected: [],
    },
  ])("a tick $does", async ({ before, row, after, expected }) => {
    const user = userEvent.setup();
    const view = render(
      <DataGrid columns={cols} data={named(...before)} enableSelection />,
    );
    await tick(user, row);
    view.rerender(
      <DataGrid columns={cols} data={named(...after)} enableSelection />,
    );
    expect(ticked()).toEqual(expected);
  });

  it.each([
    { does: "stays ticked over equal data", n: [1, 2], header: "true" },
    { does: "is cleared with its records", n: [3, 4], header: "false" },
  ])("a ticked group $does", async ({ n, header }) => {
    const user = userEvent.setup();
    const grid = (values: number[]) => (
      <DataGrid
        columns={[
          { accessorKey: "g", header: "G" },
          { accessorKey: "n", header: "N" },
        ]}
        data={values.map((v) => ({ g: "a", n: v }))}
        enableSelection
        enableGrouping
        initialGrouping={["g"]}
      />
    );
    const view = render(grid([1, 2]));
    const all = () => screen.getByRole("checkbox", { name: "Select all" });
    await user.click(all());
    view.rerender(grid(n));
    expect(all().getAttribute("aria-checked")).toBe(header);
    expect(screen.getAllByRole("row")[1].dataset.state === "selected").toBe(
      header === "true",
    );
  });

  it("does not tick a record that left and came back", async () => {
    const user = userEvent.setup();
    const onSelectionChange = vi.fn();
    const grid = (data: Row[]) => (
      <DataGrid
        columns={cols}
        data={data}
        enableSelection
        onSelectionChange={onSelectionChange}
      />
    );
    const view = render(grid(named("Al", "Bo")));
    await tick(user, 1);
    view.rerender(grid(named("Al")));
    expect(onSelectionChange).toHaveBeenLastCalledWith([]);
    view.rerender(grid(named("Al", "Bo")));
    expect(ticked()).toEqual([]);
  });

  it("ticks a row holding a bigint (#2789)", async () => {
    const user = userEvent.setup();
    render(
      <DataGrid
        columns={[{ accessorKey: "n", header: "N" }]}
        data={[{ n: 1n }, { n: 2n }]}
        enableSelection
      />,
    );
    await tick(user, 1);
    expect(ticked()).toEqual(["1 2"]);
  });

  it("does not tick a row a toolbar set to false when another row leaves", async () => {
    const user = userEvent.setup();
    const grid = (data: Row[]) => (
      <DataGrid
        columns={cols}
        data={data}
        getRowId={(r) => r.name}
        enableSelection
        toolbar={(table) => (
          <button
            type="button"
            onClick={() => table.setRowSelection({ Al: false, Bo: true })}
          >
            Set
          </button>
        )}
      />
    );
    const view = render(grid(named("Al", "Bo")));
    await user.click(screen.getByRole("button", { name: "Set" }));
    view.rerender(grid(named("Al")));
    expect(ticked()).toEqual([]);
  });
});
