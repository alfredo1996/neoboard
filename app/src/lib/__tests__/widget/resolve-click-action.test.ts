import { describe, it, expect } from "vitest";
import {
  resolveClickAction,
  resolveClickActions,
  deriveClickableColumns,
} from "@/lib/widget/resolve-click-action";
import type { DashboardWidget, ClickAction } from "@/lib/db/schema";

function makeWidget(overrides: Partial<DashboardWidget> = {}): DashboardWidget {
  return {
    id: "w1",
    chartType: "bar",
    connectionId: "c1",
    query: "RETURN 1",
    settings: {},
    ...overrides,
  };
}

describe("resolveClickAction", () => {
  it("returns null when widget has no click action", () => {
    const result = resolveClickAction(makeWidget(), { name: "Alice" });
    expect(result).toBeNull();
  });

  it("returns setParameter for set-parameter action", () => {
    const widget = makeWidget({
      settings: {
        title: "Movies",
        clickAction: {
          type: "set-parameter",
          parameterMapping: {
            parameterName: "selectedMovie",
            sourceField: "name",
          },
        },
      },
    });
    const result = resolveClickAction(widget, {
      name: "The Matrix",
      value: 100,
    });
    expect(result).toEqual({
      setParameter: {
        parameterName: "selectedMovie",
        value: "The Matrix",
        label: "Movies",
        sourceField: "name",
      },
    });
  });

  // #1925: a node cell used to set nothing, because a node is not a scalar.
  // Its elementId is the one value that identifies it, and is what the graph
  // transform already keys on.
  it("sets a node cell's elementId, not nothing", () => {
    const widget = makeWidget({
      settings: {
        title: "Customers",
        clickAction: {
          type: "set-parameter",
          parameterMapping: {
            parameterName: "selectedCustomer",
            sourceField: "customer",
          },
        },
      },
    });
    const result = resolveClickAction(widget, {
      customer: {
        $type: "node",
        identity: 42,
        elementId: "4:abc:42",
        labels: ["Customer"],
        properties: { name: "Ada Lovelace" },
      },
    });
    expect(result?.setParameter?.value).toBe("4:abc:42");
  });

  it("still sets nothing for an untagged object cell", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "p", sourceField: "config" },
        },
      },
    });
    expect(
      resolveClickAction(widget, { config: { labels: ["x"], properties: {} } }),
    ).toBeNull();
  });

  it("returns navigateToPageId for navigate-to-page action", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "navigate-to-page",
          targetPageId: "page-2",
        },
      },
    });
    const result = resolveClickAction(widget, { name: "Alice" });
    expect(result).toEqual({
      navigateToPageId: "page-2",
    });
  });

  it("returns both for set-parameter-and-navigate action", () => {
    const widget = makeWidget({
      settings: {
        title: "Overview",
        clickAction: {
          type: "set-parameter-and-navigate",
          parameterMapping: {
            parameterName: "dept",
            sourceField: "department",
          },
          targetPageId: "page-details",
        },
      },
    });
    const result = resolveClickAction(widget, {
      department: "Engineering",
      count: 42,
    });
    expect(result).toEqual({
      setParameter: {
        parameterName: "dept",
        value: "Engineering",
        label: "Overview",
        sourceField: "department",
      },
      navigateToPageId: "page-details",
    });
  });

  it("returns null when sourceField value is missing from point", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "missing" },
        },
      },
    });
    const result = resolveClickAction(widget, { name: "Alice" });
    expect(result).toBeNull();
  });

  it("returns null when parameterMapping is missing for set-parameter", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          // no parameterMapping
        },
      },
    });
    const result = resolveClickAction(widget, { name: "Alice" });
    expect(result).toBeNull();
  });

  it("returns null when targetPageId is missing for navigate-to-page", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "navigate-to-page",
          // no targetPageId
        },
      },
    });
    const result = resolveClickAction(widget, { name: "Alice" });
    expect(result).toBeNull();
  });

  it("uses chartType as fallback label when title is not set", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "name" },
        },
      },
    });
    const result = resolveClickAction(widget, { name: "Bob" });
    expect(result?.setParameter?.label).toBe("bar");
  });

  it("uses _clickedValue directly for table cell-click points", () => {
    const widget = makeWidget({
      settings: {
        title: "Users Table",
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "selectedName", sourceField: "" },
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: "name",
      _clickedValue: "Alice",
    });
    expect(result).toEqual({
      setParameter: {
        parameterName: "selectedName",
        value: "Alice",
        label: "Users Table",
        sourceField: "name",
      },
    });
  });

  it("uses _clickedValue when sourceField is empty string", () => {
    const widget = makeWidget({
      settings: {
        title: "Table",
        clickAction: {
          type: "set-parameter-and-navigate",
          parameterMapping: { parameterName: "dept", sourceField: "" },
          targetPageId: "page-2",
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: "department",
      _clickedValue: "Engineering",
    });
    expect(result).toEqual({
      setParameter: {
        parameterName: "dept",
        value: "Engineering",
        label: "Table",
        sourceField: "department",
      },
      navigateToPageId: "page-2",
    });
  });

  it("returns null when cell-click value is undefined", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
        },
      },
    });
    const result = resolveClickAction(widget, { _clickedColumn: "name" });
    expect(result).toBeNull();
  });

  it("allows value to be 0 (falsy but defined)", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "count", sourceField: "val" },
        },
      },
    });
    const result = resolveClickAction(widget, { val: 0 });
    expect(result?.setParameter?.value).toBe(0);
  });

  it("returns null when value is an object (non-scalar)", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "data" },
        },
      },
    });
    const result = resolveClickAction(widget, { data: { nested: true } });
    expect(result).toBeNull();
  });

  it("returns null when value is an array (non-scalar)", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "items" },
        },
      },
    });
    const result = resolveClickAction(widget, { items: [1, 2, 3] });
    expect(result).toBeNull();
  });

  it("allows null as a valid scalar value", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "val" },
        },
      },
    });
    const result = resolveClickAction(widget, { val: null });
    expect(result?.setParameter?.value).toBeNull();
  });

  it("allows boolean as a valid scalar value", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "flag", sourceField: "active" },
        },
      },
    });
    const result = resolveClickAction(widget, { active: true });
    expect(result?.setParameter?.value).toBe(true);
  });

  it("returns null when cell-click _clickedColumn is missing", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
        },
      },
    });
    const result = resolveClickAction(widget, { _clickedValue: "Alice" });
    expect(result).toBeNull();
  });

  it("returns null when cell-click _clickedColumn is empty string", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: "",
      _clickedValue: "Alice",
    });
    expect(result).toBeNull();
  });

  it("returns null when cell-click _clickedColumn is whitespace only", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: "   ",
      _clickedValue: "Alice",
    });
    expect(result).toBeNull();
  });

  it("returns null when cell-click _clickedColumn is a number (non-string)", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: 42,
      _clickedValue: "Alice",
    });
    expect(result).toBeNull();
  });

  // ─── clickableColumns validation ──────────────────────────────────────

  it("returns null when clicked column is not in clickableColumns", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
          clickableColumns: ["name", "email"],
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: "status",
      _clickedValue: "Active",
    });
    expect(result).toBeNull();
  });

  it("allows click when column is in clickableColumns", () => {
    const widget = makeWidget({
      settings: {
        title: "Users",
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
          clickableColumns: ["name", "email"],
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: "name",
      _clickedValue: "Alice",
    });
    expect(result).not.toBeNull();
    expect(result?.setParameter?.value).toBe("Alice");
  });

  it("allows click when clickableColumns is empty (all columns)", () => {
    const widget = makeWidget({
      settings: {
        title: "Users",
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
          clickableColumns: [],
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: "status",
      _clickedValue: "Active",
    });
    expect(result).not.toBeNull();
    expect(result?.setParameter?.value).toBe("Active");
  });

  it("allows click when clickableColumns is undefined (all columns)", () => {
    const widget = makeWidget({
      settings: {
        title: "Users",
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "" },
          // no clickableColumns
        },
      },
    });
    const result = resolveClickAction(widget, {
      _clickedColumn: "status",
      _clickedValue: "Active",
    });
    expect(result).not.toBeNull();
    expect(result?.setParameter?.value).toBe("Active");
  });
});

// ─── resolveClickActions (multi-rule) ─────────────────────────────────

describe("resolveClickActions", () => {
  it("returns null when widget has no click action", () => {
    const result = resolveClickActions(makeWidget(), { name: "Alice" });
    expect(result).toBeNull();
  });

  it("falls back to legacy single-rule when rules is undefined", () => {
    const widget = makeWidget({
      settings: {
        title: "Movies",
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "movie", sourceField: "name" },
        },
      },
    });
    const result = resolveClickActions(widget, { name: "The Matrix" });
    expect(result).toEqual({
      setParameter: {
        parameterName: "movie",
        value: "The Matrix",
        label: "Movies",
        sourceField: "name",
      },
    });
  });

  it("falls back to legacy single-rule when rules is empty array", () => {
    const widget = makeWidget({
      settings: {
        title: "Movies",
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "movie", sourceField: "name" },
          rules: [],
        },
      },
    });
    const result = resolveClickActions(widget, { name: "The Matrix" });
    expect(result).toEqual({
      setParameter: {
        parameterName: "movie",
        value: "The Matrix",
        label: "Movies",
        sourceField: "name",
      },
    });
  });

  it("matches table cell click to correct rule by triggerColumn", () => {
    const widget = makeWidget({
      settings: {
        title: "Users",
        clickAction: {
          type: "set-parameter",
          rules: [
            {
              id: "r1",
              triggerColumn: "name",
              type: "set-parameter",
              parameterMapping: {
                parameterName: "selectedName",
                sourceField: "name",
              },
            },
            {
              id: "r2",
              triggerColumn: "email",
              type: "set-parameter",
              parameterMapping: {
                parameterName: "selectedEmail",
                sourceField: "email",
              },
            },
          ],
        },
      },
    });
    const result = resolveClickActions(widget, {
      _clickedColumn: "name",
      _clickedValue: "Alice",
    });
    expect(result).toEqual({
      setParameter: {
        parameterName: "selectedName",
        value: "Alice",
        label: "Users",
        sourceField: "name",
      },
    });
  });

  it("matches second rule when clicking corresponding column", () => {
    const widget = makeWidget({
      settings: {
        title: "Users",
        clickAction: {
          type: "set-parameter",
          rules: [
            {
              id: "r1",
              triggerColumn: "name",
              type: "set-parameter",
              parameterMapping: {
                parameterName: "selectedName",
                sourceField: "name",
              },
            },
            {
              id: "r2",
              triggerColumn: "email",
              type: "set-parameter",
              parameterMapping: {
                parameterName: "selectedEmail",
                sourceField: "email",
              },
            },
          ],
        },
      },
    });
    const result = resolveClickActions(widget, {
      _clickedColumn: "email",
      _clickedValue: "alice@example.com",
    });
    expect(result).toEqual({
      setParameter: {
        parameterName: "selectedEmail",
        value: "alice@example.com",
        label: "Users",
        sourceField: "email",
      },
    });
  });

  it("returns null when table cell click matches no rule", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          rules: [
            {
              id: "r1",
              triggerColumn: "name",
              type: "set-parameter",
              parameterMapping: { parameterName: "x", sourceField: "name" },
            },
          ],
        },
      },
    });
    const result = resolveClickActions(widget, {
      _clickedColumn: "status",
      _clickedValue: "Active",
    });
    expect(result).toBeNull();
  });

  it("executes ALL rules for chart clicks (non-table), merging parameters", () => {
    const widget = makeWidget({
      settings: {
        title: "Sales",
        clickAction: {
          type: "set-parameter",
          rules: [
            {
              id: "r1",
              type: "set-parameter",
              parameterMapping: {
                parameterName: "category",
                sourceField: "name",
              },
            },
            {
              id: "r2",
              type: "set-parameter",
              parameterMapping: {
                parameterName: "other",
                sourceField: "value",
              },
            },
          ],
        },
      },
    });
    const result = resolveClickActions(widget, {
      name: "Electronics",
      value: 100,
    });
    expect(result).toEqual({
      setParameters: [
        {
          parameterName: "category",
          value: "Electronics",
          label: "Sales",
          sourceField: "name",
        },
        {
          parameterName: "other",
          value: 100,
          label: "Sales",
          sourceField: "value",
        },
      ],
    });
  });

  it("resolves navigate-to-page rule", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "navigate-to-page",
          rules: [
            {
              id: "r1",
              triggerColumn: "name",
              type: "navigate-to-page",
              targetPageId: "page-details",
            },
          ],
        },
      },
    });
    const result = resolveClickActions(widget, {
      _clickedColumn: "name",
      _clickedValue: "Alice",
    });
    expect(result).toEqual({
      navigateToPageId: "page-details",
    });
  });

  it("resolves set-parameter-and-navigate rule", () => {
    const widget = makeWidget({
      settings: {
        title: "Table",
        clickAction: {
          type: "set-parameter-and-navigate",
          rules: [
            {
              id: "r1",
              triggerColumn: "dept",
              type: "set-parameter-and-navigate",
              parameterMapping: {
                parameterName: "department",
                sourceField: "dept",
              },
              targetPageId: "page-dept",
            },
          ],
        },
      },
    });
    const result = resolveClickActions(widget, {
      _clickedColumn: "dept",
      _clickedValue: "Engineering",
    });
    expect(result).toEqual({
      setParameter: {
        parameterName: "department",
        value: "Engineering",
        label: "Table",
        sourceField: "dept",
      },
      navigateToPageId: "page-dept",
    });
  });

  it("returns null when rule has no parameterMapping for set-parameter type", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "set-parameter",
          rules: [{ id: "r1", triggerColumn: "name", type: "set-parameter" }],
        },
      },
    });
    const result = resolveClickActions(widget, {
      _clickedColumn: "name",
      _clickedValue: "Alice",
    });
    expect(result).toBeNull();
  });

  it("returns null when rule has no targetPageId for navigate-to-page type", () => {
    const widget = makeWidget({
      settings: {
        clickAction: {
          type: "navigate-to-page",
          rules: [
            { id: "r1", triggerColumn: "name", type: "navigate-to-page" },
          ],
        },
      },
    });
    const result = resolveClickActions(widget, {
      _clickedColumn: "name",
      _clickedValue: "Alice",
    });
    expect(result).toBeNull();
  });
});

// ─── table "Value from" (#2624) ───────────────────────────────────────

describe("resolveClickActions: table valueColumn (#2624)", () => {
  const row = { name: "Alice", id: 42, email: "a@x.io" };
  const tableWidget = (
    rules: NonNullable<ClickAction["rules"]>,
    hiddenColumns?: string | string[],
  ) =>
    makeWidget({
      chartType: "table",
      settings: {
        title: "Users",
        clickAction: { type: "set-parameter", rules },
        ...(hiddenColumns ? { chartOptions: { hiddenColumns } } : {}),
      },
    });
  const rule = (
    over: Partial<NonNullable<ClickAction["rules"]>[number]> = {},
  ): NonNullable<ClickAction["rules"]>[number] => ({
    id: "r1",
    triggerColumn: "name",
    type: "set-parameter",
    parameterMapping: { parameterName: "customer", sourceField: "email" },
    ...over,
  });
  const click = (extra: Record<string, unknown> = {}) => ({
    _clickedColumn: "name",
    _clickedValue: "Alice",
    _clickedRow: row,
    ...extra,
  });

  it("sets the value of another column of the clicked row", () => {
    const result = resolveClickActions(
      tableWidget([rule({ valueColumn: "id" })], ["id"]),
      click(),
    );
    expect(result).toEqual({
      setParameter: {
        parameterName: "customer",
        value: 42,
        label: "Users",
        sourceField: "id",
        chipLabel: "Alice",
      },
    });
  });

  it("carries the clicked cell's text as the chip label only with a valueColumn (#2655)", () => {
    expect(
      resolveClickActions(tableWidget([rule()]), click())?.setParameter,
    ).not.toHaveProperty("chipLabel");
    expect(
      resolveClickActions(
        tableWidget([rule({ valueColumn: "id" })], "id"),
        click({ _clickedValue: 90 }),
      )?.setParameter?.chipLabel,
    ).toBe("90");
  });

  it("labels the chip with the value itself when the value column is shown (#2631)", () => {
    // The user can see the value (a year beside the title), so the chip shows
    // it; only a hidden id is replaced by the name that was clicked (#2655).
    expect(
      resolveClickActions(tableWidget([rule({ valueColumn: "id" })]), click())
        ?.setParameter,
    ).not.toHaveProperty("chipLabel");
    expect(
      resolveClickActions(
        tableWidget([rule({ valueColumn: "id" })], ["email"]),
        click(),
      )?.setParameter,
    ).not.toHaveProperty("chipLabel");
  });

  it("without valueColumn sets the clicked cell, whatever the stale sourceField names", () => {
    const result = resolveClickActions(tableWidget([rule()]), click());
    expect(result?.setParameter).toEqual({
      parameterName: "customer",
      value: "Alice",
      label: "Users",
      sourceField: "name",
    });
  });

  it("sets nothing when valueColumn is not in the row", () => {
    expect(
      resolveClickActions(
        tableWidget([rule({ valueColumn: "gone" })]),
        click(),
      ),
    ).toBeNull();
  });

  it("reads the value from the row, not from a query column named like a control key", () => {
    const result = resolveClickActions(
      tableWidget([rule({ valueColumn: "_clickedValue" })]),
      click({ _clickedRow: { name: "Alice", _clickedValue: "from-row" } }),
    );
    expect(result?.setParameter?.value).toBe("from-row");
  });

  it("a graph node in the value column sets its elementId", () => {
    const node = {
      $type: "node",
      elementId: "4:abc:1",
      labels: ["P"],
      properties: {},
    };
    const result = resolveClickActions(
      tableWidget([rule({ valueColumn: "n" })]),
      click({ _clickedRow: { name: "Alice", n: node } }),
    );
    expect(result?.setParameter?.value).toBe("4:abc:1");
  });

  it("a null in the value column sets the parameter to null", () => {
    const result = resolveClickActions(
      tableWidget([rule({ valueColumn: "id" })]),
      click({ _clickedRow: { name: "Alice", id: null } }),
    );
    expect(result?.setParameter?.value).toBeNull();
  });

  const second = (over = {}) =>
    rule({
      id: "r2",
      parameterMapping: { parameterName: "other", sourceField: "x" },
      ...over,
    });

  it("every rule on the clicked column runs, each from its own valueColumn (#2649)", () => {
    const result = resolveClickActions(
      tableWidget([
        rule({ valueColumn: "id" }),
        second({ valueColumn: "email" }),
      ]),
      click(),
    );
    expect(result?.setParameter).toBeUndefined();
    expect(
      result?.setParameters?.map((p) => [p.parameterName, p.value]),
    ).toEqual([
      ["customer", 42],
      ["other", "a@x.io"],
    ]);
  });

  it("a rule on another column does not run", () => {
    const result = resolveClickActions(
      tableWidget([rule(), second({ triggerColumn: "email" })]),
      click(),
    );
    expect(result?.setParameter?.parameterName).toBe("customer");
    expect(result?.setParameters).toBeUndefined();
  });

  it("a missing value column leaves the other rule working", () => {
    const result = resolveClickActions(
      tableWidget([rule({ valueColumn: "gone" }), second()]),
      click(),
    );
    expect(result?.setParameter?.parameterName).toBe("other");
    expect(result?.setParameters).toBeUndefined();
  });

  it("two rules that open a page: the later one wins", () => {
    const nav = (id: string, targetPageId: string) =>
      rule({ id, type: "navigate-to-page", targetPageId });
    expect(
      resolveClickActions(
        tableWidget([nav("a", "p1"), nav("b", "p2")]),
        click(),
      )?.navigateToPageId,
    ).toBe("p2");
  });

  it("a legacy single action (no rules) keeps setting the clicked cell", () => {
    const widget = makeWidget({
      chartType: "table",
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "customer", sourceField: "id" },
        },
      },
    });
    const result = resolveClickActions(widget, click());
    expect(result?.setParameter?.value).toBe("Alice");
  });
});

// ─── deriveClickableColumns ───────────────────────────────────────────

describe("deriveClickableColumns", () => {
  it("returns undefined when clickAction is undefined", () => {
    expect(deriveClickableColumns(undefined)).toBeUndefined();
  });

  it("returns clickableColumns when no rules exist", () => {
    const action: ClickAction = {
      type: "set-parameter",
      clickableColumns: ["name", "email"],
    };
    expect(deriveClickableColumns(action)).toEqual(["name", "email"]);
  });

  it("returns undefined when no rules and no clickableColumns", () => {
    const action: ClickAction = { type: "set-parameter" };
    expect(deriveClickableColumns(action)).toBeUndefined();
  });

  it("returns clickableColumns when rules is empty array", () => {
    const action: ClickAction = {
      type: "set-parameter",
      clickableColumns: ["name"],
      rules: [],
    };
    expect(deriveClickableColumns(action)).toEqual(["name"]);
  });

  it("extracts triggerColumn values from rules", () => {
    const action: ClickAction = {
      type: "set-parameter",
      rules: [
        {
          id: "r1",
          triggerColumn: "name",
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "name" },
        },
        {
          id: "r2",
          triggerColumn: "email",
          type: "set-parameter",
          parameterMapping: { parameterName: "y", sourceField: "email" },
        },
      ],
    };
    expect(deriveClickableColumns(action)).toEqual(["name", "email"]);
  });

  it("returns [] (no cell clickable) when rules have no triggerColumn", () => {
    const action: ClickAction = {
      type: "set-parameter",
      rules: [
        {
          id: "r1",
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "name" },
        },
      ],
    };
    expect(deriveClickableColumns(action)).toEqual([]);
  });

  it("filters out rules without triggerColumn", () => {
    const action: ClickAction = {
      type: "set-parameter",
      rules: [
        {
          id: "r1",
          triggerColumn: "name",
          type: "set-parameter",
          parameterMapping: { parameterName: "x", sourceField: "name" },
        },
        {
          id: "r2",
          type: "set-parameter",
          parameterMapping: { parameterName: "y", sourceField: "email" },
        },
      ],
    };
    expect(deriveClickableColumns(action)).toEqual(["name"]);
  });
});
