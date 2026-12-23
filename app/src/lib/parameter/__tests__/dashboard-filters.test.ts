import { describe, it, expect } from "vitest";
import {
  buildDashboardFilters,
  buildFilterBar,
  filterClearNames,
} from "../dashboard-filters";
import type { ParameterSourceMap } from "../collect-parameter-names";
import type { ParameterEntry } from "@/stores/parameter-store";

const src = (id: string, label?: string, page = "Overview") => ({
  widgetId: id,
  widgetTitle: `Widget ${id}`,
  pageId: `pg-${page}`,
  pageTitle: page,
  connectionId: "c",
  label,
});
const entry = (value: unknown, sourceWidgetId?: string): ParameterEntry => ({
  value,
  source: "Region",
  field: "x",
  type: "text",
  sourceType: "default",
  sourceWidgetId,
});

const map: ParameterSourceMap = {
  region: [src("w1", "Region")],
  decade: [src("w2", "Decade", "Regions")],
  actor: [src("w3")],
};

describe("buildDashboardFilters", () => {
  // UX-9 (#2334): the strip and the panel show what the selector shows.
  it("shows the label a selector stored, and the raw value when it stored none", () => {
    const f = buildDashboardFilters(map, {
      region: { ...entry("%", "w1"), label: "All continents" },
      decade: entry("1990s", "w2"),
    });
    expect(f.map((x) => [x.id, x.value])).toEqual([
      ["decade", "1990s"],
      ["region", "All continents"],
      ["actor", undefined],
    ]);
  });

  it("lists every filter the dashboard has, set first then unset, by label within each group", () => {
    const f = buildDashboardFilters(map, { decade: entry("1990s", "w2") });
    expect(f.map((x) => [x.id, x.label, x.value])).toEqual([
      ["decade", "Decade", "1990s"],
      ["actor", "Actor", undefined],
      ["region", "Region", undefined],
    ]);
  });

  it("marks a filter still on its configured default, and no other", () => {
    const f = buildDashboardFilters(map, {
      decade: entry("1990s", "w2"),
      region: { ...entry("EU", "w1"), sourceType: "selector-widget" },
    });
    expect(f.map((x) => [x.id, x.isDefault])).toEqual([
      ["decade", true],
      ["region", false],
      ["actor", false],
    ]);
  });

  it("leaves the selector out of where when its title is the filter's name", () => {
    const same: ParameterSourceMap = {
      decade: [{ ...src("w2", "Decade", "Regions"), widgetTitle: "Decade" }],
    };
    const [d] = buildDashboardFilters(same, { decade: entry("1990s", "w2") });
    expect(d.where).toBe("on Regions");
  });

  it("compares the selector's title to the filter's name after trimming", () => {
    const same: ParameterSourceMap = {
      decade: [{ ...src("w2", "Decade", "Regions"), widgetTitle: "Decade " }],
    };
    const [d] = buildDashboardFilters(same, { decade: entry("1990s", "w2") });
    expect(d.where).toBe("on Regions");
  });

  it("leaves the title out when the source has none and only its chart type stands in", () => {
    const bare: ParameterSourceMap = {
      decade: [
        {
          ...src("w2", "Decade", "Overview"),
          widgetTitle: "parameter-select",
          untitled: true,
        },
      ],
    };
    const [d] = buildDashboardFilters(bare, { decade: entry("1990s", "w2") });
    expect(d.where).toBe("on Overview");
  });

  it("says where a filter is set: its page, and the selector when it is not the filter's name", () => {
    const [d] = buildDashboardFilters(map, { decade: entry("1990s", "w2") });
    expect(d.where).toBe("Widget w2 on Regions");
    expect(d.sourceWidgetId).toBe("w2");
    expect(d.pageId).toBe("pg-Regions");
  });

  it("includes a set parameter no widget declares (e.g. from the URL), without a where", () => {
    const f = buildDashboardFilters({}, { q: entry("mov") });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ id: "q", value: "mov" });
    expect(f[0].where).toBeUndefined();
  });

  it("shows a range as one filter under its parent, and one clear removes the parent and its companions", () => {
    const f = buildDashboardFilters(
      { dates: [src("w9", "Dates")] },
      {
        dates: entry({ from: "a", to: "b" }, "w9"),
        dates_from: entry("a"),
        dates_to: entry("b"),
      },
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      id: "dates",
      label: "Dates",
      value: "a → b",
      pageId: "pg-Overview",
    });
    expect(filterClearNames("dates").sort()).toEqual(
      ["dates", "dates_from", "dates_max", "dates_min", "dates_to"].sort(),
    );
  });

  it("shows a number range as one filter", () => {
    const f = buildDashboardFilters(
      { year: [src("w8", "Year")] },
      {
        year: entry([1950, 2020]),
        year_min: entry(1950),
        year_max: entry(2020),
      },
    );
    expect(f.map((x) => [x.id, x.value])).toEqual([["year", "1950 – 2020"]]);
  });

  // #2626: which selector a chip or a Filters row opens.
  describe("selector", () => {
    const sel = (id: string, page = "Overview") => ({
      ...src(id, "Region", page),
      selector: {
        chartOptions: { parameterName: "region" },
        position: [0, 0, 0] as [number, number, number],
      },
    });
    const chart = src("chart");
    it.each([
      [
        "the one that set the value",
        [sel("a"), sel("b")],
        entry("x", "b"),
        "b",
      ],
      [
        "the first in page order when none set it",
        [sel("a"), sel("b")],
        entry("x"),
        "a",
      ],
      [
        "the selector when a click action set the value",
        [chart, sel("b")],
        entry("x", "chart"),
        "b",
      ],
      [
        "none when only click actions set it",
        [chart],
        entry("x", "chart"),
        undefined,
      ],
    ])("picks %s", (_n, sources, e, want) => {
      const [f] = buildDashboardFilters({ region: sources }, { region: e });
      expect(f.selector?.widgetId).toBe(want);
    });

    // A fullscreen card sets its value as "<id>--fullscreen".
    it("a value set from a fullscreen card still belongs to its selector, in every field", () => {
      const [f] = buildDashboardFilters(
        { region: [sel("a", "Overview"), sel("b", "Detail")] },
        { region: entry("x", "b--fullscreen") },
      );
      expect(f.selector?.widgetId).toBe("b");
      expect(f.where).toContain("Detail");
      expect(f.sourceWidgetId).toBe("b");
    });

    it("carries the title the card shows and the parent's, for the popover", () => {
      const cascading = {
        ...src("b", "Country"),
        selector: {
          chartOptions: { parentParameterName: "continent" },
          position: [0, 0, 0] as [number, number, number],
        },
      };
      const [f] = buildDashboardFilters(
        {
          country: [cascading],
          continent: [src("p", "Continent")],
        },
        {},
      ).filter((x) => x.id === "country");
      expect(f.selector?.label).toBe("Country");
      expect(f.selector?.parentLabel).toBe("Continent");
    });
  });

  it("is empty for a dashboard with no filters", () => {
    expect(buildDashboardFilters({}, {})).toEqual([]);
  });
});

describe("buildFilterBar (#2625)", () => {
  const sel = (id: string, position: [number, number, number], label = id) => ({
    ...src(id, label),
    selector: { chartOptions: {}, position },
  });
  const barMap: ParameterSourceMap = {
    // Declared out of order on purpose: the bar goes by position.
    c: [sel("wc", [1, 0, 0], "Charlie")],
    b: [sel("wb", [0, 2, 0], "Bravo")],
    a: [sel("wa", [0, 0, 3], "Alpha")],
    clicked: [src("wx", undefined)],
  };
  const ids = (p: Record<string, ParameterEntry> = {}) =>
    buildFilterBar(barMap, p).map((f) => f.id);

  it("gives every selector a chip in page, row, column order, set or not", () => {
    expect(ids()).toEqual(["a", "b", "c"]);
  });

  it("never moves a chip when its filter is set", () => {
    const set = {
      c: { ...entry("x", "wc"), sourceType: "selector-widget" as const },
    };
    expect(ids(set)).toEqual(["a", "b", "c"]);
  });

  it("adds a click-action filter only while it is set, after the selector chips", () => {
    const set = {
      clicked: { ...entry("v", "wx"), sourceType: "click-action" as const },
    };
    expect(ids(set)).toEqual(["a", "b", "c", "clicked"]);
  });

  it("gives two selectors on one parameter one chip, placed by the earlier", () => {
    const twice: ParameterSourceMap = {
      shared: [sel("w1", [2, 0, 0]), sel("w2", [0, 0, 0])],
      other: [sel("w3", [1, 0, 0])],
    };
    expect(buildFilterBar(twice, {}).map((f) => f.id)).toEqual([
      "shared",
      "other",
    ]);
  });
  it("keeps a chip when selectors on equal positions swap nothing as one is set (tie by name)", () => {
    const tied: ParameterSourceMap = {
      b: [sel("w1", [0, 0, 0])],
      a: [sel("w2", [0, 0, 0])],
    };
    const set = {
      b: { ...entry("x", "w1"), sourceType: "selector-widget" as const },
    };
    expect(buildFilterBar(tied, {}).map((f) => f.id)).toEqual(["a", "b"]);
    expect(buildFilterBar(tied, set).map((f) => f.id)).toEqual(["a", "b"]);
  });

  it("keeps the chip of a selector whose name looks like a range companion", () => {
    const own: ParameterSourceMap = {
      price: [sel("w1", [0, 0, 0])],
      price_min: [sel("w2", [0, 0, 1])],
    };
    const both = {
      price: { ...entry("1", "w1"), sourceType: "selector-widget" as const },
      price_min: {
        ...entry("2", "w2"),
        sourceType: "selector-widget" as const,
      },
    };
    expect(buildFilterBar(own, both).map((f) => f.id)).toEqual([
      "price",
      "price_min",
    ]);
  });
});

describe("buildFilterBar chip words (#2628)", () => {
  const sel = (chartOptions: Record<string, unknown>) => ({
    ...src("w1", "Period"),
    selector: { chartOptions, position: [0, 0, 0] as [number, number, number] },
  });
  const chip = (
    chartOptions: Record<string, unknown>,
    param?: Partial<ParameterEntry>,
    locale?: string,
  ) => {
    const [f] = buildFilterBar(
      { p: [sel(chartOptions)] },
      param ? { p: { ...entry(undefined, "w1"), ...param } } : {},
      locale,
    );
    return f;
  };
  const range = (value: unknown) => ({
    type: "date-range" as const,
    sourceType: "selector-widget" as const,
    value,
  });

  it.each([
    ["an optional selector", { optional: true }, "All"],
    ["an optional date", { optional: true, parameterType: "date" }, "Any time"],
    [
      "an optional date range",
      { optional: true, parameterType: "date-range" },
      "Any time",
    ],
    ["a required selector", {}, undefined],
  ])("an empty %s reads the right word", (_n, opts, value) => {
    expect(chip(opts).value).toBe(value);
  });

  it.each([
    [{ optional: true, parameterType: "date" }, "it-IT", "Qualsiasi data"],
    [{ optional: true }, "it-IT", "Tutti"],
    [{ optional: true, parameterType: "date" }, "de-DE", "Any time"],
  ])(
    "an empty optional chip %j under %s reads %s (#2668)",
    (opts, loc, word) => {
      expect(chip(opts, undefined, loc).value).toBe(word);
    },
  );

  it("an empty optional chip is no set value: it has no x and is not counted", () => {
    expect(chip({ optional: true }).isDefault).toBe(true);
    expect(chip({}).isDefault).toBeFalsy();
  });

  it.each([
    [
      "full range, Italian",
      { from: "2019-03", to: "2019-06" },
      "it-IT",
      "mar 2019 – giu 2019",
    ],
    [
      "full range, no locale",
      { from: "2019-03", to: "2019-06" },
      undefined,
      "Mar 2019 – Jun 2019",
    ],
    ["from only", { from: "2019-03", to: "" }, "it-IT", "from mar 2019"],
    ["until only", { from: "", to: "2019-06" }, "it-IT", "until giu 2019"],
  ])(
    "a Month range chip reads the field's text: %s",
    (_n, value, locale, text) => {
      expect(
        chip(
          { granularity: "month", parameterType: "date-range" },
          range(value),
          locale,
        ).value,
      ).toBe(text);
    },
  );

  // #2799: a table click stores its date as text, under the clicked words.
  it.each([
    ["date", "day", "2026-02-03", "2026-02-03", "Feb 3, 2026"],
    ["date", "day", "2026-02-03", "03/02", "Feb 3, 2026"],
    ["date", "month", "2026-02", "2026-02", "February 2026"],
    ["date", "day", "soon", "Soon", "Soon"],
    ["select", "day", "2026-02-03", "03/02", "03/02"],
  ])(
    "a clicked value on a %s selector (%s, %s as %j) reads %s",
    (parameterType, granularity, value, label, text) => {
      expect(
        chip(
          { parameterType, granularity },
          { type: "text", sourceType: "click-action", value, label },
        ).value,
      ).toBe(text);
    },
  );

  it("a Month single date chip reads the field's long text", () => {
    expect(
      chip(
        { granularity: "month", parameterType: "date" },
        { type: "date", sourceType: "selector-widget", value: "2019-03" },
        "it-IT",
      ).value,
    ).toBe("marzo 2019");
  });

  it("a Day single date chip reads the field's day text", () => {
    expect(
      chip(
        { parameterType: "date" },
        { type: "date", sourceType: "selector-widget", value: "2019-03-15" },
        "it-IT",
      ).value,
    ).toBe("15 mar 2019");
  });
});

describe("buildDashboardFilters follows the bar's chip words (#2628)", () => {
  const sel = (chartOptions: Record<string, unknown>) => ({
    ...src("w1", "Period"),
    selector: { chartOptions, position: [0, 0, 0] as [number, number, number] },
  });

  it("writes a date as its field does, in the locale", () => {
    const [f] = buildDashboardFilters(
      { p: [sel({ granularity: "month", parameterType: "date" })] },
      {
        p: {
          ...entry("2019-03", "w1"),
          type: "date",
          sourceType: "selector-widget",
        },
      },
      "it-IT",
    );
    expect(f.value).toBe("marzo 2019");
  });

  it("an empty optional selector reads All, with no 'default' tag", () => {
    const [f] = buildDashboardFilters({ p: [sel({ optional: true })] }, {});
    expect(f.value).toBe("All");
    expect(f.noFilter).toBe(true);
  });
});
