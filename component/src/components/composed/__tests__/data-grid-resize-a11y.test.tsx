import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeAll, vi } from "vitest";
import { DataGrid } from "../data-grid";
import type { ColumnDef } from "@tanstack/react-table";

/**
 * #1283 item 3 — the column resize handle was a bare <div> with only pointer
 * handlers: no role, no tab stop, no key handler, and `resetSize()` bound to
 * double-click alone. A keyboard user could neither widen a truncated column
 * nor reset one.
 */

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

interface Row {
  name: string;
  email: string;
}

const columns: ColumnDef<Row, unknown>[] = [
  { accessorKey: "name", header: "Name" },
  { accessorKey: "email", header: "Email" },
];

const data: Row[] = [{ name: "Alice", email: "alice@example.com" }];

/** jsdom lays nothing out: give each header cell the width a browser drew. */
function drawnWidths(...widths: number[]) {
  screen.getAllByRole("columnheader").forEach((th, i) => {
    th.getBoundingClientRect = () =>
      ({ width: parseFloat(th.style.width) || widths[i] }) as DOMRect;
  });
}

function widthOf(label: string): number {
  const th = screen.getByRole("columnheader", { name: new RegExp(label) });
  return parseFloat((th as HTMLElement).style.width);
}

describe("#1283 item 3 — resize handle is keyboard-operable", () => {
  it("exposes a labelled button per resizable column", () => {
    render(<DataGrid columns={columns} data={data} enableColumnResizing />);
    expect(
      screen.getByRole("button", { name: /Resize Name/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Resize Email/i }),
    ).toBeInTheDocument();
  });

  it("renders no resize control when resizing is off", () => {
    render(<DataGrid columns={columns} data={data} />);
    expect(screen.queryByRole("button", { name: /Resize/i })).toBeNull();
  });

  it("widens with ArrowRight and narrows with ArrowLeft", async () => {
    const user = userEvent.setup();
    render(<DataGrid columns={columns} data={data} enableColumnResizing />);

    drawnWidths(100, 300);
    const handle = screen.getByRole("button", { name: /Resize Name/i });
    handle.focus();

    // The first step starts from the drawn width, not TanStack's 150 (#2789).
    await user.keyboard("{ArrowRight}");
    expect(widthOf("Name")).toBe(116);
    expect(widthOf("Email")).toBe(300);
    expect(screen.getByRole("table").style.width).toBe("416px");
    expect(screen.getByRole("table").style.tableLayout).toBe("fixed");

    await user.keyboard("{ArrowLeft}");
    expect(widthOf("Name")).toBe(100);
  });

  it("starts a mouse drag from the drawn width (#2789)", () => {
    render(<DataGrid columns={columns} data={data} enableColumnResizing />);
    drawnWidths(100, 300);
    const handle = screen.getByRole("button", { name: /Resize Name/i });
    fireEvent.mouseDown(handle, { clientX: 500 });
    fireEvent.mouseMove(document, { clientX: 600 });
    fireEvent.mouseUp(document, { clientX: 600 });
    expect(widthOf("Name")).toBe(200);
    expect(widthOf("Email")).toBe(300);
  });

  it.each([
    { how: "a mouse click", start: "mouseDown", end: "mouseUp" },
    { how: "a tap", start: "touchStart", end: "touchEnd" },
  ] as const)("$how on an edge resizes nothing (#2789)", ({ start, end }) => {
    render(<DataGrid columns={columns} data={data} enableColumnResizing />);
    drawnWidths(100, 300);
    const handle = screen.getByRole("button", { name: /Resize Name/i });
    const at = { clientX: 500 };
    fireEvent[start](handle, { ...at, touches: [at] });
    fireEvent[end](handle, { ...at, changedTouches: [at] });
    expect(screen.getByRole("table").style.tableLayout).toBe("");
    expect(widthOf("Name")).toBeNaN();
  });

  it("keeps resized widths through a click on an edge (#2789)", async () => {
    const user = userEvent.setup();
    render(<DataGrid columns={columns} data={data} enableColumnResizing />);
    drawnWidths(100, 300);
    const handle = screen.getByRole("button", { name: /Resize Name/i });
    handle.focus();
    await user.keyboard("{ArrowRight}");
    fireEvent.mouseDown(handle, { clientX: 500 });
    fireEvent.mouseUp(handle, { clientX: 500 });
    expect(widthOf("Name")).toBe(116);
  });

  it("returns every column to fitting its content with Home", async () => {
    const user = userEvent.setup();
    render(<DataGrid columns={columns} data={data} enableColumnResizing />);
    // Nobody has resized: the browser lays the table out.
    expect(screen.getByRole("table").style.tableLayout).toBe("");

    screen.getByRole("button", { name: /Resize Name/i }).focus();
    await user.keyboard("{ArrowRight}{Home}");
    expect(screen.getByRole("table").style.tableLayout).toBe("");
    for (const th of screen.getAllByRole("columnheader")) {
      expect(th.style.width).toBe("");
    }
  });

  it("gives the tick column its own narrow width (#2789)", async () => {
    const user = userEvent.setup();
    render(
      <DataGrid
        columns={columns}
        data={data}
        enableSelection
        enableColumnResizing
      />,
    );
    const header = () => screen.getByRole("columnheader", { name: /^Select/ });
    const cell = screen
      .getByRole("checkbox", { name: "Select row" })
      .closest("td")!;
    expect(header().className).toContain("w-10");
    expect(cell.className).toContain("w-10");
    expect(screen.queryByRole("button", { name: /Resize select/i })).toBeNull();

    drawnWidths(40, 100, 300);
    screen.getByRole("button", { name: /Resize Name/i }).focus();
    await user.keyboard("{ArrowRight}");
    expect(header().style.width).toBe("40px");
  });

  it("becomes visible on focus, not only on hover", () => {
    render(<DataGrid columns={columns} data={data} enableColumnResizing />);
    // opacity-0 with no focus counterpart means a keyboard user cannot see
    // where they are.
    expect(
      screen.getByRole("button", { name: /Resize Name/i }).className,
    ).toContain("focus-visible:opacity-100");
  });

  it('sizes a data column named "select" like any other (#2789)', async () => {
    const user = userEvent.setup();
    render(
      <DataGrid
        columns={[{ accessorKey: "select", header: "select" }]}
        data={[{ select: "a" }]}
        enableSelection
        enableColumnResizing
      />,
    );
    drawnWidths(40, 100);
    screen.getByRole("button", { name: "Resize select" }).focus();
    await user.keyboard("{ArrowRight}");
    const th = screen.getByRole("columnheader", { name: /^select/ });
    expect(th.style.width).toBe("116px");
    expect(th.className).not.toContain("w-10");
    expect(screen.getByRole("table").style.tableLayout).toBe("fixed");
  });

  it("resizes a grouped header from its columns' drawn widths (#2789)", () => {
    const { container } = render(
      <DataGrid
        columns={[{ header: "Who", columns }]}
        data={data}
        enableColumnResizing
      />,
    );
    // The group row, then the columns' own row.
    const [who, name, email] = screen.getAllByRole("columnheader");
    for (const [th, width] of [
      [who, 400],
      [name, 100],
      [email, 300],
    ] as const) {
      th.getBoundingClientRect = () => ({ width }) as DOMRect;
    }
    const handle = screen.getByRole("button", { name: "Resize Who" });
    fireEvent.mouseDown(handle, { clientX: 500 });
    fireEvent.mouseMove(document, { clientX: 540 });
    fireEvent.mouseUp(document, { clientX: 540 });
    expect(screen.getByRole("table").style.width).toBe("440px");
    // A fixed layout reads widths off the first row, which only has the group.
    expect(
      [...container.querySelectorAll("col")].map((c) => c.style.width),
    ).toEqual(["110px", "330px"]);
  });
});
