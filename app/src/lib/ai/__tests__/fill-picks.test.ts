import { describe, it, expect } from "vitest";
import type {
  BuilderSteps,
  CheckContext,
  QueryBuilder,
} from "@neoboard/connection";
import type { GroundingModel } from "@/lib/ontology/grounding";
import type { ChartType } from "@/plugins/chart-types";
import { buildPrompt } from "../generate-query";
import { buildFillPrompt, readFill, UNSAID_ROWS } from "../fill-picks";

const prop = (entity: string, key: string) => ({
  kind: "property" as const,
  key,
  parentKey: `entity:${entity}`,
});
const terms: CheckContext["terms"] = [
  { kind: "entity", key: "Movie", parentKey: "" },
  { kind: "entity", key: "Person", parentKey: "" },
  {
    kind: "relationship",
    key: "ACTED_IN",
    parentKey: "",
    joins: [{ from: "Person", to: "Movie" }],
  },
  prop("Movie", "title"),
  prop("Movie", "year"),
  prop("Person", "name"),
];

const allSteps: BuilderSteps = {
  follow: true,
  filter: true,
  typedValues: true,
  measures: ["count", "sum", "avg", "min", "max"],
  path: true,
  sort: true,
  rows: true,
};

const builderWith = (steps: Partial<BuilderSteps> = {}): QueryBuilder => ({
  steps: { ...allSteps, ...steps },
  options: (path) =>
    [path.start, ...path.steps.map((s) => s.entity)].map((entity) => ({
      entity,
      count: true,
      fields: terms
        .filter((t) => t.parentKey === `entity:${entity}`)
        .map((t) => ({
          field: t.key,
          group: true,
          filter: true,
          valueType: t.key === "year" ? ("number" as const) : ("text" as const),
          measures:
            t.key === "year" ? (["sum", "avg", "min", "max"] as const) : [],
        }))
        .map((f) => ({ ...f, measures: [...f.measures] })),
    })),
  build: () => "",
});

const ctxWith = (steps: Partial<BuilderSteps> = {}): CheckContext => ({
  terms,
  visible: terms,
  builder: builderWith(steps),
});

const SENTENCE = "Movies per  Year since the Nineties, or earlier";

const read = (
  answer: string,
  chartType: ChartType = "bar",
  ctx: CheckContext = ctxWith(),
) => readFill(answer, { sentence: SENTENCE, chartType, ctx });

const path = { start: "Movie", steps: [] };
const count = { fn: "count", step: 0 };
const year = { step: 0, field: "year" };
const grouped = {
  path,
  shape: "measureByGroup",
  group: year,
  measure: count,
  sort: { by: "group", direction: "asc" },
  rows: 5,
};
const answerOf = (picks: unknown) => JSON.stringify({ picks });
const single = { path, shape: "measure", measure: count };

describe("buildFillPrompt", () => {
  const model: GroundingModel = {
    version: "v",
    connection: { id: "c1", name: "Main db", queryLanguage: "cypher" },
    terms: [
      {
        kind: "entity",
        key: "Movie",
        parentKey: "",
        displayName: "",
        description: "",
      },
    ],
    concepts: [],
  };

  it("sends the same prompt bytes as Describe, the same every time", () => {
    const one = buildFillPrompt(model, "bar", SENTENCE, ["measureByGroup"]);
    expect(one.prompt).toBe(buildPrompt(model, "bar", SENTENCE).prompt);
    expect(buildFillPrompt(model, "bar", SENTENCE, ["measureByGroup"])).toEqual(
      one,
    );
    expect(one.system).toContain("The widget is a bar chart.");
    expect(one.system).toContain("You never write a query.");
  });

  const marks = {
    measureByGroup: '- "measureByGroup": one number per group.',
    measure: '- "measure": one number.',
    fields: '- "fields": a list of rows.',
    path: '- "path": the entities and relationships themselves.',
    fn: "MEASURE is {",
    rows: '- "rows": a whole number',
  };

  it.each<[ChartType, Parameters<typeof buildFillPrompt>[3], string[]]>([
    ["bar", ["measureByGroup"], ["measureByGroup", "fn", "rows"]],
    ["single-value", ["measure"], ["measure", "fn"]],
    [
      "table",
      ["fields", "measureByGroup"],
      ["measureByGroup", "fields", "fn", "rows"],
    ],
    ["graph", ["path"], ["path", "rows"]],
  ])("describes only the shapes of a %s chart", (chartType, shapes, shown) => {
    const { system } = buildFillPrompt(model, chartType, SENTENCE, shapes);
    for (const [name, mark] of Object.entries(marks)) {
      expect([name, system.includes(mark)]).toEqual([
        name,
        shown.includes(name),
      ]);
    }
  });
});

describe("readFill", () => {
  it.each([
    ["bare", answerOf(grouped)],
    ["in a json fence", "```json\n" + answerOf(grouped) + "\n```"],
    ["in a plain fence", "```\n" + answerOf(grouped) + "\n```"],
  ])("takes picks %s", (_, answer) => {
    expect(read(answer)).toEqual({ kind: "picks", picks: grouped });
  });

  it.each([
    ["prose before", "Here: " + answerOf(grouped)],
    ["prose after a fence", "```json\n" + answerOf(grouped) + "\n```\nDone."],
    ["another language", "```js\n" + answerOf(grouped) + "\n```"],
    ["two objects", answerOf(grouped) + answerOf(grouped)],
    ["an array", `[${answerOf(grouped)}]`],
    ["null", "null"],
    ["broken JSON", '{"picks":'],
    ["nothing", ""],
    ["deep nesting", "[".repeat(100_000) + "]".repeat(100_000)],
  ])("refuses %s", (_, answer) => {
    expect(read(answer).kind).toBe("invalid");
  });

  it.each([
    ["neither", {}],
    ["both", { picks: grouped, misfit: { reason: "other" } }],
    ["another key", { picks: grouped, note: "I left one part out" }],
  ])("refuses %s of picks and misfit", (_, answer) => {
    expect(read(JSON.stringify(answer))).toEqual({
      kind: "invalid",
      problem: "keys",
    });
  });

  it.each([
    ["a top key", { ...grouped, limit: 3 }],
    ["a path key", { ...grouped, path: { ...path, end: "Person" } }],
    ["a count's field", { ...grouped, measure: { ...count, field: "year" } }],
    ["a group key", { ...grouped, group: { ...year, bucket: "decade" } }],
    [
      "a filter key",
      { ...grouped, filters: [{ ...year, op: ">", value: "1", or: "2" }] },
    ],
    ["null filters", { ...grouped, filters: null }],
    ["another shape's fields", { ...grouped, fields: [year] }],
  ])("refuses picks where %s would be dropped", (_, picks) => {
    expect(read(answerOf(picks))).toEqual({
      kind: "invalid",
      problem: "dropped",
    });
  });

  it("refuses a key written twice, which JSON keeps only once", () => {
    const answer = answerOf(grouped).replace('"rows":5', '"rows":9,"rows":5');
    expect(read(answer)).toEqual({ kind: "invalid", problem: "dropped" });
  });

  it("accepts empty filters", () => {
    expect(read(answerOf({ ...grouped, filters: [] })).kind).toBe("picks");
  });

  it("gives parsePicks' own reason", () => {
    expect(read(answerOf({ ...grouped, shape: "pie" }))).toEqual({
      kind: "invalid",
      problem: "parse: picks: unknown shape",
    });
  });

  it.each<[string, unknown, ChartType]>([
    [
      "sort",
      {
        path,
        shape: "fields",
        fields: [year],
        sort: { by: "group", direction: "asc" },
      },
      "table",
    ],
    ["rows", { ...single, rows: 5 }, "single-value"],
  ])("refuses a %s the builders would ignore", (_, picks, chartType) => {
    expect(read(answerOf(picks), chartType)).toEqual({
      kind: "invalid",
      problem: "ignored",
    });
  });

  it("refuses a selector in a filter", () => {
    const filters = [{ ...year, op: ">", parameter: "since" }];
    expect(read(answerOf({ ...grouped, filters }))).toEqual({
      kind: "invalid",
      problem: "selector",
    });
  });

  it("refuses a shape the chart cannot take", () => {
    expect(read(answerOf(single), "bar")).toEqual({
      kind: "invalid",
      problem: "shape",
    });
  });

  it("refuses a name outside the Model", () => {
    const picks = { ...grouped, path: { start: "Film", steps: [] } };
    expect(read(answerOf(picks))).toEqual({
      kind: "invalid",
      problem: 'check: The Model has no entity "Film"',
    });
  });

  const unsorted = {
    path,
    shape: "measureByGroup",
    group: year,
    measure: count,
  };

  it("asks for up to 1,000 rows and the largest first when unsaid", () => {
    expect(UNSAID_ROWS).toBe(1000);
    expect(read(answerOf(unsorted))).toEqual({
      kind: "picks",
      picks: {
        ...unsorted,
        sort: { by: "measure", direction: "desc" },
        rows: 1000,
      },
    });
  });

  it("gives one number no rows and no sort", () => {
    expect(read(answerOf(single), "single-value")).toEqual({
      kind: "picks",
      picks: single,
    });
  });

  it("adds neither rows nor sort where the connector has none", () => {
    const ctx = ctxWith({ rows: false, sort: false });
    expect(read(answerOf(unsorted), "bar", ctx)).toEqual({
      kind: "picks",
      picks: unsorted,
    });
  });

  const misfit = (m: unknown) => read(JSON.stringify({ misfit: m }));

  it.each([
    ["the sentence's own words", "per year SINCE", "per  Year since"],
    ["words not in the sentence", "after 1990", null],
    ["an empty part", "  ", null],
    ["a part that is not text", 7, null],
    ["a part that is a pattern", ".*", null],
    ["an endless part", "a ".repeat(100_000), null],
  ])("keeps of a misfit %s", (_, part, kept) => {
    expect(misfit({ part, reason: "relative_date" })).toEqual({
      kind: "misfit",
      part: kept,
      reason: "relative_date",
    });
  });

  it.each([
    ["an unlisted reason", { reason: "too hard" }],
    ["no reason", {}],
    ["no object", "either_or"],
    ["null", null],
  ])("reads %s as other", (_, m) => {
    expect(misfit(m)).toEqual({ kind: "misfit", part: null, reason: "other" });
  });
});
