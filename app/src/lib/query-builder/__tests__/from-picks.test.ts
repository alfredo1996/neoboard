import { describe, it, expect } from "vitest";
import type { BuilderPicks } from "@neoboard/connection";
import {
  fromPicks,
  holdsTypedText,
  toPicks,
  type StepAnswer,
} from "@/lib/query-builder/build-state";

const field = (f: string, valueType: "text" | "number") => ({
  field: f,
  displayName: f,
  group: true,
  filter: true,
  valueType,
  measures: ["sum" as const],
});
const steps: StepAnswer[] = [
  {
    entity: "Person",
    displayName: "Person",
    count: true,
    fields: [field("name", "text")],
  },
  {
    entity: "Movie",
    displayName: "Movie",
    count: true,
    fields: [field("released", "number"), field("title", "text")],
  },
];
const path = {
  start: "Person",
  steps: [
    { relationship: "ACTED_IN", direction: "out" as const, entity: "Movie" },
  ],
};
const filters = [
  { step: 1, field: "released", op: "<" as const, value: "1990" },
  { step: 1, field: "title", op: "!=" as const, value: "Top Gun" },
];

describe("fromPicks is the reverse of toPicks (#2663)", () => {
  it.each<[string, BuilderPicks]>([
    [
      "measureByGroup",
      {
        path,
        shape: "measureByGroup",
        group: { step: 0, field: "name" },
        measure: { fn: "sum", step: 1, field: "released" },
        sort: { by: "group", direction: "desc" },
        rows: 5,
        filters,
      },
    ],
    [
      "measure",
      { path, shape: "measure", measure: { fn: "count", step: 1 }, filters },
    ],
    [
      "fields",
      {
        path,
        shape: "fields",
        fields: [
          { step: 1, field: "title" },
          { step: 0, field: "name" },
        ],
        rows: 1000,
      },
    ],
    ["path", { path, shape: "path", rows: 1000, filters }],
  ])("round-trips %s", (_shape, picks) => {
    expect(toPicks(fromPicks(picks), steps)).toStrictEqual(picks);
  });
});

describe("holdsTypedText: the capitals hint (#2663)", () => {
  const at = (over: { value?: string; parameter?: string }) =>
    holdsTypedText(
      {
        ...fromPicks({ shape: "path", path }),
        filters: [{ step: 0, field: "name", op: "=", parameter: "", ...over }],
      },
      steps,
    );

  it.each<[string, { value?: string; parameter?: string }, boolean]>([
    ["a typed text", { value: "Jaws" }, true],
    ["an empty value", { value: "" }, false],
    ["a selector", { parameter: "who" }, false],
  ])("%s", (_n, filter, hinted) => {
    expect(at(filter)).toBe(hinted);
  });
});
