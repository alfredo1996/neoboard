import {
  checkPicks,
  followOptions,
  freshName,
  outputNames,
  parameterToken,
  parsePicks,
  QueryBuilderRefusal,
  stepAlias,
} from "../src/query-builder";
import type {
  BuilderPicks,
  QueryBuilder,
  StepOptions,
} from "../src/query-builder";
import type { SchemaTerm } from "../src/schema/terms";
import { toDescriptor } from "../src/generalized/descriptor";
import { createConnectorRegistry } from "../src/generalized/connector-plugin";

const entity = (key: string): SchemaTerm => ({
  kind: "entity",
  key,
  parentKey: "",
});
const prop = (e: string, key: string): SchemaTerm => ({
  kind: "property",
  key,
  parentKey: `entity:${e}`,
});
const terms: SchemaTerm[] = [
  entity("Person"),
  entity("Movie"),
  prop("Person", "name"),
  prop("Movie", "released"),
  prop("Movie", "id"),
  {
    kind: "relationship",
    key: "ACTED_IN",
    parentKey: "",
    joins: [{ from: "Person", to: "Movie" }],
  },
  {
    kind: "relationship",
    key: "KNOWS",
    parentKey: "",
    joins: [{ from: "Person", to: "Person" }],
  },
];

const stepsOf = (path: { start: string; steps: { entity: string }[] }) =>
  [path.start, ...path.steps.map((s) => s.entity)].map(
    (entity): StepOptions => ({
      entity,
      count: true,
      fields: terms
        .filter(
          (t) => t.kind === "property" && t.parentKey === `entity:${entity}`,
        )
        .map((t) => ({
          field: t.key,
          group: true,
          filter: true,
          measures: t.key === "released" ? ["sum", "avg", "min", "max"] : [],
        })),
    }),
  );

const builder: QueryBuilder = {
  steps: {
    follow: true,
    filter: true,
    measures: ["count", "sum", "avg", "min", "max"],
    path: true,
    sort: true,
    rows: true,
  },
  options: (path) => stepsOf(path),
  build: () => "",
};

const ctx = (over: Partial<Parameters<typeof checkPicks>[1]> = {}) => ({
  terms,
  visible: terms,
  builder,
  ...over,
});

const byActor: BuilderPicks = {
  shape: "measureByGroup",
  path: {
    start: "Movie",
    steps: [{ relationship: "ACTED_IN", direction: "in", entity: "Person" }],
  },
  group: { step: 1, field: "name" },
  measure: { fn: "sum", step: 0, field: "released" },
  filters: [{ step: 0, field: "released", op: ">=", parameter: "year" }],
};

describe("parsePicks", () => {
  it("accepts well-formed picks and hands them back", () => {
    expect(parsePicks(byActor)).toEqual({ ok: true, picks: byActor });
  });

  it.each([
    [
      "a fourth relationship",
      {
        ...byActor,
        path: {
          start: "Person",
          steps: Array.from({ length: 4 }, () => ({
            relationship: "KNOWS",
            direction: "out",
            entity: "Person",
          })),
        },
      },
    ],
    [
      "a fourth filter",
      {
        ...byActor,
        filters: Array.from({ length: 4 }, () => byActor.filters![0]),
      },
    ],
    ["an unknown shape", { ...byActor, shape: "pie" }],
    [
      "an unknown operator",
      {
        ...byActor,
        filters: [{ ...byActor.filters![0], op: "LIKE" }],
      },
    ],
    [
      "a parameter holding a space",
      {
        ...byActor,
        filters: [{ ...byActor.filters![0], parameter: "a b" }],
      },
    ],
    [
      "a parameter holding a $",
      {
        ...byActor,
        filters: [{ ...byActor.filters![0], parameter: "x$param_y" }],
      },
    ],
    [
      "a step outside the path",
      {
        ...byActor,
        group: { step: 2, field: "name" },
      },
    ],
    ["a fractional row count", { ...byActor, rows: 1.5 }],
    ["a sum with no field", { ...byActor, measure: { fn: "sum", step: 0 } }],
    [
      "a value in place of a parameter",
      {
        ...byActor,
        filters: [{ ...byActor.filters![0], parameter: 1999 }],
      },
    ],
  ])("refuses %s", (_name, input) => {
    expect(parsePicks(input).ok).toBe(false);
  });
});

describe("checkPicks", () => {
  it("passes picks the Model and the connector allow", () => {
    expect(checkPicks(byActor, ctx())).toBeUndefined();
  });

  it("refuses an entity the caller cannot see, even when the connector has it", () => {
    const visible = terms.filter((t) => t.key !== "Person");
    expect(checkPicks(byActor, ctx({ visible }))).toMatch(/Person/);
  });

  it("refuses a hidden field, but a hidden key still lets a sum through", () => {
    const hidden = terms.filter((t) => !(t.key === "name"));
    expect(checkPicks(byActor, ctx({ visible: hidden }))).toMatch(/name/);
    // `id` is hidden, nobody picked it: the sum is not blocked.
    const noKey = terms.filter((t) => t.key !== "id");
    expect(checkPicks(byActor, ctx({ visible: noKey }))).toBeUndefined();
  });

  it("refuses a relationship that does not join where the path says", () => {
    const wrong: BuilderPicks = {
      ...byActor,
      path: {
        start: "Movie",
        steps: [
          { relationship: "ACTED_IN", direction: "out", entity: "Person" },
        ],
      },
    };
    expect(checkPicks(wrong, ctx())).toMatch(/ACTED_IN/);
  });

  it("follows a self-reference in either direction and the same entity twice", () => {
    const twice: BuilderPicks = {
      shape: "fields",
      path: {
        start: "Person",
        steps: [
          { relationship: "KNOWS", direction: "out", entity: "Person" },
          { relationship: "KNOWS", direction: "in", entity: "Person" },
        ],
      },
      fields: [
        { step: 0, field: "name" },
        { step: 2, field: "name" },
      ],
    };
    expect(checkPicks(twice, ctx())).toBeUndefined();
  });

  it("refuses a step the connector does not declare", () => {
    const noFollow = { ...builder, steps: { ...builder.steps, follow: false } };
    expect(checkPicks(byActor, ctx({ builder: noFollow }))).toMatch(/follow/);
    const noSum = {
      ...builder,
      steps: { ...builder.steps, measures: ["count"] as never },
    };
    expect(checkPicks(byActor, ctx({ builder: noSum }))).toMatch(/sum/);
    const noPath = { ...builder, steps: { ...builder.steps, path: false } };
    expect(
      checkPicks(
        { shape: "path", path: { start: "Movie", steps: [] } },
        ctx({ builder: noPath }),
      ),
    ).toMatch(/path/);
  });

  it("refuses a field the connector does not offer for that role", () => {
    const sumOnName: BuilderPicks = {
      ...byActor,
      measure: { fn: "sum", step: 1, field: "name" },
    };
    expect(checkPicks(sumOnName, ctx())).toMatch(/sum/);
  });

  it("offers a sum the connector declares though it has no key concept", () => {
    // `options` says sum is on; nothing in the check looks for a key.
    const noKey = terms.filter((t) => t.key !== "id");
    expect(
      checkPicks(byActor, ctx({ terms: noKey, visible: noKey })),
    ).toBeUndefined();
  });

  it("refuses a name that holds $param_, which the text rewrite would catch", () => {
    const evil = [...terms, prop("Movie", "x$param_y")];
    const picks: BuilderPicks = {
      shape: "fields",
      path: { start: "Movie", steps: [] },
      fields: [{ step: 0, field: "x$param_y" }],
    };
    expect(checkPicks(picks, ctx({ terms: evil, visible: evil }))).toMatch(
      /\$param_/,
    );
  });
});

describe("followOptions", () => {
  it("lists what leaves an entity, in both directions for a self-reference", () => {
    expect(followOptions("Person", terms, terms)).toEqual([
      { relationship: "ACTED_IN", direction: "out", entity: "Movie" },
      { relationship: "KNOWS", direction: "out", entity: "Person" },
      { relationship: "KNOWS", direction: "in", entity: "Person" },
    ]);
    expect(followOptions("Movie", terms, terms)).toEqual([
      { relationship: "ACTED_IN", direction: "in", entity: "Person" },
    ]);
  });

  it("leaves out a relationship or a landing entity the caller cannot see", () => {
    const noMovie = terms.filter((t) => t.key !== "Movie");
    expect(
      followOptions("Person", terms, noMovie).map((o) => o.entity),
    ).toEqual(["Person", "Person"]);
  });
});

describe("naming", () => {
  it("gives one alias per step", () => {
    expect([0, 1, 2, 3].map(stepAlias)).toEqual(["a", "b", "c", "d"]);
  });

  it("writes a parameter as its token, never a value", () => {
    expect(parameterToken("year")).toBe("$param_year");
  });

  it("keeps output names apart when a group, a measure and a field share one", () => {
    const names = outputNames({
      ...byActor,
      group: { step: 0, field: "released" },
    });
    expect(names.group).toBe("released");
    expect(names.measure).not.toBe(names.group);
  });

  it("keeps the names of a field list apart", () => {
    const names = outputNames({
      shape: "fields",
      path: { start: "Person", steps: [] },
      fields: [
        { step: 0, field: "name" },
        { step: 1, field: "name" },
      ],
    });
    expect(new Set(names.fields).size).toBe(2);
  });

  it("generates an inner name no output name uses", () => {
    expect(freshName("g", new Set(["g", "g_"]))).toBe("g__");
    expect(freshName("g", new Set())).toBe("g");
  });
});

describe("the builder on a plugin", () => {
  const plugin = {
    type: "t",
    label: "T",
    category: "database" as const,
    fields: [],
    createModule: () => ({}) as never,
  };

  it("reaches the browser as a flag, never as code", () => {
    expect(
      toDescriptor({ ...plugin, queryBuilder: builder }).supportsQueryBuilder,
    ).toBe(true);
    expect(toDescriptor(plugin).supportsQueryBuilder).toBeUndefined();
    // JSON.stringify drops functions, so look at the keys of the object itself.
    const descriptor = toDescriptor({ ...plugin, queryBuilder: builder });
    expect(Object.keys(descriptor)).not.toEqual(
      expect.arrayContaining(["queryBuilder"]),
    );
    for (const leaked of ["steps", "options", "build", "queryBuilder"]) {
      expect(descriptor).not.toHaveProperty(leaked);
    }
  });

  it("a null builder is a descriptor error, not a TypeError", () => {
    expect(() =>
      createConnectorRegistry().register({
        ...plugin,
        queryBuilder: null as never,
      }),
    ).toThrow(/Connector "t": queryBuilder needs steps/);
  });

  it("a refusal is its own type, so a route can tell it from a bug", () => {
    expect(new QueryBuilderRefusal("no")).toBeInstanceOf(Error);
    expect(new QueryBuilderRefusal("no")).toBeInstanceOf(QueryBuilderRefusal);
    expect(new Error("no")).not.toBeInstanceOf(QueryBuilderRefusal);
  });

  it("is refused at registration when it is not a builder", () => {
    const registry = createConnectorRegistry();
    expect(() =>
      registry.register({ ...plugin, queryBuilder: { steps: {} } as never }),
    ).toThrow(/queryBuilder/);
    expect(() =>
      registry.register({ ...plugin, queryBuilder: builder }),
    ).not.toThrow();
  });
});
