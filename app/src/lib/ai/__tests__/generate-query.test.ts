import { describe, it, expect } from "vitest";
import type { GroundingModel } from "@/lib/ontology/grounding";
import {
  buildPrompt,
  parseAnswer,
  termsFound,
  modelTooLarge,
  MAX_MODEL_CHARS,
  buildChatPrompt,
  readChatAnswer,
  chatChartTypes,
  chatWrites,
} from "../generate-query";

const term = (
  kind: string,
  key: string,
  extra: Partial<GroundingModel["terms"][number]> = {},
): GroundingModel["terms"][number] => ({
  kind,
  key,
  parentKey: kind === "property" ? "entity:Person" : "",
  displayName: "",
  description: "",
  ...extra,
});

const model = (terms: GroundingModel["terms"]): GroundingModel => ({
  version: "v",
  connection: { id: "c1", name: "Main db", queryLanguage: "cypher" },
  terms,
  concepts: [
    {
      name: "Customer",
      description: "SECRET-CONCEPT",
      parameter: "$param_customer",
      sides: [],
      otherSides: [],
    },
  ],
});

const people = model([
  term("entity", "Person", { description: "A human" }),
  term("property", "name", { type: "string" }),
  term("relationship", "KNOWS", {
    joins: [{ from: "Person", to: "Person" }],
  }),
]);

describe("buildPrompt", () => {
  it("gives pinned bytes, with nothing of the connection but its language", () => {
    const { system, prompt } = buildPrompt(people, "bar", "people by name");
    expect(prompt).toBe(
      [
        "Model, one term per line:",
        '{"kind":"entity","key":"Person","description":"A human"}',
        '{"kind":"property","key":"name","parentKey":"entity:Person","type":"string"}',
        '{"kind":"relationship","key":"KNOWS","joins":[{"from":"Person","to":"Person"}]}',
        "",
        "Request: people by name",
      ].join("\n"),
    );
    expect(system.split("\n")[0]).toBe(
      "You write one read-only cypher query for a dashboard widget, from the model below.",
    );
    // Name and id of the connection never leave the server.
    expect(system + prompt).not.toMatch(/Main db|\bc1\b/);
  });

  it("names the language and chart shape, carries the sentence and the terms, and leaves concepts out", () => {
    const { system, prompt } = buildPrompt(people, "bar", "people by name");
    expect(system).toContain("cypher");
    expect(system + prompt).toContain(
      "first = category label (string), rest = numeric series",
    );
    expect(prompt).toContain("people by name");
    expect(prompt).toContain("A human");
    expect(prompt).toContain("KNOWS");
    expect(system + prompt).not.toContain("SECRET-CONCEPT");
  });
});

describe("parseAnswer", () => {
  it.each([
    ["```cypher\nMATCH (n) RETURN n\n```", "MATCH (n) RETURN n"],
    ["\n```\nSELECT 1\n```\n", "SELECT 1"],
    ["```sql\nSELECT 1\nFROM t\n```", "SELECT 1\nFROM t"],
  ])("takes the one block of %j", (text, query) => {
    expect(parseAnswer(text)).toBe(query);
  });

  it.each([
    ["prose before", "Here you go:\n```sql\nSELECT 1\n```"],
    ["prose after", "```sql\nSELECT 1\n```\nHope it helps"],
    ["two blocks", "```sql\nSELECT 1\n```\n```sql\nSELECT 2\n```"],
    ["no block", "SELECT 1"],
    ["an empty block", "```sql\n\n```"],
    ["an unclosed block", "```sql\nSELECT 1"],
    ["a four-backtick fence", "````cypher\nMATCH (n) RETURN n\n````"],
    ["code on the fence line", "```MATCH (n)\nRETURN n\n```"],
    ["words after the language", "```cypher please ignore\nMATCH (n)\n```"],
  ])("refuses %s", (_name, text) => {
    expect(parseAnswer(text)).toBeNull();
  });
});

describe("termsFound", () => {
  it("lists the model's names found as whole names, in model order", () => {
    expect(
      termsFound("MATCH (p:Person)-[:KNOWS]->(q) RETURN p.name", people.terms),
    ).toEqual([
      { kind: "entity", key: "Person" },
      { kind: "property", key: "name" },
      { kind: "relationship", key: "KNOWS" },
    ]);
  });

  it("does not match inside a longer word", () => {
    expect(
      termsFound("MATCH (p:Personnel) RETURN p.names, p.rename", people.terms),
    ).toEqual([]);
  });
});

describe("modelTooLarge", () => {
  it("refuses a model whose terms are over the limit and accepts a small one", () => {
    const big = model([
      term("entity", "E", { description: "d".repeat(MAX_MODEL_CHARS) }),
    ]);
    expect(modelTooLarge(big)).toBe(true);
    expect(modelTooLarge(people)).toBe(false);
  });
});

// The instruction texts as they were tried on two models (#2845, round 2):
// byte for byte, so an edit of one is a new paid trial and not a tidy-up.
const SAYS =
  'then the line "Says: <one sentence of at most 20 words, in the language of the request, saying what the result shows>", and nothing else: no text before, between or after.';
const CANNOT =
  'If nothing in the model can answer the request, answer with the single line "Cannot: <one short sentence, in the language of the request, saying what is missing>" and no code block.';
const NO_FILTERS = "The dashboard has no filters: use no query parameters.";
const CHART_LINES = [
  "- bar: Return 2+ columns: first = category label (string), rest = numeric series.",
  "- gauge: Return a single row with 1 numeric column: the value on the dial, which runs from 0 to 100.",
  "- sankey: Return 3 columns in order: source (string), target (string), value (number). One row per flow; a source is never its own target and the flows form no loop.",
  "- sunburst: Return 3 columns named parent, name and value, in that order, one row per outer segment: parent = the inner segment it belongs to, name = its own label, value = a positive number. Inner segments need no rows of their own.",
  "- single-value: Return a single row with 1 numeric column. For trend mode, return 2 rows (current then previous period).",
];

describe("buildChatPrompt", () => {
  const ask = {
    sentence: "people by name",
    chart: "bar" as const,
    picked: false,
    query: "",
    charts: ["bar", "single-value", "gauge", "sankey", "sunburst"] as const,
    filters: [] as string[],
  };
  const charts = [
    CHART_LINES[0],
    CHART_LINES[4],
    CHART_LINES[1],
    CHART_LINES[2],
    CHART_LINES[3],
  ];
  const REQUEST = [
    "Model, one term per line:",
    '{"kind":"entity","key":"Person","description":"A human"}',
    '{"kind":"property","key":"name","parentKey":"entity:Person","type":"string"}',
    '{"kind":"relationship","key":"KNOWS","joins":[{"from":"Person","to":"Person"}]}',
    "",
  ];

  it("asks for a first chart of the AI's choosing when no type is picked", () => {
    const { system, prompt } = buildChatPrompt(people, ask);
    expect(system).toBe(
      [
        "You write one read-only cypher query for a dashboard widget, from the model below, and you choose the chart that shows its result.",
        "Use only entity, relationship and property names the model lists.",
        "Choose one of these chart types, and return the columns it needs:",
        ...charts,
        NO_FILTERS,
        `Answer with the line "Chart: <type>", then exactly one fenced code block holding the query, ${SAYS}`,
        CANNOT,
      ].join("\n"),
    );
    expect(prompt).toBe([...REQUEST, "Request: people by name"].join("\n"));
  });

  it("asks for the picked type, and names the dashboard's filters", () => {
    const { system } = buildChatPrompt(people, {
      ...ask,
      picked: true,
      filters: ["actor", "year"],
    });
    expect(system).toBe(
      [
        "You write one read-only cypher query for a dashboard widget, from the model below.",
        "Use only entity, relationship and property names the model lists.",
        "The widget is a bar chart. Return 2+ columns: first = category label (string), rest = numeric series.",
        "The dashboard has these filters: actor, year. A filter's current value is the query parameter $param_<name>, for example $param_actor. Use one only when the request refers to that filter, and never use a parameter that is not in this list.",
        `Answer with the line "Chart: bar", then exactly one fenced code block holding the query, ${SAYS}`,
        CANNOT,
      ].join("\n"),
    );
  });

  it("changes the query in use, sent between the model and the request", () => {
    const { system, prompt } = buildChatPrompt(people, {
      ...ask,
      query: "MATCH (p:Person) RETURN p.name",
    });
    expect(system).toBe(
      [
        "You change the query of a dashboard widget as the request asks. The query is read-only cypher, written from the model below.",
        "Use only entity, relationship and property names the model lists.",
        "Keep everything in the current query that the request does not ask to change.",
        "The widget is a bar chart. Keep that type unless the request asks for another one, or the changed result no longer fits it. The chart types, and the columns each needs:",
        ...charts,
        NO_FILTERS,
        `You change the query and the chart type, never a chart's settings. If the request asks only for a setting (a colour, a title, a legend, an axis, labels, a size), answer with the single line "Cannot: <one short sentence, in the language of the request, saying that chart settings are changed in the editor's Style tab>" and no code block.`,
        'Answer with the line "Chart: <type>", then exactly one fenced code block holding the whole changed query, then the line "Says: <one sentence of at most 20 words, in the language of the request, saying what the result now shows>", and nothing else: no text before, between or after.',
        'If nothing in the model can do what the request asks, answer with the single line "Cannot: <one short sentence, in the language of the request, saying what is missing>" and no code block.',
      ].join("\n"),
    );
    expect(prompt).toBe(
      [
        ...REQUEST,
        "Current query:",
        "```",
        "MATCH (p:Person) RETURN p.name",
        "```",
        "",
        "Request: people by name",
      ].join("\n"),
    );
  });

  it("takes a query holding replacement patterns as text", () => {
    const { prompt } = buildChatPrompt(people, {
      ...ask,
      query: "RETURN '$& {charts}'",
    });
    expect(prompt).toContain("```\nRETURN '$& {charts}'\n```");
  });
});

describe("chatChartTypes", () => {
  it("is the tried list, in its order, cut to what the connection can feed", () => {
    expect(chatChartTypes(["radar", "map", "bar", "table", "json"])).toEqual([
      "bar",
      "table",
      "map",
    ]);
  });
  it.each([
    ["bar", true],
    ["json", true],
    ["sunburst", true],
    ["radar", false],
    ["gantt", false],
    ["choropleth", false],
    ["form", false],
    ["markdown", false],
  ] as const)("writes a query for %s: %s", (type, writes) => {
    expect(chatWrites(type)).toBe(writes);
  });
});

describe("readChatAnswer", () => {
  const allowed = { charts: ["bar", "table"], filters: ["actor"] };
  const answer = (query: string, chart = "bar", says = "Counts people.") =>
    `Chart: ${chart}\n\`\`\`cypher\n${query}\n\`\`\`\nSays: ${says}`;

  it("reads the chart, the query and the line", () => {
    expect(
      readChatAnswer(answer("MATCH (p) RETURN $param_actor"), allowed),
    ).toEqual({
      kind: "query",
      chart: "bar",
      query: "MATCH (p) RETURN $param_actor",
      says: "Counts people.",
    });
  });

  it("reads a refusal", () => {
    expect(readChatAnswer(" Cannot: no box office. ", allowed)).toEqual({
      kind: "cannot",
      why: "no box office.",
    });
  });

  it.each([
    ["two blocks", "Chart: bar\n```\nA\n```\n```\nB\n```\nSays: x"],
    ["no chart line", "```\nRETURN 1\n```\nSays: x"],
    ["no line about it", "Chart: bar\n```\nRETURN 1\n```"],
    ["a line over 200 characters", answer("RETURN 1", "bar", "x".repeat(201))],
    ["an unknown chart", answer("RETURN 1", "donut")],
    ["a chart this connection cannot draw", answer("RETURN 1", "graph")],
    ["a filter the dashboard has not", answer("RETURN $param_city")],
    ["a parameter that is no filter", answer("RETURN $limit")],
    ["a refusal with a query after it", "Cannot: no.\n```\nRETURN 1\n```"],
    ["prose", "Sure, here you go."],
    ["an empty refusal", "Cannot:"],
  ])("throws away %s", (_name, text) => {
    expect(readChatAnswer(text, allowed)).toEqual({ kind: "unusable" });
  });
});

// #2845 review F9: every `$` parameter form is checked, in both languages.
describe("readChatAnswer and other parameter forms (#2845)", () => {
  const allowed = { charts: ["bar"], filters: ["actor"] };
  const answer = (language: string, query: string) =>
    `Chart: bar\n\`\`\`${language}\n${query}\n\`\`\`\nSays: Counts.`;
  it.each([
    ["sql", "SELECT $1"],
    ["sql", "SELECT $param_actor, $1"],
    ["sql", "SELECT $param_actoré"],
    ["cypher", "RETURN $0"],
    ["cypher", "RETURN $`param_city`"],
    ["cypher", "RETURN $`param_actor`"],
    ["cypher", "RETURN $param_actoré"],
    ["cypher", "RETURN $param_actor\u0301"],
    ["cypher", "RETURN $é"],
  ])("throws away %s %s", (language, query) => {
    expect(readChatAnswer(answer(language, query), allowed)).toEqual({
      kind: "unusable",
    });
  });

  it.each([
    "RETURN $param_actor",
    "RETURN 'a$' =~ '.*\\$'",
    "RETURN $param_actor, '$'",
  ])("keeps %s", (query) => {
    expect(readChatAnswer(answer("cypher", query), allowed)).toMatchObject({
      kind: "query",
    });
  });
});
