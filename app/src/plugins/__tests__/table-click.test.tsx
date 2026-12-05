/**
 * What a table click carries from the grid to the resolver (#2624): the row
 * rides in `_clickedRow`, so a query column called like a control key
 * (`_clickedValue`, `_clickedColumn`) cannot reroute or corrupt the click.
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { resolveClickActions } from "@/lib/widget/resolve-click-action";
import type { DashboardWidget } from "@/lib/db/schema";

const rendered = vi.hoisted(() => ({
  onCellClick: undefined as
    | undefined
    | ((i: {
        column: string;
        value: unknown;
        row: Record<string, unknown>;
      }) => void),
}));

vi.mock("@neoboard/components", () => ({ getChartOptions: () => [] }));
vi.mock("@/components/table-renderer", () => ({
  TableRenderer: (p: { onCellClick: typeof rendered.onCellClick }) => {
    rendered.onCellClick = p.onCellClick;
    return null;
  },
}));

const { tablePlugin } = await import("../table");

describe("table plugin click point (#2624)", () => {
  const row = { name: "Alice", id: 42, _clickedValue: "evil" };

  function click() {
    const onChartClick = vi.fn();
    const Table = tablePlugin.component;
    render(<Table data={[row]} settings={{}} onChartClick={onChartClick} />);
    rendered.onCellClick?.({ column: "name", value: "Alice", row });
    return onChartClick;
  }

  it("carries the column, the cell and the row, the row under its own key", () => {
    expect(click()).toHaveBeenCalledWith({
      _clickedColumn: "name",
      _clickedValue: "Alice",
      _clickedRow: row,
    });
  });

  const widgetWith = (valueColumn?: string): DashboardWidget => ({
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
            valueColumn,
            parameterMapping: { parameterName: "p", sourceField: "name" },
          },
        ],
      },
    },
  });

  // Table of the click path end to end: the plugin builds the point, the
  // resolver reads it. The row holds a column called like a control key.
  it.each([
    ["no valueColumn", undefined, "Alice"],
    ["another column", "id", 42],
    ["a column called _clickedValue", "_clickedValue", "evil"],
  ])("with %s the parameter is %j", (_label, valueColumn, expected) => {
    const point = click().mock.calls[0][0];
    expect(
      resolveClickActions(widgetWith(valueColumn), point)?.setParameter?.value,
    ).toBe(expected);
  });
});
