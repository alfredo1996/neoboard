import { describe, expect, it } from "vitest";
import {
  edgeId,
  emptyState,
  extendsPath,
  fittingSelectors,
  holdsTypedQuery,
  modelGraph,
  pathHighlight,
  reconcile,
  selectorReason,
  shapesFor,
  stepForEdge,
  toPicks,
  isUnfinished,
  type FollowOption,
  type ModelTerm,
  type OptionsAnswer,
  type Selector,
  type StepAnswer,
} from "../build-state";

const field = (f: string, extra = {}) => ({
  field: f,
  displayName: f,
  group: true,
  filter: true,
  measures: [] as never[],
  ...extra,
});
const step = (entity: string, fields = [field("name")], count = true) =>
  ({ entity, displayName: entity, count, fields }) as StepAnswer;
const steps = {
  follow: true,
  filter: true,
  measures: ["count", "sum"],
  path: true,
  sort: true,
  rows: true,
} as OptionsAnswer["steps"];
const answer = (path: StepAnswer[]): OptionsAnswer => ({
  steps,
  entities: [],
  follow: [],
  path,
});
const acted = {
  relationship: "ACTED_IN",
  direction: "in" as const,
  entity: "Person",
};
const path = { start: "Movie", steps: [acted] };

describe("the Model as a graph", () => {
  const terms: ModelTerm[] = [
    { kind: "entity", key: "Movie" },
    { kind: "entity", key: "Person", displayName: "People" },
    { kind: "entity", key: "Secret", hidden: true },
    {
      kind: "relationship",
      key: "ACTED_IN",
      joins: [{ from: "Person", to: "Movie" }],
    },
    {
      kind: "relationship",
      key: "acted(movie_id)->movie(id)",
      joins: [{ from: "Movie", to: "Person", fromColumns: ["movie_id"] }],
    },
    {
      kind: "relationship",
      key: "TO_SECRET",
      joins: [{ from: "Movie", to: "Secret" }],
    },
  ];

  it("draws entities as nodes and joins as edges, hidden ones left out", () => {
    const g = modelGraph(terms);
    expect(g.nodes.map((n) => n.id)).toEqual(["Movie", "Person"]);
    expect(g.nodes[1].label).toBe("People");
    expect(g.edges.map((e) => e.relationship)).toEqual([
      "ACTED_IN",
      "acted(movie_id)->movie(id)",
    ]);
  });

  it("names a foreign key by its column, from the join, not the connector", () => {
    expect(modelGraph(terms).edges[1].label).toBe("movie_id");
    expect(modelGraph(terms).edges[0].label).toBe("ACTED_IN");
  });
});

describe("the names drawn on the map", () => {
  const ent = (key: string, displayName?: string): ModelTerm => ({
    kind: "entity",
    key,
    displayName,
  });

  it.each([
    ["a prefix every entity shares is dropped", ["s.a", "s.b"], ["a", "b"]],
    ["as far as it is shared", ["db.s.a", "db.t.b"], ["s.a", "t.b"]],
    ["one that not every entity has stays", ["s.a", "b"], ["s.a", "b"]],
    ["nothing is left of no name", ["s.", "s.b"], ["s.", "s.b"]],
  ])("%s", (_, keys, drawn) => {
    const g = modelGraph(keys.map((k) => ent(k)));
    expect(g.nodes.map((n) => n.label)).toEqual(drawn);
    // Ids and the names the lists read do not change.
    expect(g.nodes.map((n) => n.id)).toEqual(keys);
    expect(g.nodes.map((n) => n.labels[0])).toEqual(keys);
  });

  it("keeps the full key when the short name is another entity's name", () => {
    const g = modelGraph([ent("s.films"), ent("s.movies", "films")]);
    expect(g.nodes.map((n) => n.label)).toEqual(["s.films", "films"]);
  });

  it("never draws two keys alike when a full key is another's short name", () => {
    const g = modelGraph([ent("s.a"), ent("s.b", "a"), ent("s.s.a")]);
    expect(g.nodes.map((n) => n.label)).toEqual(["s.a", "a", "s.s.a"]);
  });
});

describe("modelGraph placement", () => {
  const ent = (key: string) => ({ kind: "entity", key }) as ModelTerm;
  const rel = (key: string, from: string, to: string) =>
    ({ kind: "relationship", key, joins: [{ from, to }] }) as ModelTerm;

  it("puts the pair joined most side by side, on one row, the rest off it", () => {
    const g = modelGraph([
      ent("City"),
      ent("Movie"),
      ent("Person"),
      rel("BORN_IN", "Person", "City"),
      rel("ACTED_IN", "Person", "Movie"),
      rel("DIRECTED", "Person", "Movie"),
    ]);
    const at = (id: string) => g.nodes.find((n) => n.id === id)!;
    expect(at("Person").y).toBe(at("Movie").y);
    expect(Math.abs(at("Person").x - at("Movie").x)).toBeGreaterThan(300);
    expect(at("City").y).not.toBe(at("Person").y);
  });

  it("ignores a self-loop's long name when it spaces the entities", () => {
    const g = modelGraph([
      ent("Person"),
      ent("Movie"),
      rel("ACTED_IN", "Person", "Movie"),
      rel("HAS_PARENT_CATEGORY", "Person", "Person"),
    ]);
    const [a, b] = g.nodes;
    expect(Math.abs(a.x - b.x)).toBe(520);
  });

  it("gives every node a position, joined or not", () => {
    const g = modelGraph([ent("A"), ent("B"), ent("C"), ent("D")]);
    const spots = new Set(g.nodes.map((n) => `${n.x},${n.y}`));
    expect(spots.size).toBe(4);
  });

  // The map draws a node bigger than its 80 when it is zoomed out (5 entities
  // 300 apart touched on screen), so "overlap" is closer than 0.7 of the span.
  const tooClose = (g: ReturnType<typeof modelGraph>, span: number) => {
    let n = 0;
    g.nodes.forEach((a, i) =>
      g.nodes.slice(i + 1).forEach((b) => {
        if (Math.hypot(a.x - b.x, a.y - b.y) < 0.7 * span) n++;
      }),
    );
    return n;
  };

  // A short name (span 520) and a foreign key's 11 characters (span 600); a
  // ring above 7 entities is spaced by its gap (400), not by a span.
  it.each(
    [1, 2, 3, 4, 5, 6, 7, 8, 12, 20, 50].flatMap((count) => [
      [count, undefined, count > 7 ? 400 : 520],
      [count, "customer_id", count > 7 ? 400 : 600],
    ]),
  )("never lets %i entities overlap (name column %s)", (count, col, span) => {
    const keys = Array.from({ length: count }, (_, i) => `E${i}`);
    const g = modelGraph([
      ...keys.map(ent),
      ...(keys.slice(1).map((k, i) => ({
        kind: "relationship",
        key: `R${i}`,
        joins: [{ from: k, to: keys[0], fromColumns: col ? [col] : undefined }],
      })) as ModelTerm[]),
    ]);
    expect(g.nodes).toHaveLength(count);
    expect(tooClose(g, span as number)).toBe(0);
  });

  // The hand placement's pair stands 520 apart so a relationship name lies
  // flat between its entities; a ring must give its neighbours that room too.
  // Above 7 entities the wide ring made every name a dot, so the neighbours
  // stand 400 apart: measured as the closest two drawn nodes stay clear of
  // each other at 12 entities in a 780 x 250 pane.
  it.each([
    [5, 520],
    [6, 520],
    [7, 520],
    [8, 400],
    [12, 400],
    [50, 400],
  ])("keeps ring neighbours of %i entities %i apart", (count, gap) => {
    const keys = Array.from({ length: count }, (_, i) => `E${i}`);
    const g = modelGraph(keys.map(ent));
    g.nodes.forEach((a, i) => {
      const b = g.nodes[(i + 1) % count];
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeCloseTo(gap, 1);
    });
  });

  it("stands joined entities next to each other on a big ring", () => {
    // A chain E0 - E5 - E2 - E9 ... whose entities are listed in key order.
    const chain = [0, 5, 2, 9, 4, 11, 1, 8, 3, 10, 6, 7].map((i) => `E${i}`);
    const g = modelGraph([
      ...Array.from({ length: 12 }, (_, i) => ent(`E${i}`)),
      ...chain.slice(1).map((k, i) => rel(`R${i}`, chain[i], k)),
    ]);
    const at = (id: string) => g.nodes.find((n) => n.id === id)!;
    chain.slice(1).forEach((k, i) => {
      const [a, b] = [at(chain[i]), at(k)];
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeCloseTo(400, 1);
    });
  });

  it.each([3, 7])(
    "gives a long relationship name its room between %i entities' neighbours",
    (count) => {
      const keys = Array.from({ length: count }, (_, i) => `E${i}`);
      const g = modelGraph([
        ...keys.map(ent),
        ...(keys.slice(1).map((k, i) => ({
          kind: "relationship",
          key: `R${i}`,
          joins: [{ from: k, to: keys[0], fromColumns: ["customer_id"] }],
        })) as ModelTerm[]),
      ]);
      // 11 characters, 40 units each, between two rims 160 inside the centres.
      g.nodes.forEach((a, i) => {
        const b = g.nodes[(i + 1) % count];
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(599.9);
      });
    },
  );

  it("does not take a self-loop for the pair", () => {
    const g = modelGraph([
      ent("A"),
      ent("B"),
      ent("C"),
      rel("PARENT", "A", "A"),
      rel("LOOP", "A", "A"),
      rel("KNOWS", "B", "C"),
    ]);
    const at = (id: string) => g.nodes.find((n) => n.id === id)!;
    expect(at("B").y).toBe(at("C").y);
  });

  it("counts both directions of a pair whose keys differ only in Unicode form", () => {
    const [composed, decomposed] = ["Caf\u00e9", "Cafe\u0301"];
    const g = modelGraph([
      ent("A"),
      ent(composed),
      ent(decomposed),
      rel("R", "A", composed),
      rel("S", composed, decomposed),
      rel("T", decomposed, composed),
    ]);
    const at = (id: string) => g.nodes.find((n) => n.id === id)!;
    expect(at(composed).y).toBe(at(decomposed).y);
  });

  it("keeps the nodes in the order of the Model", () => {
    const g = modelGraph([ent("A"), ent("B"), ent("C"), rel("R", "B", "C")]);
    expect(g.nodes.map((n) => n.id)).toEqual(["A", "B", "C"]);
  });
});

describe("pathHighlight", () => {
  it("rings every entity and bolds every relationship of a path", () => {
    const longer = {
      start: "Movie",
      steps: [
        acted,
        { relationship: "FOLLOWS", direction: "out" as const, entity: "P2" },
      ],
    };
    expect(pathHighlight(longer)).toEqual({
      nodeIds: ["Movie", "Person", "P2"],
      edgeIds: [
        edgeId("ACTED_IN", "Person", "Movie"),
        edgeId("FOLLOWS", "Person", "P2"),
      ],
    });
  });
  it("highlights nothing without a path", () => {
    expect(pathHighlight(null)).toEqual({ nodeIds: [], edgeIds: [] });
  });
});

describe("stepForEdge", () => {
  const offers: FollowOption[] = [
    { ...acted, displayName: "", entityDisplayName: "" },
  ];
  it.each([
    ["an edge the connector offers", "Person", "Movie", "Movie", true],
    ["an edge that does not touch the end", "Person", "Movie", "Other", false],
    ["an edge in the other direction", "Movie", "Person", "Movie", false],
  ])("%s", (_n, source, target, last, found) => {
    const edge = { relationship: "ACTED_IN", source, target };
    expect(stepForEdge(edge, last, offers) !== undefined).toBe(found);
  });
  it("returns the bare step, without the offer's display names", () => {
    const edge = {
      relationship: "ACTED_IN",
      source: "Person",
      target: "Movie",
    };
    expect(stepForEdge(edge, "Movie", offers)).toEqual(acted);
  });
});

describe("selectors that fit a field", () => {
  const selectors: Selector[] = [
    { name: "year", title: "Year", kind: "text" },
    { name: "win", title: "Release window", kind: "date-range" },
    { name: "day", title: "Day", kind: "date" },
    { name: "many", title: "Genres", kind: "multi-select" },
  ];
  it.each([
    ["number", ["year"]],
    ["date", ["day"]],
    [undefined, []],
  ] as const)("%s offers %j", (type, names) => {
    expect(fittingSelectors(type, selectors).fits.map((s) => s.name)).toEqual(
      names,
    );
  });
  it("says why, naming what is left out", () => {
    expect(selectorReason("Movie · released", "number", selectors)).toBe(
      "Movie · released holds numbers, so only selectors that send one number are offered: Year. “Release window” (a date range) is not; “Genres” (a multi-select) is not.",
    );
  });
});

describe("toPicks", () => {
  const ready = {
    ...emptyState(),
    path,
    measure: { fn: "count" as const, step: 0, field: "" },
    group: { step: 1, field: "name" },
  };
  it("builds a measure by group, sorted, with the rows", () => {
    expect(toPicks(ready)).toEqual({
      shape: "measureByGroup",
      path,
      measure: { fn: "count", step: 0 },
      group: { step: 1, field: "name" },
      sort: { by: "measure", direction: "desc" },
      rows: 10,
    });
  });
  it("waits while the group is not chosen", () => {
    expect(toPicks({ ...ready, group: null })).toBeNull();
    expect(toPicks(emptyState())).toBeNull();
  });
  it("sends a filter only once it names a field and a selector", () => {
    const f = { step: 0, field: "released", op: ">=" as const };
    const year = { field: "released", valueType: "number" as const };
    const picks = toPicks(
      {
        ...ready,
        filters: [
          { ...f, parameter: "year" },
          { ...f, parameter: "" },
        ],
      },
      [
        {
          entity: "Movie",
          displayName: "Movie",
          count: true,
          fields: [
            {
              ...year,
              displayName: "released",
              group: true,
              filter: true,
              measures: [],
            },
          ],
        },
      ],
      [{ name: "year", title: "Year", kind: "text" }],
    );
    expect(picks?.filters).toEqual([{ ...f, parameter: "year" }]);
  });
  it("returns the path itself with 50 rows", () => {
    expect(toPicks({ ...emptyState(), path, shape: "path" })).toEqual({
      shape: "path",
      path,
      rows: 50,
    });
  });
});

describe("reconcile", () => {
  it("fills the defaults for a fresh path: count of the start, by the last name", () => {
    const out = reconcile(
      { ...emptyState(), path },
      answer([step("Movie"), step("Person", [field("age"), field("name")])]),
      "bar",
    );
    expect(out.measure).toEqual({ fn: "count", step: 0, field: "" });
    expect(out.group).toEqual({ step: 1, field: "name" });
  });
  it("drops a pick the shorter path no longer has, never a filter", () => {
    const out = reconcile(
      {
        ...emptyState(),
        path: { start: "Movie", steps: [] },
        measure: { fn: "count", step: 0, field: "" },
        group: { step: 1, field: "name" },
        filters: [
          { step: 1, field: "name", op: "=", parameter: "p" },
          { step: 0, field: "", op: "=", parameter: "" },
        ],
      },
      answer([step("Movie", [field("title")])]),
      "bar",
    );
    expect(out.group).toEqual({ step: 0, field: "title" });
    // A filter on a field that left is kept and unfinished, never silent.
    expect(out.filters).toHaveLength(2);
    expect(isUnfinished(out, [step("Movie", [field("title")])])).toBe(true);
  });
  it("takes the shape the chart needs", () => {
    const out = reconcile(
      { ...emptyState(), path },
      answer([step("Movie"), step("Person")]),
      "graph",
    );
    expect(out.shape).toBe("path");
    expect(shapesFor("single-value", steps)).toEqual(["measure"]);
    expect(shapesFor("graph", { ...steps, path: false })).toEqual([]);
  });
});

describe("holdsTypedQuery", () => {
  it.each([
    ["", null, false],
    ["MATCH (n)", null, true],
    ["MATCH (n)", "MATCH (n)", false],
    ["MATCH (m)", "MATCH (n)", true],
  ])("%j built from %j: %s", (q, built, expected) => {
    expect(holdsTypedQuery(q, built)).toBe(expected);
  });
});

describe("extendsPath (filters survive only an extended path)", () => {
  const a = { relationship: "R", direction: "out", entity: "B" } as const;
  const b = { relationship: "S", direction: "out", entity: "C" } as const;
  it.each([
    ["no path before", null, { start: "A", steps: [] }, true],
    [
      "the same path",
      { start: "A", steps: [a] },
      { start: "A", steps: [a] },
      true,
    ],
    [
      "one more step",
      { start: "A", steps: [a] },
      { start: "A", steps: [a, b] },
      true,
    ],
    [
      "another start",
      { start: "A", steps: [] },
      { start: "B", steps: [] },
      false,
    ],
    [
      "another first step",
      { start: "A", steps: [a] },
      { start: "A", steps: [b] },
      false,
    ],
    [
      "a shorter path",
      { start: "A", steps: [a, b] },
      { start: "A", steps: [a] },
      false,
    ],
    ["cleared", { start: "A", steps: [] }, null, false],
  ])("%s", (_n, prev, next, expected) => {
    expect(extendsPath(prev, next)).toBe(expected);
  });
});

describe("a date field's selectors (#2837)", () => {
  it("leaves out a month and a year selector, and says why", () => {
    const all = [
      { name: "d", title: "Day", kind: "date" },
      { name: "m", title: "By month", kind: "date-month" },
      { name: "y", title: "By year", kind: "date-year" },
    ];
    expect(fittingSelectors("date", all).fits.map((s) => s.name)).toEqual([
      "d",
    ]);
    expect(selectorReason("Born", "date", all)).toContain(
      "“By month” (a month) is not; “By year” (a year) is not.",
    );
  });
});

describe("toPicks and reconcile with typed values (#2837)", () => {
  const path = { start: "Movie", steps: [] };
  const steps = [
    {
      entity: "Movie",
      displayName: "Movie",
      count: true,
      fields: [
        { field: "n", valueType: "number" as const },
        { field: "s", valueType: "text" as const },
      ].map((f) => ({
        ...f,
        displayName: f.field,
        group: true,
        filter: true,
        measures: [],
      })),
    },
  ];
  const draft = { step: 0, op: "=" as const, parameter: "" };
  const selectors = [
    { name: "p", title: "P", kind: "text" },
    { name: "m", title: "M", kind: "date-month" },
  ];
  const state = (over: object) => ({
    ...emptyState(),
    path,
    shape: "path" as const,
    filters: [{ ...draft, field: "n", ...over }],
  });

  it.each([
    ["a number, trimmed", { value: " 7.5 " }, { value: "7.5" }],
    ["text, spaces kept", { field: "s", value: " a " }, { value: " a " }],
    ["a selector, without the value", { parameter: "p" }, { parameter: "p" }],
  ])("sends %s", (_n, over, target) => {
    const filters = toPicks(state(over), steps, selectors)?.filters;
    expect(filters).toEqual([
      {
        step: 0,
        field: (over as { field?: string }).field ?? "n",
        op: "=",
        ...target,
      },
    ]);
  });

  it.each([
    ["no value", {}],
    ["an empty text", { field: "s", value: "" }],
    ["a comma for the point", { value: "7,5" }],
    ["a parameter token", { field: "s", value: "$param_a" }],
    ["no selector chosen", { selector: true }],
    ["a selector the dashboard no longer has", { parameter: "gone" }],
    ["a selector that does not fit its field", { parameter: "m" }],
  ])("leaves out a filter with %s, and calls it unfinished", (_n, over) => {
    expect(toPicks(state(over), steps, selectors)?.filters).toBeUndefined();
    expect(isUnfinished(state(over), steps, selectors)).toBe(true);
  });

  it("keeps a saved selector filter where there is no dashboard to ask", () => {
    const saved = state({ parameter: "gone" });
    expect(toPicks(saved, steps)?.filters).toEqual([
      { step: 0, field: "n", op: "=", parameter: "gone" },
    ]);
    expect(isUnfinished(saved, steps)).toBe(false);
    // A dashboard with no selectors is not that: the selector is gone.
    expect(isUnfinished(saved, steps, [])).toBe(true);
  });

  it("drops typed values for a connector that cannot write them", () => {
    const options = {
      steps: {
        follow: true,
        filter: true,
        measures: [],
        path: true,
        sort: true,
        rows: true,
      },
      entities: [],
      follow: [],
      path: steps,
    };
    const kept = (typedValues?: boolean) =>
      reconcile(
        state({ value: "1" }),
        { ...options, steps: { ...options.steps, typedValues } },
        "graph",
      ).filters[0].value;
    expect(kept(true)).toBe("1");
    expect(kept()).toBeUndefined();
  });
});
