import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect } from "vitest";
import { DataGrid } from "../data-grid";
import type { ColumnDef } from "@tanstack/react-table";

interface SalesRow {
  country: string;
  city: string;
  department: string;
  revenue: number;
  headcount: number;
}

const columns: ColumnDef<SalesRow, unknown>[] = [
  { accessorKey: "country", header: "Country" },
  { accessorKey: "city", header: "City" },
  { accessorKey: "department", header: "Department" },
  { accessorKey: "revenue", header: "Revenue" },
  { accessorKey: "headcount", header: "Headcount" },
];

const data: SalesRow[] = [
  {
    country: "US",
    city: "New York",
    department: "Sales",
    revenue: 100,
    headcount: 5,
  },
  {
    country: "US",
    city: "New York",
    department: "Engineering",
    revenue: 200,
    headcount: 10,
  },
  {
    country: "US",
    city: "Chicago",
    department: "Sales",
    revenue: 80,
    headcount: 3,
  },
  {
    country: "UK",
    city: "London",
    department: "Sales",
    revenue: 150,
    headcount: 7,
  },
  {
    country: "UK",
    city: "London",
    department: "Engineering",
    revenue: 300,
    headcount: 15,
  },
  {
    country: "UK",
    city: "Manchester",
    department: "HR",
    revenue: 50,
    headcount: 2,
  },
];

describe("DataGrid grouping", () => {
  it("renders group rows when grouping is enabled", () => {
    render(
      <DataGrid
        columns={columns}
        data={data}
        enableGrouping
        initialGrouping={["country"]}
        enablePagination={false}
      />,
    );
    // Group rows should contain the group value
    expect(screen.getByText(/US/)).toBeInTheDocument();
    expect(screen.getByText(/UK/)).toBeInTheDocument();
  });

  it("collapses and expands groups on click", async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <DataGrid
        columns={columns}
        data={data}
        enableGrouping
        initialGrouping={["country"]}
        enablePagination={false}
      />,
    );
    // All rows should be visible initially (groups expanded by default)
    await waitFor(() => {
      expect(screen.getAllByRole("row").length).toBeGreaterThan(2);
    });

    // Click the first group toggle to collapse
    const toggles = await screen.findAllByRole("button", {
      name: /toggle group/i,
    });
    expect(toggles.length).toBeGreaterThan(0);
    await user.click(toggles[0]);

    // After collapsing, fewer rows should be visible
    await waitFor(() => {
      const rowsAfterCollapse = screen.getAllByRole("row");
      // Header + collapsed group + remaining group rows
      expect(rowsAfterCollapse.length).toBeLessThan(data.length + 3);
    });
  });

  it("shows aggregation values in group header rows", () => {
    const columnsWithAgg: ColumnDef<SalesRow, unknown>[] = [
      { accessorKey: "country", header: "Country" },
      { accessorKey: "city", header: "City" },
      { accessorKey: "department", header: "Department" },
      {
        accessorKey: "revenue",
        header: "Revenue",
        aggregationFn: "sum",
        aggregatedCell: ({ getValue }) => `Total: ${getValue()}`,
      },
      { accessorKey: "headcount", header: "Headcount" },
    ];
    render(
      <DataGrid
        columns={columnsWithAgg}
        data={data}
        enableGrouping
        initialGrouping={["country"]}
        enablePagination={false}
      />,
    );
    // US: 100+200+80=380, UK: 150+300+50=500
    expect(screen.getByText("Total: 380")).toBeInTheDocument();
    expect(screen.getByText("Total: 500")).toBeInTheDocument();
  });

  it("supports multi-level grouping", () => {
    render(
      <DataGrid
        columns={columns}
        data={data}
        enableGrouping
        initialGrouping={["country", "city"]}
        enablePagination={false}
      />,
    );
    // Should have both country and city group rows
    expect(screen.getByText(/US/)).toBeInTheDocument();
    expect(screen.getByText(/New York/)).toBeInTheDocument();
    expect(screen.getByText(/Chicago/)).toBeInTheDocument();
    expect(screen.getByText(/UK/)).toBeInTheDocument();
    expect(screen.getByText(/London/)).toBeInTheDocument();
  });

  it("renders expand/collapse all toggle", async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <DataGrid
        columns={columns}
        data={data}
        enableGrouping
        initialGrouping={["country"]}
        enablePagination={false}
      />,
    );
    const collapseAllBtn = screen.getByRole("button", {
      name: /collapse all/i,
    });
    expect(collapseAllBtn).toBeInTheDocument();
    await user.click(collapseAllBtn);

    // After collapsing all, only header + group header rows remain
    // 1 header row + 2 group rows (US, UK) = 3 total
    const rows = screen.getAllByRole("row");
    expect(rows.length).toBe(3);
  });

  it("shows row count in group header", () => {
    render(
      <DataGrid
        columns={columns}
        data={data}
        enableGrouping
        initialGrouping={["country"]}
        enablePagination={false}
      />,
    );
    // US has 3 rows, UK has 3 rows — both show (3)
    const counts = screen.getAllByText("(3)");
    expect(counts).toHaveLength(2);
  });

  it("produces different aggregated values for different aggregation functions", () => {
    // Render with sum aggregation
    const makeColumns = (aggFn: string): ColumnDef<SalesRow, unknown>[] => [
      { accessorKey: "country", header: "Country" },
      {
        accessorKey: "revenue",
        header: "Revenue",
        aggregationFn: aggFn as "sum" | "mean" | "count",
        aggregatedCell: ({ getValue }) => {
          const v = getValue();
          return v != null
            ? `${aggFn}: ${typeof v === "number" ? v : String(v)}`
            : null;
        },
      },
    ];

    // Sum: US = 100+200+80 = 380
    const { unmount: u1 } = render(
      <DataGrid
        key="grp-sum"
        columns={makeColumns("sum")}
        data={data}
        enableGrouping
        initialGrouping={["country"]}
        enablePagination={false}
      />,
    );
    expect(screen.getByText("sum: 380")).toBeInTheDocument();
    u1();

    // Count: US has 3 rows
    const { unmount: u2 } = render(
      <DataGrid
        key="grp-count"
        columns={makeColumns("count")}
        data={data}
        enableGrouping
        initialGrouping={["country"]}
        enablePagination={false}
      />,
    );
    // Both US and UK have 3 rows
    expect(screen.getAllByText("count: 3")).toHaveLength(2);
    u2();

    // Mean: US = 380/3 ≈ 126.67
    render(
      <DataGrid
        key="grp-mean"
        columns={makeColumns("mean")}
        data={data}
        enableGrouping
        initialGrouping={["country"]}
        enablePagination={false}
      />,
    );
    // Mean of [100, 200, 80] = 126.666...
    const meanCell = screen.getByText(/mean: 126/);
    expect(meanCell).toBeInTheDocument();
  });

  it("does not show grouping UI when enableGrouping is false", () => {
    render(
      <DataGrid
        columns={columns}
        data={data}
        enableGrouping={false}
        enablePagination={false}
      />,
    );
    expect(
      screen.queryByRole("button", { name: /toggle group/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /collapse all/i }),
    ).not.toBeInTheDocument();
  });

  describe("footer range with pagination", () => {
    // 25 leaf rows in 3 groups: expanded, the pages hold 28 rows (3 headers + 25).
    const many: SalesRow[] = Array.from({ length: 25 }, (_, i) => ({
      country: ["US", "UK", "FR"][i % 3],
      city: `c${i}`,
      department: "Sales",
      revenue: i,
      headcount: i,
    }));
    const renderGrid = () =>
      render(
        <DataGrid
          columns={columns}
          data={many}
          enableGrouping
          initialGrouping={["country"]}
          enablePagination
          pageSize={10}
        />,
      );

    it("counts the group header rows the pages hold", async () => {
      const user = userEvent.setup({ delay: null });
      renderGrid();
      expect(screen.getByText("1–10 of 28")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByText("11–20 of 28")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByText("21–28 of 28")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    });

    it("shrinks to the group rows once every group is collapsed", async () => {
      const user = userEvent.setup({ delay: null });
      renderGrid();
      await user.click(screen.getByRole("button", { name: "Collapse all" }));
      expect(screen.getByText("1–3 of 3")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    });
  });
});

// #2634: TanStack resets `expanded` to {} (every group closed) whenever the
// grouped row model is rebuilt from new `data`; the grid owns the state.
describe("DataGrid grouping across new rows (#2634)", () => {
  const settle = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  const grid = (rows: SalesRow[], grouping: string[] = ["country"]) => (
    <DataGrid
      columns={columns}
      data={rows}
      enableGrouping
      initialGrouping={grouping}
      enablePagination={false}
    />
  );
  const refresh = async (
    rerender: (ui: React.ReactElement) => void,
    rows: SalesRow[],
    grouping?: string[],
  ) => {
    rerender(grid(rows, grouping));
    await settle();
  };

  it("keeps open groups open when new rows of the same shape arrive", async () => {
    const { rerender } = render(grid(data));
    await settle();
    expect(screen.getByText("Chicago")).toBeInTheDocument();
    await refresh(
      rerender,
      data.map((r) => ({ ...r })),
    );
    await refresh(
      rerender,
      data.map((r) => ({ ...r })),
    );
    expect(screen.getByText("Chicago")).toBeInTheDocument();
    expect(screen.getByText("Manchester")).toBeInTheDocument();
  });

  it("keeps a group the reader closed closed, and the other open", async () => {
    const user = userEvent.setup({ delay: null });
    const { rerender } = render(grid(data));
    await settle();
    const toggles = await screen.findAllByRole("button", {
      name: /toggle group/i,
    });
    await user.click(toggles[0]); // US
    expect(screen.queryByText("Chicago")).not.toBeInTheDocument();
    await refresh(
      rerender,
      data.map((r) => ({ ...r })),
    );
    expect(screen.queryByText("Chicago")).not.toBeInTheDocument();
    expect(screen.getByText("Manchester")).toBeInTheDocument();
  });

  it("still toggles one group, and Expand all / Collapse all, after a refresh", async () => {
    const user = userEvent.setup({ delay: null });
    const { rerender } = render(grid(data));
    await settle();
    await refresh(
      rerender,
      data.map((r) => ({ ...r })),
    );
    await user.click(screen.getByRole("button", { name: /collapse all/i }));
    expect(screen.getAllByRole("row")).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: /expand all/i }));
    expect(screen.getByText("Chicago")).toBeInTheDocument();
    const toggles = screen.getAllByRole("button", { name: /toggle group/i });
    await user.click(toggles[1]); // UK only
    expect(screen.getByText("Chicago")).toBeInTheDocument();
    expect(screen.queryByText("Manchester")).not.toBeInTheDocument();
  });

  // Current behaviour, pinned, not designed: once the reader has closed one
  // group TanStack holds `expanded` as an id map, so a group value that is new
  // after a refresh is absent from the map and arrives closed.
  it("brings a new group value in closed once the reader has closed a group", async () => {
    const user = userEvent.setup({ delay: null });
    const { rerender } = render(grid(data));
    await settle();
    const toggles = await screen.findAllByRole("button", {
      name: /toggle group/i,
    });
    await user.click(toggles[0]); // close US
    const withFr: SalesRow[] = [
      ...data,
      {
        country: "FR",
        city: "Paris",
        department: "Sales",
        revenue: 1,
        headcount: 1,
      },
    ];
    await refresh(rerender, withFr);
    expect(screen.getByText(/FR/)).toBeInTheDocument();
    expect(screen.queryByText("Paris")).not.toBeInTheDocument();
    expect(screen.getByText("Manchester")).toBeInTheDocument();
  });

  // Current behaviour, pinned: with nothing closed by the reader (`expanded`
  // still `true`) a new group value arrives open.
  it("brings a new group value in open while the reader has closed nothing", async () => {
    const { rerender } = render(grid(data));
    await settle();
    const withFr: SalesRow[] = [
      ...data,
      {
        country: "FR",
        city: "Paris",
        department: "Sales",
        revenue: 1,
        headcount: 1,
      },
    ];
    await refresh(rerender, withFr);
    expect(screen.getByText("Paris")).toBeInTheDocument();
  });

  // Current behaviour, pinned: changing the grouping columns does not touch
  // `expanded`, so with nothing closed the new groups are open.
  it("keeps groups open when the grouping columns change", async () => {
    const { rerender } = render(grid(data));
    await settle();
    await refresh(rerender, data, ["city"]);
    expect(screen.getByText("Chicago", { selector: "*" })).toBeInTheDocument();
    expect(screen.getAllByText("Sales").length).toBeGreaterThan(0);
  });
});
