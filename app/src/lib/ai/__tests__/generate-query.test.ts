import { describe, it, expect } from "vitest";
import type { GroundingModel } from "@/lib/ontology/grounding";
import {
  buildPrompt,
  parseAnswer,
  termsFound,
  modelTooLarge,
  MAX_MODEL_CHARS,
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
  it("gives the same bytes for the same inputs", () => {
    expect(buildPrompt(people, "bar", "people by name")).toEqual(
      buildPrompt(structuredClone(people), "bar", "people by name"),
    );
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
