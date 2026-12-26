import { describe, it, expect } from "vitest";
import {
  QueryBuilderRefusal,
  type BuilderSteps,
  type CheckContext,
  type QueryBuilder,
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
const took = (picks: unknown, unsaidRows = false) => ({
  kind: "picks",
  picks,
  unsaidRows,
});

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

  const system = (
    chartType: ChartType = "bar",
    steps: Partial<BuilderSteps> = {},
  ) =>
    buildFillPrompt(model, chartType, SENTENCE, { ...allSteps, ...steps })
      .system;

  it("sends the same prompt bytes as Describe, the same every time", () => {
    const one = buildFillPrompt(model, "bar", SENTENCE, allSteps);
    expect(one.prompt).toBe(buildPrompt(model, "bar", SENTENCE).prompt);
    expect(buildFillPrompt(model, "bar", SENTENCE, allSteps)).toEqual(one);
    expect(one.system).toContain("The widget is a bar chart.");
    expect(one.system).toContain("You never write a query.");
  });

  it.each<ChartType>(["bar", "line", "table", "single-value", "graph"])(
    "sends the %s system text of the paid trial, byte for byte (#2663)",
    (chartType) => {
      expect(system(chartType)).toMatchSnapshot();
    },
  );

  const marks = {
    measureByGroup: '- "measureByGroup": one number per group;',
    measure: '- "measure": one number.',
    fields: '- "fields": a list of rows,',
    path: '- "path": the entities and relationships themselves.',
    fn: "MEASURE is {",
    rows: '- "rows": a whole number',
  };

  it.each<[ChartType, string[]]>([
    ["bar", ["measureByGroup", "fn", "rows"]],
    ["single-value", ["measure", "fn"]],
    ["table", ["measureByGroup", "fields", "fn", "rows"]],
    ["graph", ["path", "rows"]],
  ])("describes only the shapes of a %s chart", (chartType, shown) => {
    const text = system(chartType);
    for (const [name, mark] of Object.entries(marks)) {
      expect([name, text.includes(mark)]).toEqual([name, shown.includes(name)]);
    }
  });

  it.each([
    'at most 3 relationships, each starting at the entity the one before landed on; "steps" is [] for the start entity alone.',
    'Only entities that have every relationship on the path are kept, so "at least one" needs no filter',
    '- A field is a property whose parentKey is "entity:" followed by the key of its step\'s entity. "start" and "entity" take the key alone.',
    "a group is one exact value of one property.",
    'Without "sort" the largest number comes first; along a year or a date, sort by group, asc.',
    "group by the name and take max of that number.",
    'MEASURE is {"fn":"count","step"}, or {"fn":"sum" or "avg" or "min" or "max","step","field"} on a number property.',
    "Each entity is used once per group.",
    "an entity that has none can be counted only when it is the whole path, and never measured.",
    '- "filters": at most 3, and all must hold: {"step","field","op":"=" or "!=" or "<" or "<=" or ">" or ">=","value":TEXT}.',
    "A number is digits, with a point for decimals. A date is YYYY-MM-DD and compares by whole day. A boolean is true or false.",
    "An entity with no value never matches, not even with !=.",
    "a whole number from 1 to 10000, only when the request names how many.",
    '- "not_in_model": something the model does not list',
    '- "either_or": either this or that',
    '- "absent": that something is missing or never happened (!= does not say never), or a group with 0',
    '- "partial_text": part of a text',
    '- "relative_date": a date relative to today',
    '- "computed": a percentage, a ratio, a decade, a month or a year taken out of a date, a time of day, how many different values a property has',
    '- "measure_condition": a condition on a counted or summed number',
    "- \"relationship_itself\": a relationship's own property, kind or count (an entity's property that stores a kind is an ordinary field)",
    '- "too_long": more than 3 relationships or 3 filters',
    '- "other": two numbers or two groupings at once, other fields beside a number, a chosen order for a list, that two steps are the same one or different ones, or anything else',
    "When any part of the request does not fit, answer this instead, and never leave the part out silently:",
    '{"misfit":{"part":WORDS,"reason":REASON}}',
    "- WORDS: the words of the request that do not fit, copied exactly.",
  ])("says: %s", (line) => {
    expect(system()).toContain(line);
  });

  it("says a list is ordered by its fields and holds no more than 6", () => {
    expect(system("table")).toContain(
      'equal rows shown once, always in ascending order of the first field, then the next. "fields":[{"step","field"}], up to 6. It takes no sort.',
    );
  });

  it("says a line chart's unsorted groups come in their own order", () => {
    const text = system("line");
    expect(text).toContain(
      'Without "sort" the groups come in their own ascending order.',
    );
    expect(text).not.toContain("largest number comes first");
    expect(text).toContain("take max of that number, sorted by measure, desc.");
  });

  it.each<[string, Partial<BuilderSteps>, string[]]>([
    [
      "follow",
      { follow: false },
      ['"relationship":KEY', "at most 3 relationships,", "at least one"],
    ],
    ["filter", { filter: false }, ['- "filters"', "!=", "3 filters"]],
    [
      "typed values",
      { typedValues: false },
      ['- "filters"', "!=", "3 filters"],
    ],
    ["sort", { sort: false }, ['"sort"', "sort by"]],
    ["rows", { rows: false }, ['- "rows"', "N largest"]],
    ["a measure", { measures: ["count"] }, ['"sum"', "take max"]],
    ["a count", { measures: ["sum"] }, ['"fn":"count"', '"avg"', "take max"]],
  ])("leaves out %s where it is not declared", (_, steps, gone) => {
    const text = system("bar", steps);
    for (const mark of gone) {
      expect([mark, text.includes(mark)]).toEqual([mark, false]);
    }
  });
});

describe("readFill", () => {
  it.each([
    ["bare", answerOf(grouped)],
    ["in a json fence", "```json\n" + answerOf(grouped) + "\n```"],
    ["in a plain fence", "```\n" + answerOf(grouped) + "\n```"],
  ])("takes picks %s", (_, answer) => {
    expect(read(answer)).toEqual(took(grouped));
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
    [
      "deep nesting inside an object",
      `{"picks":{"x":${"[".repeat(100_000)}${"]".repeat(100_000)}}}`,
    ],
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

  it("counts no key inside a string that holds quotes and a colon", () => {
    const picks = {
      ...grouped,
      filters: [{ step: 0, field: "title", op: "=", value: 'a": "b' }],
    };
    expect(read(answerOf(picks))).toEqual(took(picks));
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

  const listed = { path, shape: "fields", fields: [year] };
  const drawn = { path, shape: "path" };

  it.each<[string, object, ChartType]>([
    ["fields", listed, "table"],
    ["a path", drawn, "graph"],
  ])("takes %s and asks for up to 1,000 rows", (_, picks, chartType) => {
    expect(read(answerOf(picks), chartType)).toEqual(
      took({ ...picks, rows: UNSAID_ROWS }, true),
    );
  });

  it("refuses more fields than the window lists", () => {
    const six = { ...listed, fields: Array(6).fill(year), rows: 5 };
    expect(read(answerOf(six), "table")).toEqual(took(six));
    const seven = { ...six, fields: Array(7).fill(year) };
    expect(read(answerOf(seven), "table")).toEqual({
      kind: "invalid",
      problem: "fields",
    });
  });

  it.each<[string, unknown, ChartType]>([
    [
      "sort on a path",
      { ...drawn, sort: { by: "group", direction: "asc" } },
      "graph",
    ],
    [
      // The builders honour its direction; the window has no control for it.
      "sort on fields",
      {
        path,
        shape: "fields",
        fields: [year],
        sort: { by: "group", direction: "asc" },
      },
      "table",
    ],
    ["rows", { ...single, rows: 5 }, "single-value"],
  ])("refuses a %s the window cannot show", (_, picks, chartType) => {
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

  it.each<[ChartType, string, string]>([
    ["bar", "measure", "desc"],
    ["line", "group", "asc"],
  ])(
    "asks for up to 1,000 rows on a %s chart, by %s, %s, when unsaid",
    (chartType, by, direction) => {
      expect(UNSAID_ROWS).toBe(1000);
      expect(read(answerOf(unsorted), chartType)).toEqual(
        took({ ...unsorted, sort: { by, direction }, rows: 1000 }, true),
      );
    },
  );

  it("gives one number no rows and no sort", () => {
    expect(read(answerOf(single), "single-value")).toEqual(took(single));
  });

  it("adds neither rows nor sort where the connector has none", () => {
    const ctx = ctxWith({ rows: false, sort: false });
    expect(read(answerOf(unsorted), "bar", ctx)).toEqual(took(unsorted));
  });

  const building = (build: QueryBuilder["build"]): CheckContext => ({
    ...ctxWith(),
    builder: { ...builderWith(), build },
  });

  it("builds the picks it will hand over, and refuses what cannot be", () => {
    const seen: unknown[] = [];
    const ctx = building((picks, given) => {
      seen.push(picks, given);
      throw new QueryBuilderRefusal("no such name");
    });
    expect(read(answerOf(unsorted), "bar", ctx)).toEqual({
      kind: "invalid",
      problem: "build: no such name",
    });
    expect(seen).toEqual([expect.objectContaining({ rows: 1000 }), terms]);
  });

  it("does not hide a builder's bug", () => {
    const ctx = building(() => {
      throw new TypeError("boom");
    });
    expect(() => read(answerOf(grouped), "bar", ctx)).toThrow("boom");
  });

  const misfit = (m: unknown, sentence = SENTENCE) =>
    readFill(JSON.stringify({ misfit: m }), {
      sentence,
      chartType: "bar",
      ctx: ctxWith(),
    });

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
    [SENTENCE, '"per year".', "per  Year"],
    [SENTENCE, "“Nineties”,", "Nineties"],
    [SENTENCE, "`earlier`", "earlier"],
    [SENTENCE, "ear", null],
    [SENTENCE, "Movie", null],
    [SENTENCE, "the Nine", null],
    ["since 1990", "199", null],
    ["Overage per AGE", "age", "AGE"],
    ["Un cafe\u0301 noir", "cafe", null],
    ["映画を年ごとに数えて", "年ごと", "年ごと"],
    ["นับหนังต่อปี", "ต่อปี", "ต่อปี"],
  ])("finds in %s the words %s as %s", (sentence, part, kept) => {
    expect(misfit({ part, reason: "other" }, sentence)).toEqual({
      kind: "misfit",
      part: kept,
      reason: "other",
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
