import { describe, it, expect } from "vitest";
import { pluginRegistry } from "@/plugins";
import { chosenType, drawnAs, fittingChartTypes } from "../fitting-chart-types";
import type { ChartType } from "../chart-helpers";

const ALL: ChartType[] = [
  "bar",
  "line",
  "pie",
  "single-value",
  "gauge",
  "graph",
  "table",
];
const get = (type: string) => pluginRegistry.get(type);
const fits = (data: unknown, feedable: ChartType[] = ALL) =>
  fittingChartTypes(data, get, feedable);

const node = {
  $type: "node",
  elementId: "1",
  labels: ["Movie"],
  properties: {},
};

const names = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `g${i}`, count: i }));

describe("fittingChartTypes", () => {
  it.each<[string, unknown, ChartType[]]>([
    ["a node", [{ m: node }], ["graph", "table"]],
    ["a node in a list", [{ ms: [node] }], ["graph", "table"]],
    ["one number", [{ movies: 38 }], ["single-value", "gauge", "table"]],
    [
      "one number past a double, as text",
      [{ movies: "9007199254740993" }],
      ["single-value", "gauge", "table"],
    ],
    [
      "years in order and numbers",
      [
        { year: 1999, count: 3 },
        { year: 2003, count: 1 },
      ],
      ["line", "bar", "table"],
    ],
    [
      "dates in order, with a row that has none",
      [
        { day: "2024-01-01T00:00:00Z", count: 3 },
        { day: "2024-02-01T00:00:00Z", count: 1 },
        { day: null, count: 2 },
      ],
      ["line", "bar", "table"],
    ],
    [
      "names and a number",
      [
        { genre: "Drama", count: 3 },
        { genre: "Comedy", count: 1 },
      ],
      ["bar", "pie", "table"],
    ],
    ["12 names", names(12), ["bar", "pie", "table"]],
    ["13 names", names(13), ["bar", "table"]],
    [
      "names and two numbers",
      [{ genre: "Drama", count: 3, score: 4 }],
      ["bar", "table"],
    ],
    // A label is any scalar; only the order decides whether Line comes first.
    [
      "years out of order",
      [
        { year: 2003, count: 1 },
        { year: 1999, count: 3 },
      ],
      ["bar", "pie", "table"],
    ],
    [
      "dates newest first",
      [
        { day: "2024-02-01", count: 3 },
        { day: "2024-01-01", count: 1 },
      ],
      ["bar", "pie", "table"],
    ],
    [
      "months as numbers",
      [
        { month: 1, count: 3 },
        { month: 2, count: 1 },
      ],
      ["bar", "pie", "table"],
    ],
    [
      "booleans and a count",
      [
        { adult: true, count: 3 },
        { adult: false, count: 1 },
      ],
      ["bar", "pie", "table"],
    ],
    [
      "one row of two numbers is no line",
      [{ movies: 2000, people: 5 }],
      ["bar", "pie", "table"],
    ],
    [
      "one of the number columns is all null",
      [{ genre: "Drama", count: 3, score: null }],
      ["bar", "table"],
    ],
    [
      "a negative value has no slice",
      [
        { genre: "Drama", profit: -3 },
        { genre: "Comedy", profit: 1 },
      ],
      ["bar", "table"],
    ],
    ["a list as the label", [{ a: ["x"], count: 1 }], ["table"]],
    ["a label column that is all null", [{ a: null, count: 1 }], ["table"]],
    ["several text columns", [{ a: "x", b: "y" }], ["table"]],
    ["one row, one text", [{ a: "x" }], ["table"]],
    ["a column that is all null", [{ genre: "Drama", count: null }], ["table"]],
    ["no rows", [], []],
    ["not rows", undefined, []],
    ["rows with no columns", [{}], []],
  ])("%s", (_name, data, expected) => {
    expect(fits(data)).toEqual(expected);
  });

  it("does not read an untagged object with labels and properties as a graph", () => {
    expect(fits([{ m: { labels: ["Movie"], properties: {} } }])).toEqual([
      "table",
    ]);
  });

  it("never offers a type whose own check rejects the result", () => {
    const rejecting = (type: string) =>
      type === "single-value" ? { validate: () => "no" } : get(type);
    expect(fittingChartTypes([{ n: 1 }], rejecting, ALL)).toEqual([
      "gauge",
      "table",
    ]);
  });

  it("does not offer a type the connection cannot feed", () => {
    expect(fits([{ m: node }], ["table", "bar"])).toEqual(["table"]);
  });
});

const PER_YEAR = [
  { year: 1999, count: 3 },
  { year: 2003, count: 1 },
];
const PLACES = [
  { lat: 1.5, lng: 2.5, name: "a" },
  { lat: 3.5, lng: 4.5, name: "b" },
];
const WITH_MAP: ChartType[] = [...ALL, "map"];

describe("drawnAs (#2845)", () => {
  it("is the shape rule's list, the type keeping its place in it", () => {
    expect(drawnAs(PER_YEAR, "bar", get, ALL)).toEqual([
      "line",
      "bar",
      "table",
    ]);
  });
  it("leads with a type the shape rule does not name, when its own check takes the rows", () => {
    expect(drawnAs(PLACES, "map", get, WITH_MAP)[0]).toBe("map");
    expect(drawnAs([{ x: "a" }], "map", get, WITH_MAP)).not.toContain("map");
  });
  it("leaves such a type out on a connection that cannot feed it", () => {
    expect(drawnAs(PLACES, "map", get, ALL)).not.toContain("map");
  });
});

describe("chosenType (#2845)", () => {
  const choose = (
    over: Partial<Parameters<typeof chosenType>[1]>,
    rows: unknown = PER_YEAR,
  ) =>
    chosenType(
      rows,
      { current: "bar", ai: "line", picked: false, followUp: false, ...over },
      get,
      WITH_MAP,
    );

  it.each<[string, Parameters<typeof choose>, ChartType]>([
    ["the AI's when none is picked", [{}], "line"],
    ["the first that fits when the AI's does not", [{ ai: "pie" }], "line"],
    ["the picked one, on a first question", [{ picked: true }], "bar"],
    [
      "the AI's on a follow-up, which changes it only when asked",
      [{ picked: true, followUp: true }],
      "line",
    ],
    [
      "the picked one when a follow-up names one the rows cannot feed",
      [{ picked: true, followUp: true, ai: "single-value" }],
      "bar",
    ],
    [
      "another when the rows stop fitting the picked one",
      [{ picked: true, current: "gauge" }],
      "line",
    ],
    ["the AI's with no rows to judge by", [{ ai: "pie" }, []], "pie"],
    ["a map the AI names for places", [{ ai: "map" }, PLACES], "map"],
  ])("draws %s", (_name, args, expected) => {
    expect(choose(...args)).toBe(expected);
  });
});
