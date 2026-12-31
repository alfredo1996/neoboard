import { describe, expect, it } from "vitest";
import type { DashboardLayoutV2 } from "@/lib/db/schema";
import { collectSelectors, filterNames } from "../selectors";

const sel = (
  name: unknown,
  type: string,
  title?: string,
  chartType = "parameter-select",
) => ({
  id: String(name),
  chartType,
  connectionId: "",
  query: "",
  settings: {
    title,
    chartOptions: { parameterName: name, parameterType: type },
  },
});
const layout = (widgets: unknown[]) =>
  ({ pages: [{ id: "p", widgets }] }) as unknown as DashboardLayoutV2;

describe("collectSelectors", () => {
  it("lists selector widgets by name, kind and title", () => {
    expect(
      collectSelectors(
        layout([sel("year", "text", "Year"), sel("g", "multi-select")]),
      ),
    ).toEqual([
      { name: "year", title: "Year", kind: "text" },
      { name: "g", title: "g", kind: "multi-select" },
    ]);
  });
  it("leaves out other widgets, a name that cannot be a parameter, and repeats", () => {
    expect(
      collectSelectors(
        layout([
          sel("bar", "select", "x", "bar"),
          sel("bad name", "select"),
          sel("year", "text", "A"),
          sel("year", "date", "B"),
        ]),
      ),
    ).toEqual([{ name: "year", title: "A", kind: "text" }]);
  });
  it("reads a cascading select as the select it is, so it still fits a field", () => {
    expect(collectSelectors(layout([sel("city", "cascading-select")]))).toEqual(
      [{ name: "city", title: "city", kind: "select" }],
    );
  });
  // F5: these send `2024-03` or `2024`, which is no day.
  it.each([
    ["day", "date"],
    ["month", "date-month"],
    ["year", "date-year"],
  ])("reads a date selector by %s as %s", (granularity, kind) => {
    const w = sel("when", "date");
    Object.assign(w.settings.chartOptions, { granularity });
    expect(collectSelectors(layout([w]))?.[0].kind).toBe(kind);
  });
  // The Widget Library has no dashboard: unknown, not an empty one.
  it("does not know them without a layout", () => {
    expect(collectSelectors(undefined)).toBeUndefined();
  });
});

describe("filterNames (#2845)", () => {
  it.each([
    ["select", ["x"]],
    ["multi-select", ["x"]],
    ["date-month", ["x"]],
    ["date-range", ["x_from", "x_to"]],
    ["date-relative", ["x_from", "x_to"]],
    ["number-range", ["x_min", "x_max"]],
  ])("names the parameters a %s filter sets", (kind, names) => {
    expect(filterNames([{ name: "x", title: "X", kind }])).toEqual(names);
  });
  it("is none without a dashboard", () => {
    expect(filterNames(undefined)).toEqual([]);
  });
});
