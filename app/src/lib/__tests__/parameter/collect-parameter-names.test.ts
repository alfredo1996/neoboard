import { describe, it, expect } from "vitest";
import {
  collectParameterNames,
  findParameterCollisions,
  getWidgetParameterNames,
  aggregateClickActionParamNames,
  buildParameterSourceMap,
  buildParameterConsumerMap,
  drivenWidgetIds,
  clickParameterNames,
  queryParameterNames,
} from "@/lib/parameter/collect-parameter-names";
import type {
  DashboardLayoutV2,
  DashboardPage,
  DashboardWidget,
} from "@/lib/db/schema";

function makeLayout(pages: DashboardLayoutV2["pages"]): DashboardLayoutV2 {
  return { version: 2, pages };
}

describe("collectParameterNames", () => {
  it("returns empty array for empty layout", () => {
    const layout = makeLayout([]);
    expect(collectParameterNames(layout)).toEqual([]);
  });

  it("returns empty array for page with no widgets", () => {
    const layout = makeLayout([
      { id: "p1", title: "Page 1", widgets: [], gridLayout: [] },
    ]);
    expect(collectParameterNames(layout)).toEqual([]);
  });

  it("extracts parameterName from click action parameterMapping", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN 1",
            settings: {
              clickAction: {
                type: "set-parameter",
                parameterMapping: {
                  parameterName: "selectedMovie",
                  sourceField: "name",
                },
              },
            },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    expect(collectParameterNames(layout)).toEqual(["selectedMovie"]);
  });

  it("extracts $param_xxx references from widget queries", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "table",
            connectionId: "c1",
            query:
              "SELECT * FROM users WHERE name = $param_selectedName AND dept = $param_dept",
            settings: {},
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    expect(collectParameterNames(layout)).toEqual(["dept", "selectedName"]);
  });

  it("extracts parameterName from param-select widget chartOptions", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              chartOptions: { parameterName: "region" },
            },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    expect(collectParameterNames(layout)).toEqual(["region"]);
  });

  it("deduplicates and sorts names from multiple sources", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "bar",
            connectionId: "c1",
            query: "MATCH (n) WHERE n.name = $param_dept RETURN n",
            settings: {
              clickAction: {
                type: "set-parameter",
                parameterMapping: {
                  parameterName: "dept",
                  sourceField: "department",
                },
              },
            },
          },
          {
            id: "w2",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              chartOptions: { parameterName: "dept" },
            },
          },
          {
            id: "w3",
            chartType: "table",
            connectionId: "c1",
            query: "SELECT * FROM t WHERE x = $param_alpha",
            settings: {},
          },
        ],
        gridLayout: [
          { i: "w1", x: 0, y: 0, w: 4, h: 3 },
          { i: "w2", x: 4, y: 0, w: 4, h: 3 },
          { i: "w3", x: 8, y: 0, w: 4, h: 3 },
        ],
      },
    ]);
    expect(collectParameterNames(layout)).toEqual(["alpha", "dept"]);
  });

  it("scans across multiple pages", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN $param_foo",
            settings: {},
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
      {
        id: "p2",
        title: "Page 2",
        widgets: [
          {
            id: "w2",
            chartType: "table",
            connectionId: "c1",
            query: "SELECT $param_bar",
            settings: {},
          },
        ],
        gridLayout: [{ i: "w2", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    expect(collectParameterNames(layout)).toEqual(["bar", "foo"]);
  });
});

describe("findParameterCollisions", () => {
  it("returns empty array when no other widget uses the parameter name", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: { chartOptions: { parameterName: "region" } },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    expect(findParameterCollisions(layout, "w1", "region")).toEqual([]);
  });

  it("returns empty array when parameterName is empty string", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: { chartOptions: { parameterName: "region" } },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    expect(findParameterCollisions(layout, "w1", "")).toEqual([]);
  });

  it("detects collision with another param-select widget sharing the same name", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: { chartOptions: { parameterName: "region" } },
          },
          {
            id: "w2",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              title: "Region Picker",
              chartOptions: { parameterName: "region" },
            },
          },
        ],
        gridLayout: [
          { i: "w1", x: 0, y: 0, w: 4, h: 3 },
          { i: "w2", x: 4, y: 0, w: 4, h: 3 },
        ],
      },
    ]);
    expect(findParameterCollisions(layout, "w1", "region")).toEqual([
      { widgetId: "w2", title: "Region Picker" },
    ]);
  });

  it("detects collision with a click-action parameterMapping sharing the same name", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: { chartOptions: { parameterName: "dept" } },
          },
          {
            id: "w2",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN 1",
            settings: {
              title: "Department Bar",
              clickAction: {
                type: "set-parameter",
                parameterMapping: {
                  parameterName: "dept",
                  sourceField: "name",
                },
              },
            },
          },
        ],
        gridLayout: [
          { i: "w1", x: 0, y: 0, w: 4, h: 3 },
          { i: "w2", x: 4, y: 0, w: 4, h: 3 },
        ],
      },
    ]);
    expect(findParameterCollisions(layout, "w1", "dept")).toEqual([
      { widgetId: "w2", title: "Department Bar" },
    ]);
  });

  it("detects collision from a click-action rule sharing the same name", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: { chartOptions: { parameterName: "movie" } },
          },
          {
            id: "w2",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN 1",
            settings: {
              title: "Movie Bar",
              clickAction: {
                type: "set-parameter",
                rules: [
                  {
                    id: "r1",
                    type: "set-parameter",
                    parameterMapping: {
                      parameterName: "movie",
                      sourceField: "title",
                    },
                  },
                ],
              },
            },
          },
        ],
        gridLayout: [
          { i: "w1", x: 0, y: 0, w: 4, h: 3 },
          { i: "w2", x: 4, y: 0, w: 4, h: 3 },
        ],
      },
    ]);
    expect(findParameterCollisions(layout, "w1", "movie")).toEqual([
      { widgetId: "w2", title: "Movie Bar" },
    ]);
  });

  it("returns multiple collisions when several widgets share the same name", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: { chartOptions: { parameterName: "region" } },
          },
          {
            id: "w2",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              title: "Region A",
              chartOptions: { parameterName: "region" },
            },
          },
          {
            id: "w3",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN 1",
            settings: {
              title: "Region Bar",
              clickAction: {
                type: "set-parameter",
                parameterMapping: { parameterName: "region", sourceField: "r" },
              },
            },
          },
        ],
        gridLayout: [
          { i: "w1", x: 0, y: 0, w: 4, h: 3 },
          { i: "w2", x: 4, y: 0, w: 4, h: 3 },
          { i: "w3", x: 8, y: 0, w: 4, h: 3 },
        ],
      },
    ]);
    const result = findParameterCollisions(layout, "w1", "region");
    expect(result).toHaveLength(2);
    expect(result.map((c) => c.widgetId).sort()).toEqual(["w2", "w3"]);
  });

  it("excludes the current widget from collision results", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: { chartOptions: { parameterName: "selected" } },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    expect(findParameterCollisions(layout, "w1", "selected")).toEqual([]);
  });

  it("detects collisions across multiple pages", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: { chartOptions: { parameterName: "user" } },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
      {
        id: "p2",
        title: "Page 2",
        widgets: [
          {
            id: "w2",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              title: "User Picker 2",
              chartOptions: { parameterName: "user" },
            },
          },
        ],
        gridLayout: [{ i: "w2", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    expect(findParameterCollisions(layout, "w1", "user")).toEqual([
      { widgetId: "w2", title: "User Picker 2" },
    ]);
  });
});

describe("getWidgetParameterNames", () => {
  it("returns empty array for widget with no click action or param-select", () => {
    expect(
      getWidgetParameterNames({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "RETURN 1",
        settings: {},
      }),
    ).toEqual([]);
  });

  it("extracts parameterName from click action top-level parameterMapping", () => {
    expect(
      getWidgetParameterNames({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "RETURN 1",
        settings: {
          clickAction: {
            type: "set-parameter",
            parameterMapping: { parameterName: "foo", sourceField: "x" },
          },
        },
      }),
    ).toEqual(["foo"]);
  });

  it("extracts parameterName from click action rules", () => {
    expect(
      getWidgetParameterNames({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "RETURN 1",
        settings: {
          clickAction: {
            type: "set-parameter",
            rules: [
              {
                id: "r1",
                type: "set-parameter",
                parameterMapping: { parameterName: "a", sourceField: "x" },
              },
              {
                id: "r2",
                type: "set-parameter",
                parameterMapping: { parameterName: "b", sourceField: "y" },
              },
            ],
          },
        },
      }),
    ).toEqual(["a", "b"]);
  });

  it("extracts parameterName from param-select chartOptions", () => {
    expect(
      getWidgetParameterNames({
        id: "w1",
        chartType: "parameter-select",
        connectionId: "c1",
        query: "",
        settings: { chartOptions: { parameterName: "region" } },
      }),
    ).toEqual(["region"]);
  });

  it("does not extract param-select name from non-param-select chart type", () => {
    expect(
      getWidgetParameterNames({
        id: "w1",
        chartType: "bar",
        connectionId: "c1",
        query: "",
        settings: { chartOptions: { parameterName: "region" } },
      }),
    ).toEqual([]);
  });

  it("collects from both click action and rules", () => {
    const result = getWidgetParameterNames({
      id: "w1",
      chartType: "bar",
      connectionId: "c1",
      query: "RETURN 1",
      settings: {
        clickAction: {
          type: "set-parameter",
          parameterMapping: { parameterName: "top", sourceField: "x" },
          rules: [
            {
              id: "r1",
              type: "set-parameter",
              parameterMapping: {
                parameterName: "ruleParam",
                sourceField: "y",
              },
            },
          ],
        },
      },
    });
    expect(result).toEqual(["top", "ruleParam"]);
  });
});

describe("aggregateClickActionParamNames", () => {
  it("returns empty array when click action is disabled", () => {
    expect(aggregateClickActionParamNames(false, "foo", [])).toEqual([]);
  });

  it("returns top-level parameter name when set", () => {
    expect(aggregateClickActionParamNames(true, "selected", [])).toEqual([
      "selected",
    ]);
  });

  it("trims whitespace from top-level parameter name", () => {
    expect(aggregateClickActionParamNames(true, "  name  ", [])).toEqual([
      "name",
    ]);
  });

  it("skips empty top-level parameter name", () => {
    expect(
      aggregateClickActionParamNames(true, "", [
        { parameterMapping: { parameterName: "fromRule" } },
      ]),
    ).toEqual(["fromRule"]);
  });

  it("collects from rules", () => {
    expect(
      aggregateClickActionParamNames(true, "", [
        { parameterMapping: { parameterName: "a" } },
        { parameterMapping: { parameterName: "b" } },
      ]),
    ).toEqual(["a", "b"]);
  });

  it("deduplicates names", () => {
    expect(
      aggregateClickActionParamNames(true, "dup", [
        { parameterMapping: { parameterName: "dup" } },
        { parameterMapping: { parameterName: "other" } },
      ]),
    ).toEqual(["dup", "other"]);
  });

  it("handles rules without parameterMapping", () => {
    expect(
      aggregateClickActionParamNames(true, "top", [
        { parameterMapping: undefined },
        { parameterMapping: { parameterName: "rule1" } },
      ]),
    ).toEqual(["top", "rule1"]);
  });
});

describe("buildParameterSourceMap", () => {
  it("returns empty map for empty layout", () => {
    const layout = makeLayout([]);
    expect(buildParameterSourceMap(layout)).toEqual({});
  });

  it("maps param-select widget to its parameterName", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              title: "Region Picker",
              chartOptions: { parameterName: "region" },
            },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    const map = buildParameterSourceMap(layout);
    expect(map).toEqual({
      region: [
        {
          widgetId: "w1",
          widgetTitle: "Region Picker",
          label: "Region Picker",
          pageId: "p1",
          pageTitle: "Page 1",
          // So a gated widget can tell whether the selector feeding it sits
          // on a connection a sibling has found dead (#1678).
          connectionId: "c1",
          selector: {
            chartOptions: { parameterName: "region" },
            database: undefined,
            // Page, row, column: where the chip goes on the filter bar (#2625).
            position: [0, 0, 0],
          },
        },
      ],
    });
  });

  it("maps click-action widget to its parameterMapping.parameterName", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Overview",
        widgets: [
          {
            id: "w1",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN 1",
            settings: {
              title: "Sales Chart",
              clickAction: {
                type: "set-parameter",
                parameterMapping: {
                  parameterName: "selectedItem",
                  sourceField: "name",
                },
              },
            },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    const map = buildParameterSourceMap(layout);
    expect(map).toEqual({
      selectedItem: [
        {
          widgetId: "w1",
          widgetTitle: "Sales Chart",
          pageId: "p1",
          pageTitle: "Overview",
          connectionId: "c1",
        },
      ],
    });
  });

  it("includes click-action rules", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN 1",
            settings: {
              title: "Multi-Rule Bar",
              clickAction: {
                type: "set-parameter",
                parameterMapping: { parameterName: "top", sourceField: "x" },
                rules: [
                  {
                    id: "r1",
                    type: "set-parameter",
                    parameterMapping: {
                      parameterName: "ruleParam",
                      sourceField: "y",
                    },
                  },
                ],
              },
            },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    const map = buildParameterSourceMap(layout);
    expect(Object.keys(map).sort()).toEqual(["ruleParam", "top"]);
    expect(map.top).toHaveLength(1);
    expect(map.ruleParam).toHaveLength(1);
    expect(map.top[0].widgetId).toBe("w1");
    expect(map.ruleParam[0].widgetId).toBe("w1");
  });

  it("places a selector by its page, then its row, then its column, whatever the widget order", () => {
    const sel = (id: string, name: string) => ({
      id,
      chartType: "parameter-select",
      connectionId: "c1",
      query: "",
      settings: { chartOptions: { parameterName: name } },
    });
    const layout = makeLayout([
      {
        id: "p1",
        title: "A",
        widgets: [
          sel("late", "late"),
          sel("right", "right"),
          sel("left", "left"),
        ],
        gridLayout: [
          { i: "late", x: 0, y: 5, w: 4, h: 3 },
          { i: "right", x: 6, y: 0, w: 4, h: 3 },
          { i: "left", x: 0, y: 0, w: 4, h: 3 },
        ],
      },
      {
        id: "p2",
        title: "B",
        widgets: [sel("other", "other")],
        gridLayout: [],
      },
    ] as DashboardLayoutV2["pages"]);
    const map = buildParameterSourceMap(layout);
    const at = (n: string) => map[n][0].selector?.position;
    expect(at("left")).toEqual([0, 0, 0]);
    expect(at("right")).toEqual([0, 0, 6]);
    expect(at("late")).toEqual([0, 5, 0]);
    // No grid item: after everything placed on its page.
    expect(at("other")).toEqual([1, Infinity, Infinity]);
  });

  it("collects multiple sources from different pages for the same param", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page A",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              title: "Selector A",
              chartOptions: { parameterName: "region" },
            },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
      {
        id: "p2",
        title: "Page B",
        widgets: [
          {
            id: "w2",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN 1",
            settings: {
              title: "Bar Widget",
              clickAction: {
                type: "set-parameter",
                parameterMapping: { parameterName: "region", sourceField: "r" },
              },
            },
          },
        ],
        gridLayout: [{ i: "w2", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    const map = buildParameterSourceMap(layout);
    expect(map.region).toHaveLength(2);
    expect(map.region[0]).toEqual({
      widgetId: "w1",
      widgetTitle: "Selector A",
      pageId: "p1",
      pageTitle: "Page A",
      connectionId: "c1",
      label: "Selector A",
      selector: {
        chartOptions: { parameterName: "region" },
        database: undefined,
        position: [0, 0, 0],
      },
    });
    // A click action is not a selector: no `selector` on its source.
    expect(map.region[1]).toEqual({
      widgetId: "w2",
      widgetTitle: "Bar Widget",
      pageId: "p2",
      pageTitle: "Page B",
      connectionId: "c1",
    });
  });

  it("falls back to chartType when widget has no title", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              chartOptions: { parameterName: "dept" },
            },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    const map = buildParameterSourceMap(layout);
    expect(map.dept[0].widgetTitle).toBe("parameter-select");
    expect(map.dept[0].untitled).toBe(true);
  });

  it("deduplicates when same widget sets the same param via top-level and rule", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "bar",
            connectionId: "c1",
            query: "RETURN 1",
            settings: {
              title: "Dup Widget",
              clickAction: {
                type: "set-parameter",
                parameterMapping: { parameterName: "dup", sourceField: "x" },
                rules: [
                  {
                    id: "r1",
                    type: "set-parameter",
                    parameterMapping: {
                      parameterName: "dup",
                      sourceField: "y",
                    },
                  },
                ],
              },
            },
          },
        ],
        gridLayout: [{ i: "w1", x: 0, y: 0, w: 4, h: 3 }],
      },
    ]);
    const map = buildParameterSourceMap(layout);
    // w1 sets "dup" twice (top-level + rule) but should only appear once
    expect(map.dup).toHaveLength(1);
    expect(map.dup[0].widgetId).toBe("w1");
  });

  it("does NOT include widgets that only consume params via $param_xxx in query", () => {
    const layout = makeLayout([
      {
        id: "p1",
        title: "Page 1",
        widgets: [
          {
            id: "w1",
            chartType: "parameter-select",
            connectionId: "c1",
            query: "",
            settings: {
              title: "Setter",
              chartOptions: { parameterName: "region" },
            },
          },
          {
            id: "w2",
            chartType: "table",
            connectionId: "c1",
            query: "SELECT * FROM t WHERE r = $param_region",
            settings: { title: "Consumer" },
          },
        ],
        gridLayout: [
          { i: "w1", x: 0, y: 0, w: 4, h: 3 },
          { i: "w2", x: 4, y: 0, w: 4, h: 3 },
        ],
      },
    ]);
    const map = buildParameterSourceMap(layout);
    // Only w1 sets "region"; w2 only consumes it
    expect(map.region).toHaveLength(1);
    expect(map.region[0].widgetId).toBe("w1");
  });
});

describe("buildParameterConsumerMap and drivenWidgetIds (#2369)", () => {
  const w = (
    id: string,
    over: Partial<DashboardWidget> = {},
  ): DashboardWidget => ({
    id,
    chartType: "bar",
    connectionId: "c1",
    query: "RETURN 1",
    settings: {},
    ...over,
  });
  const page = (widgets: DashboardWidget[]): DashboardPage => ({
    id: "p1",
    title: "Page",
    widgets,
    gridLayout: [],
  });
  const select = (id: string, name: string, extra = {}): DashboardWidget =>
    w(id, {
      chartType: "parameter-select",
      query: "",
      settings: { chartOptions: { parameterName: name, ...extra } },
    });

  it("lists a widget under the parameter its query, title, text or url uses, and no other", () => {
    const map = buildParameterConsumerMap(
      page([
        w("q", { query: "MATCH (a {n: $param_actor}) RETURN a" }),
        w("t", { settings: { title: "Films with $param_actor" } }),
        w("md", {
          chartType: "markdown",
          query: "",
          settings: { chartOptions: { content: "# $param_actor" } },
        }),
        w("url", {
          chartType: "iframe",
          query: "",
          settings: { chartOptions: { url: "https://x.test/?a=$param_actor" } },
        }),
        w("other", { query: "RETURN $param_genre" }),
        w("none", { query: "RETURN 1" }),
      ]),
    );
    expect(map.actor).toEqual(["q", "t", "md", "url"]);
    expect(map.genre).toEqual(["other"]);
  });

  it("lists a select under the parameter it names as its parent", () => {
    const map = buildParameterConsumerMap(
      page([select("city", "city", { parentParameterName: "year" })]),
    );
    expect(map.year).toEqual(["city"]);
  });

  it("a range filter drives the cards using its companions", () => {
    const map = buildParameterConsumerMap(
      page([
        select("f", "date"),
        w("a", {
          query: "WHERE d >= $param_date_from AND d <= $param_date_to",
        }),
        w("b", { query: "WHERE n >= $param_score_min" }),
      ]),
    );
    expect([...drivenWidgetIds(map, "date", "f")]).toEqual(["a"]);
    expect([...drivenWidgetIds(map, "score", "g")]).toEqual(["b"]);
  });

  it("a filter card is not driven by its own parameter", () => {
    const map = buildParameterConsumerMap(
      page([
        select("f", "actor", { seedQuery: "x $param_actor" }),
        w("q", { query: "RETURN $param_actor" }),
      ]),
    );
    expect(map.actor).toEqual(["f", "q"]); // the select does read it
    expect([...drivenWidgetIds(map, "actor", "f")]).toEqual(["q"]);
  });

  it("a searchable select's own $param_search is its search box, not a filter named search", () => {
    const map = buildParameterConsumerMap(
      page([
        select("s", "actor", { seedQuery: "WHERE n CONTAINS $param_search" }),
        w("q", { query: "RETURN $param_search" }),
      ]),
    );
    expect(map.search).toEqual(["q"]);
  });
});

// #2845 review F5: the names the editor chat may use beside the selectors.
describe("clickParameterNames and queryParameterNames (#2845)", () => {
  it("lists what click actions set, not what selectors set or widgets read", () => {
    const layout = {
      version: 2,
      pages: [
        {
          id: "p",
          title: "p",
          gridLayout: [],
          widgets: [
            {
              id: "a",
              chartType: "bar",
              query: "RETURN $param_read",
              settings: {
                clickAction: {
                  parameterMapping: { parameterName: "clicked" },
                  rules: [{ parameterMapping: { parameterName: "ruled" } }],
                },
              },
            },
            {
              id: "b",
              chartType: "parameter-select",
              settings: { chartOptions: { parameterName: "picked" } },
            },
          ],
        },
      ],
    } as never;
    expect(clickParameterNames(layout)).toEqual(["clicked", "ruled"]);
    expect(clickParameterNames(undefined)).toEqual([]);
  });

  it("reads the names a query holds", () => {
    expect(
      queryParameterNames("RETURN $param_a, $param_b_from, $limit"),
    ).toEqual(["a", "b_from"]);
  });
});
