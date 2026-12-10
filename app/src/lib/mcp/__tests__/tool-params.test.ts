import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  isValidSlug,
  proposeSlug,
  queryParamNames,
  toolInputShape,
  bindArguments,
} from "../tool-params";

describe("isValidSlug", () => {
  it.each([
    ["top_movies", true],
    ["a", true],
    ["a".repeat(48), true],
    ["a".repeat(49), false],
    ["1abc", false],
    ["_abc", false],
    ["Top", false],
    ["top-movies", false],
    ["top.movies", false],
    ["", false],
  ])("%s -> %s", (slug, ok) => {
    expect(isValidSlug(slug)).toBe(ok);
  });
});

describe("proposeSlug", () => {
  it.each([
    ["Actors per movie", "actors_per_movie"],
    ["  Orders -- by Month!! ", "orders_by_month"],
    ["__ underscores __", "underscores"],
    // The cut at 48 lands on the separator, which must not end the slug.
    [`${"a".repeat(47)} b`, "a".repeat(47)],
    ["2024 sales", "q_2024_sales"],
    ["Über Café", "ber_caf"],
    ["", ""],
  ])("%s -> %s", (name, slug) => {
    expect(proposeSlug(name)).toBe(slug);
  });
  it("keeps within 48 characters and stays valid", () => {
    const slug = proposeSlug("word ".repeat(30));
    expect(slug.length).toBeLessThanOrEqual(48);
    expect(isValidSlug(slug)).toBe(true);
  });
});

describe("queryParamNames", () => {
  it("lists each $param_ name once, in order, and ignores the rest", () => {
    expect(
      queryParamNames(
        "MATCH (m) WHERE m.released = $param_year AND m.t = $param_title OR $param_year > 1 AND $other = 1 AND $param_ = 2",
      ),
    ).toEqual(["year", "title"]);
  });
});

describe("toolInputShape", () => {
  const shape = toolInputShape(["year", "title", "live"], {
    year: { type: "number", description: "Release year" },
    live: { type: "boolean" },
  });
  const schema = z.object(shape).strict();

  it("has one required argument per name plus limit, nothing else", () => {
    expect(Object.keys(shape).sort()).toEqual([
      "limit",
      "live",
      "title",
      "year",
    ]);
    expect(
      schema.safeParse({ year: 1999, title: "x", live: true }).success,
    ).toBe(true);
    expect(schema.safeParse({ year: 1999, title: "x" }).success).toBe(false);
  });
  it("types: a missing spec is text; a number refuses text", () => {
    expect(
      schema.safeParse({ year: "1999", title: "x", live: true }).success,
    ).toBe(false);
    expect(schema.safeParse({ year: 1999, title: 5, live: true }).success).toBe(
      false,
    );
    expect(
      schema.safeParse({ year: 1999, title: "x", live: "yes" }).success,
    ).toBe(false);
  });
  it("limit defaults to 100 and refuses non-integers", () => {
    expect(schema.parse({ year: 1, title: "x", live: false }).limit).toBe(100);
    expect(
      schema.safeParse({ year: 1, title: "x", live: false, limit: 1.5 })
        .success,
    ).toBe(false);
  });
  it("refuses an argument the tool does not have", () => {
    expect(
      schema.safeParse({ year: 1, title: "x", live: false, extra: 1 }).success,
    ).toBe(false);
  });
  it("carries the description to the JSON schema", () => {
    const json = z.toJSONSchema(schema) as {
      properties: Record<string, { description?: string; type: string }>;
    };
    expect(json.properties.year).toMatchObject({
      type: "number",
      description: "Release year",
    });
  });
});

describe("bindArguments", () => {
  it("maps each argument to param_<name> and drops limit", () => {
    expect(bindArguments({ year: 1999, title: "x", limit: 5 })).toEqual({
      param_year: 1999,
      param_title: "x",
    });
  });
});
