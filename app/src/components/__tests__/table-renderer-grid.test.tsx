/**
 * TableRenderer through the real DataGrid: what a column filter keeps and
 * what a sort orders (#2070).
 *
 * TanStack reads the accessor's raw value, so an object column filtered on
 * "[object Object]" (a title matched nothing, "object" matched every row) and
 * sorted every value as equal. It now filters and sorts on the text its cells
 * show. A column of primitives keeps the grid's own filter and comparators.
 */
import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";

const interpolateColor = vi.hoisted(() => vi.fn(() => "#000000"));

vi.mock("@neoboard/components", async () => {
  const { DataGrid } = await vi.importActual<
    typeof import("@neoboard/components/composed")
  >("@neoboard/components/composed");
  return {
    DataGrid,
    EmptyState: ({ title }: { title?: string }) => <div>{title}</div>,
    parseColorThresholds: () => [],
    resolveThresholdColor: () => undefined,
    interpolateColor,
    contrastTextColor: () => "#ffffff",
  };
});

import { TableRenderer } from "../table-renderer";
import { resolveClickActions } from "@/lib/widget/resolve-click-action";

const node = (id: string, labels: string[], properties: object) => ({
  $type: "node",
  identity: id,
  elementId: `4:db:${id}`,
  labels,
  properties,
});

const matrix = node("1", ["Movie"], { title: "The Matrix" });
const atlas = node("2", ["Movie"], { title: "Cloud Atlas" });
const keanu = node("3", ["Person"], { name: "Keanu Reeves" });

const settings = { enablePagination: false };

/** Each body row's cell text in `column`, top to bottom. */
const shown = (column: number) =>
  Array.from(document.querySelectorAll("tbody tr")).map(
    (tr) => tr.querySelectorAll("td")[column]?.textContent ?? "",
  );

/** The column's header menu, the only path a user has to sort and filter. */
const openMenu = (column: string) =>
  userEvent.click(screen.getByRole("button", { name: column }));

const filter = async (column: string, text: string) => {
  await openMenu(column);
  await userEvent.type(screen.getByLabelText(`Filter ${column}`), text);
};

const sortAsc = async (column: string) => {
  await openMenu(column);
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Sort ascending" }),
  );
};

describe("TableRenderer filters and sorts through the grid (#2070)", () => {
  it("filters a node column by a property value, keeping the matching rows only", async () => {
    render(
      <TableRenderer
        data={[{ m: matrix }, { m: atlas }, { m: keanu }]}
        settings={settings}
      />,
    );
    await filter("m", "matrix");
    expect(shown(0)).toEqual([':Movie {title: "The Matrix"}']);
  });

  it("matches nothing when a node column is filtered by 'object'", async () => {
    render(
      <TableRenderer
        data={[{ m: matrix }, { m: atlas }]}
        settings={settings}
      />,
    );
    await filter("m", "object");
    expect(screen.getByText("No results.")).toBeInTheDocument();
  });

  it("filters a row without the column as the null its cell shows", async () => {
    // Rows cross JSON, so a missing value arrives as a missing key.
    render(
      <TableRenderer
        data={[{ m: matrix }, { m: null }, {}]}
        settings={settings}
      />,
    );
    await filter("m", "null");
    expect(shown(0)).toEqual(["null", "null"]);
  });

  it("sorts a node column by the text its cells show", async () => {
    render(
      <TableRenderer
        data={[{ m: keanu }, { m: matrix }, { m: atlas }]}
        settings={settings}
      />,
    );
    await sortAsc("m");
    expect(shown(0)).toEqual([
      ':Movie {title: "Cloud Atlas"}',
      ':Movie {title: "The Matrix"}',
      ':Person {name: "Keanu Reeves"}',
    ]);
  });

  it("sorts a node column with one shared collator, not one per comparison", async () => {
    // localeCompare with an options object builds a fresh ICU collator on
    // every call: about 190 ms of a 5000-row sort's 256 ms.
    const localeCompare = vi.spyOn(String.prototype, "localeCompare");
    try {
      render(
        <TableRenderer
          data={[{ m: keanu }, { m: matrix }, { m: atlas }]}
          settings={settings}
        />,
      );
      await sortAsc("m");
      expect(shown(0)[0]).toBe(':Movie {title: "Cloud Atlas"}');
      expect(localeCompare).not.toHaveBeenCalled();
    } finally {
      localeCompare.mockRestore();
    }
  });

  it("still sorts a number column numerically", async () => {
    render(
      <TableRenderer
        data={[{ n: 10 }, { n: 9 }, { n: 100 }]}
        settings={settings}
      />,
    );
    await sortAsc("n");
    expect(shown(0)).toEqual(["9", "10", "100"]);
  });

  it("still filters a string column case-insensitively", async () => {
    render(
      <TableRenderer
        data={[{ s: "Alice" }, { s: "bob" }, { s: "Malik" }]}
        settings={settings}
      />,
    );
    await filter("s", "ALI");
    expect(shown(0)).toEqual(["Alice", "Malik"]);
  });
});

describe("TableRenderer numbers (#2222)", () => {
  it("prints a number with the separator, and a year or id without", () => {
    render(
      <TableRenderer
        data={[{ gross: 40868.59, year: 1999, user_id: 12001, qty: 7 }]}
        settings={settings}
      />,
    );
    expect(shown(0)).toEqual(["40,868.59"]);
    expect(shown(1)).toEqual(["1999"]);
    expect(shown(2)).toEqual(["12001"]);
    expect(shown(3)).toEqual(["7"]);
  });

  it("treats the option defaults (Automatic, -1) as unset", () => {
    render(
      <TableRenderer
        data={[{ gross: 40868.59, year: 1999, qty: 7 }]}
        settings={{ ...settings, numberFormat: "auto", decimalPlaces: -1 }}
      />,
    );
    expect([shown(0), shown(1), shown(2)]).toEqual([
      ["40,868.59"],
      ["1999"],
      ["7"],
    ]);
  });

  it("lets the widget's number format win", () => {
    render(
      <TableRenderer
        data={[{ gross: 40868.59 }]}
        settings={{ ...settings, numberFormat: "plain", decimalPlaces: 1 }}
      />,
    );
    expect(shown(0)).toEqual(["40868.6"]);
  });
});

describe("TableRenderer across a refresh (#2106)", () => {
  it("keeps a header's button and its focus when rows of the same shape arrive", () => {
    const { rerender } = render(
      <TableRenderer data={[{ n: 1 }]} settings={settings} />,
    );
    const button = screen.getByRole("button", { name: "n" });
    button.focus();
    rerender(<TableRenderer data={[{ n: 2 }]} settings={settings} />);
    expect(screen.getByRole("button", { name: "n" })).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it.each([
    { aggregationFn: "sum", values: [1, 2], text: "Σ 3" },
    { aggregationFn: "mean", values: [1, 2], text: "μ 1.5" },
    // A count is whole whatever decimals the counted column has (#2789).
    { aggregationFn: "count", values: [1.25, 2.5], text: "# 2" },
  ])("labels a grouped $aggregationFn as $text", (row) => {
    const { aggregationFn, values, text } = row;
    render(
      <TableRenderer
        data={values.map((n) => ({ g: "a", n }))}
        settings={{
          ...settings,
          enableGrouping: true,
          groupBy: "g",
          aggregationFn,
        }}
      />,
    );
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe("TableRenderer figures (#2222 review)", () => {
  it("formats a grouped sum like its column, and a numeric string past 2^53", () => {
    render(
      <TableRenderer
        data={[
          { g: "a", n: 1000 },
          { g: "a", n: 2500.5 },
          { g: "b", n: "9007199254740993" },
        ]}
        settings={{
          ...settings,
          enableGrouping: true,
          groupBy: "g",
          aggregationFn: "sum",
          numberFormat: "comma",
          decimalPlaces: 2,
        }}
      />,
    );
    expect(screen.getByText("Σ 3,500.50")).toBeInTheDocument();
    expect(screen.getByText("9,007,199,254,740,993.00")).toBeInTheDocument();
  });
});

describe("TableRenderer colour scale (#2105)", () => {
  it.each([
    { values: [10, 50, null, "", "  "], bounds: [10, 50] },
    { values: [-10, 10, null], bounds: [-10, 10] },
  ])("paints only the numeric cells of $values", ({ values, bounds }) => {
    interpolateColor.mockClear();
    render(
      <TableRenderer
        data={values.map((v) => ({ v }))}
        settings={settings}
        colorScales={[{ column: "v", minColor: "#f00", maxColor: "#0f0" }]}
      />,
    );
    const painted = Array.from(
      document.querySelectorAll<HTMLElement>("tbody td"),
    ).map((td) => td.style.backgroundColor !== "");
    expect(painted).toEqual(values.map((v) => typeof v === "number"));
    // The grid renders more than once, so compare the distinct calls.
    expect(new Set(interpolateColor.mock.calls.map(String))).toEqual(
      new Set(
        values
          .filter((v) => typeof v === "number")
          .map((v) => String([v, ...bounds, "#f00", "#0f0"])),
      ),
    );
  });
});
describe("TableRenderer hidden columns (#2624)", () => {
  const rows = [
    { name: "Alice", id: 42 },
    { name: "Bob", id: 77 },
  ];
  const hidden = { enablePagination: false, hiddenColumns: ["id"] };

  it("draws no header and no cell for a hidden column", () => {
    render(<TableRenderer data={rows} settings={hidden} />);
    expect(screen.getByRole("button", { name: "name" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "id" })).toBeNull();
    expect(screen.queryByText("42")).toBeNull();
    expect(shown(0)).toEqual(["Alice", "Bob"]);
  });

  it("reads the comma-separated string the editor writes", () => {
    render(
      <TableRenderer
        data={[{ a: 1, b: 2, c: 3 }]}
        settings={{ enablePagination: false, hiddenColumns: "a, c" }}
      />,
    );
    expect(screen.getByRole("button", { name: "b" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "a" })).toBeNull();
    expect(screen.queryByRole("button", { name: "c" })).toBeNull();
  });

  it("does not match the search box against a hidden column", async () => {
    render(
      <TableRenderer
        data={rows}
        settings={{ ...hidden, enableGlobalFilter: true }}
      />,
    );
    await userEvent.type(screen.getByLabelText("Search table"), "42");
    expect(screen.queryByText("Alice")).toBeNull();
    expect(screen.getByText("No results.")).toBeInTheDocument();
  });

  it("ignores a hidden column named in Group by and still groups by a shown one", () => {
    // Pins what the reader sees. It is green without any filter of Group by
    // too: TanStack drops a grouping id that is not a column.
    render(
      <TableRenderer
        data={rows}
        settings={{
          ...hidden,
          enableGrouping: true,
          groupBy: ["id", "name"],
        }}
      />,
    );
    // Grouped by name only: one group row per name.
    expect(document.querySelector("tbody")?.textContent).toBe("Alice(1)Bob(1)");
  });

  it("shows plain rows and no grouping bar when the only Group by column is hidden", () => {
    render(
      <TableRenderer
        data={rows}
        settings={{ ...hidden, enableGrouping: true, groupBy: "id" }}
      />,
    );
    expect(document.querySelector("tbody")?.textContent).toBe("AliceBob");
    // Nothing is grouped, so Collapse all and Expand all have nothing to do.
    expect(screen.queryByRole("button", { name: "Collapse all" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand all" })).toBeNull();
  });

  it("describes the table by its drawn columns", () => {
    render(<TableRenderer data={rows} settings={hidden} />);
    expect(
      screen.getByRole("region", { name: "Table with 2 rows and 1 columns" }),
    ).toBeInTheDocument();
  });

  it("hands a click the whole row, hidden column included", async () => {
    const onCellClick = vi.fn();
    render(
      <TableRenderer data={rows} settings={hidden} onCellClick={onCellClick} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Alice" }));
    expect(onCellClick).toHaveBeenCalledWith({
      column: "name",
      value: "Alice",
      row: rows[0],
    });
  });

  it("a click on a shown cell sets the parameter to the hidden column's value", async () => {
    // The whole chain below the plugin: grid click, point, resolver.
    const widget = {
      id: "w",
      chartType: "table",
      connectionId: "c",
      query: "q",
      settings: {
        clickAction: {
          type: "set-parameter",
          rules: [
            {
              id: "r",
              triggerColumn: "name",
              type: "set-parameter",
              valueColumn: "id",
              parameterMapping: { parameterName: "p", sourceField: "name" },
            },
          ],
        },
      },
    } as unknown as Parameters<typeof resolveClickActions>[0];
    let resolved: unknown;
    render(
      <TableRenderer
        data={rows}
        settings={hidden}
        onCellClick={(i) => {
          resolved = resolveClickActions(widget, {
            _clickedColumn: i.column,
            _clickedValue: i.value,
            _clickedRow: i.row,
          })?.setParameter?.value;
        }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Bob" }));
    expect(resolved).toBe(77);
  });

  it("with every column hidden shows the empty message", () => {
    render(
      <TableRenderer
        data={rows}
        settings={{
          ...hidden,
          hiddenColumns: ["name", "id"],
          emptyMessage: "Nothing",
        }}
      />,
    );
    expect(screen.getByText("Nothing")).toBeInTheDocument();
  });
});

describe("TableRenderer grouping across re-renders", () => {
  it("keeps the groups open when the same props arrive again", async () => {
    const data = [
      { dept: "A", name: "Alice" },
      { dept: "A", name: "Bob" },
    ];
    const props = {
      data,
      settings: {
        enablePagination: false,
        enableGrouping: true,
        groupBy: "dept",
      },
    };
    const { rerender } = render(<TableRenderer {...props} />);
    expect(screen.getByText("Alice")).toBeInTheDocument();
    // TanStack queues its auto-reset of the expanded state, so settle after
    // each render.
    for (let i = 0; i < 2; i++) {
      rerender(<TableRenderer {...props} />);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
    }
    expect(screen.getByText("Alice")).toBeInTheDocument();
  });

  it("keeps the groups open when rows of the same shape arrive (#2634)", async () => {
    const settings = {
      enablePagination: false,
      enableGrouping: true,
      groupBy: "dept",
    };
    const rows = () => [
      { dept: "A", name: "Alice" },
      { dept: "A", name: "Bob" },
    ];
    const settle = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
    const { rerender } = render(
      <TableRenderer data={rows()} settings={settings} />,
    );
    await settle();
    expect(screen.getByText("Alice")).toBeInTheDocument();
    for (let i = 0; i < 2; i++) {
      rerender(<TableRenderer data={rows()} settings={settings} />);
      await settle();
    }
    expect(screen.getByText("Alice")).toBeInTheDocument();
  });

  it("keeps the groups open when a column that does not group is hidden", async () => {
    const data = [
      { dept: "A", name: "Alice", id: 1 },
      { dept: "A", name: "Bob", id: 2 },
    ];
    const settings = {
      enablePagination: false,
      enableGrouping: true,
      groupBy: "dept",
    };
    const settle = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
    const { rerender } = render(
      <TableRenderer data={data} settings={settings} />,
    );
    await settle();
    expect(screen.getByText("Alice")).toBeInTheDocument();
    const hidden = { ...settings, hiddenColumns: "id" };
    for (let i = 0; i < 2; i++) {
      rerender(<TableRenderer data={data} settings={hidden} />);
      await settle();
    }
    // The grouping is still [dept], so the open group stays open.
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.queryByText("1")).toBeNull();
  });
});

describe("TableRenderer measures its container after an empty first render", () => {
  const rows = [{ name: "Alice", id: 42 }];

  const withHeight = (run: () => void) => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ height: 300 } as DOMRect);
    try {
      run();
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  };

  it("shows the rows once a hidden column is shown again", () =>
    withHeight(() => {
      const { rerender } = render(
        <TableRenderer
          data={rows}
          settings={{ hiddenColumns: ["name", "id"] }}
        />,
      );
      rerender(
        <TableRenderer data={rows} settings={{ hiddenColumns: ["id"] }} />,
      );
      expect(screen.getByText("Alice")).toBeInTheDocument();
    }));

  it("shows the rows when they arrive after an empty first render", () =>
    withHeight(() => {
      const { rerender } = render(<TableRenderer data={[]} settings={{}} />);
      rerender(<TableRenderer data={rows} settings={{}} />);
      expect(screen.getByText("Alice")).toBeInTheDocument();
    }));
});
