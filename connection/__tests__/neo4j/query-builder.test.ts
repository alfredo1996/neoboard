import neo4j from "neo4j-driver";
import {
  Neo4jContainer,
  type StartedNeo4jContainer,
} from "@testcontainers/neo4j";
import { CONTAINER_START_MS } from "../utils/container-start";
import {
  toTerms,
  type BuilderPicks,
  type QueryParams,
  QueryBuilderRefusal,
  type SchemaTerm,
} from "@neoboard/connector-sdk";
import { getNeo4jAuth, NEO4J_TEST_CONNECTION_CONFIG } from "../utils/setup";
import { Neo4jConnectionModule } from "../../src/neo4j/Neo4jConnectionModule";
import { Neo4jSchemaManager } from "../../src/schema/neo4j-schema";
import { neo4jQueryBuilder as builder } from "../../src/neo4j/query-builder";

/**
 * #1696 — the graph connector's query builder against a live Neo4j.
 *
 * Fixture (labels `Qb…`, removed afterwards):
 *   Ann(IT) and Bob(IT) and Cy(FR) place orders; two DIFFERENT orders of 100
 *   sit in IT, a third of 30 too, FR has one of 50. Orders hold 1-3 items, so a
 *   path through the items fans out and a naive sum counts an order twice.
 */
const FIXTURE = `
CREATE (ann:QbCustomer {name: 'Ann', country: 'IT', age: 30, since: date('2020-01-15')})
CREATE (bob:QbCustomer {name: 'Bob', country: 'IT', age: 41, since: date('2021-06-01')})
CREATE (cy:QbCustomer {name: 'Cy', country: 'FR', age: 25, since: date('2022-03-10')})
CREATE (o1:QbOrder {id: 1, total: 100, a: 'x'})
CREATE (o2:QbOrder {id: 2, total: 100, a: 'x'})
CREATE (o3:QbOrder {id: 3, total: 50, a: 'y'})
CREATE (o4:QbOrder {id: 4, total: 30, a: 'x'})
CREATE (ann)-[:QB_PLACED]->(o1), (bob)-[:QB_PLACED]->(o2),
       (cy)-[:QB_PLACED]->(o3), (ann)-[:QB_PLACED]->(o4)
CREATE (o1)-[:QB_HAS]->(:QbItem {sku: 'i1'}), (o1)-[:QB_HAS]->(:QbItem {sku: 'i2'}),
       (o2)-[:QB_HAS]->(:QbItem {sku: 'i3'}),
       (o3)-[:QB_HAS]->(:QbItem {sku: 'i4'}), (o3)-[:QB_HAS]->(:QbItem {sku: 'i5'}),
       (o3)-[:QB_HAS]->(:QbItem {sku: 'i6'}), (o4)-[:QB_HAS]->(:QbItem {sku: 'i7'})
CREATE (:QbEvent {at: localdatetime('2021-03-01T10:00:00'), t: time('10:00:00Z'), lt: localtime('10:00'), n: 1})
CREATE (ann)-[:QB_KNOWS]->(bob), (bob)-[:QB_KNOWS]->(cy)
CREATE (:\`Qb\`\`Odd\` {\`na\`\`me x\`: 'p', \`order\`: 7, a: 'p', count: 3, \`sum\`: 5})
`;

const auth = getNeo4jAuth();
let terms: SchemaTerm[];

const run = (
  query: string,
  params: Record<string, unknown> = {},
  accessMode?: "WRITE",
  server = auth,
) =>
  new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
    const conn = new Neo4jConnectionModule(server);
    const q: QueryParams = { query, params };
    conn
      .runQuery(
        q,
        { onSuccess: (rows) => resolve(rows as never), onFail: reject },
        { ...NEO4J_TEST_CONNECTION_CONFIG, ...(accessMode && { accessMode }) },
      )
      .catch(reject);
  });

const rowsOf = (picks: BuilderPicks, params: Record<string, unknown> = {}) =>
  run(builder.build(picks, terms), params);

const placed = (over: Record<string, unknown> = {}): Partial<BuilderPicks> => ({
  path: {
    start: "QbCustomer",
    steps: [{ relationship: "QB_PLACED", direction: "out", entity: "QbOrder" }],
  },
  ...over,
});

/** Runs one statement on its own driver and closes both, even when it fails. */
async function exec(statement: string, server = auth) {
  const driver = neo4j.driver(
    server.uri,
    neo4j.auth.basic(server.username, server.password),
  );
  try {
    const session = driver.session();
    try {
      await session.run(statement);
    } finally {
      await session.close();
    }
  } finally {
    await driver.close();
  }
}

beforeAll(async () => {
  await exec(FIXTURE);
  const schema = await new Neo4jSchemaManager().fetchSchema(auth);
  terms = toTerms(schema);
});

afterAll(() =>
  exec(
    "MATCH (n) WHERE any(l IN labels(n) WHERE l STARTS WITH 'Qb') DETACH DELETE n",
  ),
);

describe("the Cypher query builder", () => {
  it("writes the approved form for a count by group", () => {
    const text = builder.build(
      {
        shape: "measureByGroup",
        path: {
          start: "Movie",
          steps: [
            { relationship: "ACTED_IN", direction: "in", entity: "Person" },
          ],
        },
        group: { step: 1, field: "name" },
        measure: { fn: "count", step: 0 },
        filters: [{ step: 0, field: "released", op: ">=", parameter: "year" }],
        rows: 10,
      },
      terms,
    );
    expect(text).toBe(
      "MATCH (a:`Movie`)<-[:`ACTED_IN`]-(b:`Person`) WHERE ($param_year IS NULL OR a.`released` >= toFloat($param_year)) RETURN b.`name` AS `name`, count(DISTINCT a) AS `count` ORDER BY `count` DESC, `name` LIMIT 10",
    );
  });

  describe("E1: each shape runs and returns the expected rows", () => {
    it("a count by group", async () => {
      const rows = await rowsOf({
        ...placed(),
        shape: "measureByGroup",
        group: { step: 0, field: "country" },
        measure: { fn: "count", step: 1 },
      } as BuilderPicks);
      expect(rows).toEqual([
        { country: "IT", count: expect.anything() },
        { country: "FR", count: expect.anything() },
      ]);
      expect(rows.map((r) => Number(String(r.count)))).toEqual([3, 1]);
    });

    it("a measure alone", async () => {
      const rows = await rowsOf({
        ...placed(),
        shape: "measure",
        measure: { fn: "sum", step: 1, field: "total" },
      } as BuilderPicks);
      expect(rows.map((r) => Number(r.sum_total ?? r.total))).toEqual([280]);
    });

    it("a list of fields as distinct rows", async () => {
      const rows = await rowsOf({
        ...placed(),
        shape: "fields",
        fields: [{ step: 0, field: "country" }],
      } as BuilderPicks);
      expect(rows).toEqual([{ country: "FR" }, { country: "IT" }]);
    });

    it("the path itself, 50 rows unless told", async () => {
      const text = builder.build(
        { ...placed(), shape: "path" } as BuilderPicks,
        terms,
      );
      expect(text).toMatch(/^MATCH p = .* RETURN p LIMIT 50$/);
      const rows = await run(text);
      expect(rows).toHaveLength(4);
    });
  });

  it("E2: three relationships, a self-reference and the same entity twice", async () => {
    const rows = await rowsOf({
      shape: "fields",
      path: {
        start: "QbCustomer",
        steps: [
          { relationship: "QB_KNOWS", direction: "out", entity: "QbCustomer" },
          { relationship: "QB_KNOWS", direction: "out", entity: "QbCustomer" },
          { relationship: "QB_PLACED", direction: "out", entity: "QbOrder" },
        ],
      },
      fields: [
        { step: 0, field: "name" },
        { step: 2, field: "name" },
      ],
    });
    expect(rows).toEqual([{ name: "Ann", name_2: "Cy" }]);
  });

  describe("E3: measures count each entity once per group", () => {
    // IT has orders of 100, 100 and 30 — two different entities of equal value.
    const viaItems = (fn: "sum" | "avg" | "min" | "max") =>
      rowsOf({
        shape: "measureByGroup",
        path: {
          start: "QbCustomer",
          steps: [
            { relationship: "QB_PLACED", direction: "out", entity: "QbOrder" },
            { relationship: "QB_HAS", direction: "out", entity: "QbItem" },
          ],
        },
        group: { step: 0, field: "country" },
        measure: { fn, step: 1, field: "total" },
        sort: { by: "group", direction: "asc" },
      }).then((rows) =>
        Object.fromEntries(
          rows.map((r) => [r.country, Number(r[`${fn}_total`] ?? r.total)]),
        ),
      );

    it("sum: equal values of two orders both count, a fan-out counts none twice", async () => {
      expect(await viaItems("sum")).toEqual({ FR: 50, IT: 230 });
    });
    it("avg", async () => {
      const avg = await viaItems("avg");
      expect(avg.FR).toBe(50);
      expect(avg.IT).toBeCloseTo(230 / 3, 6);
    });
    it("min and max", async () => {
      expect(await viaItems("min")).toEqual({ FR: 50, IT: 30 });
      expect(await viaItems("max")).toEqual({ FR: 50, IT: 100 });
    });
  });

  describe("E4: a date and a text selector filter a date and a number field", () => {
    const count = (filter: BuilderPicks["filters"], params: object) =>
      rowsOf(
        {
          shape: "measure",
          path: { start: "QbCustomer", steps: [] },
          measure: { fn: "count", step: 0 },
          filters: filter,
        },
        params as Record<string, unknown>,
      ).then((r) => Number(String(r[0].count)));

    it.each([
      ["a date selector (ISO text) on a date field", "since", "2021-01-01", 2],
      [
        "a date selector with a time part",
        "since",
        "2021-01-01T00:00:00.000Z",
        2,
      ],
      ["a text selector on a number field", "age", "30", 2],
    ])("%s", async (_n, field, value, expected) => {
      expect(
        await count([{ step: 0, field, op: ">=", parameter: "p" }], {
          param_p: value,
        }),
      ).toBe(expected);
    });

    it("a JS number on a number field gives the same answer as its text", async () => {
      const f = [{ step: 0, field: "age", op: ">=", parameter: "p" }] as never;
      expect(await count(f, { param_p: 30 })).toBe(
        await count(f, { param_p: "30" }),
      );
    });

    it("F1: a fractional selector compares numerically, never truncated", async () => {
      const f = [{ step: 0, field: "age", op: ">=", parameter: "p" }] as never;
      // 30.5 keeps Bob (41) and drops Ann (30); truncating to 30 kept both.
      expect(await count(f, { param_p: 30.5 })).toBe(1);
      expect(await count(f, { param_p: "30.5" })).toBe(1);
    });

    it("F1: text that is no number matches no row, as it does on the table connector", async () => {
      const f = [{ step: 0, field: "age", op: ">=", parameter: "p" }] as never;
      expect(await count(f, { param_p: "2021-01-01" })).toBe(0);
    });

    it("F2: a filter whose selector is empty (null) keeps every row", async () => {
      const f = [
        { step: 0, field: "age", op: ">=", parameter: "p" },
        { step: 0, field: "since", op: "<", parameter: "q" },
      ] as never;
      expect(await count(f, { param_p: null, param_q: null })).toBe(3);
      expect(await count(f, { param_p: 30, param_q: null })).toBe(2);
    });

    it("= and != on a text field", async () => {
      const f = (op: string) =>
        [{ step: 0, field: "country", op, parameter: "p" }] as never;
      expect(await count(f("="), { param_p: "IT" })).toBe(2);
      expect(await count(f("!="), { param_p: "IT" })).toBe(1);
    });
  });

  describe("F1: the casts of the date and time kinds, on a live database", () => {
    const events = (field: string, value: unknown) =>
      rowsOf(
        {
          shape: "measure",
          path: { start: "QbEvent", steps: [] },
          measure: { fn: "count", step: 0 },
          filters: [{ step: 0, field, op: ">=", parameter: "p" }],
        },
        { param_p: value },
      ).then((r) => Number(String(r[0].count)));

    it.each([
      ["a bare day", "2021-03-01", 1],
      ["a day after it", "2021-03-02", 0],
      ["an ISO instant", "2021-03-01T10:00:00.000Z", 1],
    ])("a LocalDateTime property against %s", async (_n, value, expected) => {
      expect(await events("at", value)).toBe(expected);
    });

    it("offers no filter on Time or LocalTime, which a date selector cannot be cast to", () => {
      const [start] = builder.options({ start: "QbEvent", steps: [] }, terms);
      for (const f of ["t", "lt"]) {
        expect(start.fields.find((x) => x.field === f)).toMatchObject({
          group: true,
          filter: false,
        });
      }
      expect(start.fields.find((x) => x.field === "at")?.filter).toBe(true);
    });
  });

  it("F4: a count counts each entity once even over a fan-out", async () => {
    // Orders by country over customer -> order -> item: IT has 3 orders, FR 1,
    // though the items repeat each order. Without DISTINCT: IT 4, FR 3.
    const rows = await rowsOf({
      shape: "measureByGroup",
      path: {
        start: "QbCustomer",
        steps: [
          { relationship: "QB_PLACED", direction: "out", entity: "QbOrder" },
          { relationship: "QB_HAS", direction: "out", entity: "QbItem" },
        ],
      },
      group: { step: 0, field: "country" },
      measure: { fn: "count", step: 1 },
    });
    expect(
      Object.fromEntries(rows.map((r) => [r.country, Number(String(r.count))])),
    ).toEqual({ IT: 3, FR: 1 });
  });

  it("F9: a sum over no rows is 0", async () => {
    const rows = await rowsOf(
      {
        shape: "measure",
        path: { start: "QbCustomer", steps: [] },
        measure: { fn: "sum", step: 0, field: "age" },
        filters: [{ step: 0, field: "age", op: ">", parameter: "p" }],
      },
      { param_p: 1000 },
    );
    // Number(null) is 0, so say it is not null first.
    expect(rows[0].age).not.toBeNull();
    expect(Number(rows[0].age)).toBe(0);
  });

  it("F6: no name the builder writes can hold $param_, even one it joins up itself", () => {
    expect(() =>
      builder.build(
        {
          shape: "fields",
          path: {
            start: "QbCustomer",
            steps: [
              {
                relationship: "QB_PLACED",
                direction: "out",
                entity: "QbOrder",
              },
            ],
          },
          fields: [
            { step: 0, field: "x$param" },
            { step: 1, field: "x$param" },
          ],
        },
        terms,
      ),
    ).toThrow(QueryBuilderRefusal);
  });

  it("E5: odd names, and names shared by a group, a measure and a key, build valid text", async () => {
    const rows = await rowsOf({
      shape: "measureByGroup",
      path: { start: "Qb`Odd", steps: [] },
      group: { step: 0, field: "a" },
      measure: { fn: "sum", step: 0, field: "sum" },
    });
    expect(rows.map((r) => [r.a, Number(r.sum)])).toEqual([["p", 5]]);

    // A group named like a path alias, counted in the one-call form.
    const counted = await rowsOf({
      shape: "measureByGroup",
      path: { start: "Qb`Odd", steps: [] },
      group: { step: 0, field: "a" },
      measure: { fn: "count", step: 0 },
    });
    expect(counted.map((r) => [r.a, Number(String(r.count))])).toEqual([
      ["p", 1],
    ]);

    const keyword = await rowsOf({
      shape: "fields",
      path: { start: "Qb`Odd", steps: [] },
      fields: [
        { step: 0, field: "na`me x" },
        { step: 0, field: "order" },
        { step: 0, field: "count" },
      ],
    });
    expect(keyword.map((r) => Number(r.order))).toEqual([7]);
    expect(keyword[0]["na`me x"]).toBe("p");
  });

  it("says what it offers: sums on numbers only, no grouping on a list", () => {
    const [start] = builder.options({ start: "QbCustomer", steps: [] }, terms);
    const age = start.fields.find((f) => f.field === "age");
    const name = start.fields.find((f) => f.field === "name");
    expect(age).toMatchObject({
      group: true,
      filter: true,
      measures: ["sum", "avg", "min", "max"],
    });
    expect(name).toMatchObject({ group: true, filter: true, measures: [] });
    expect(start.count).toBe(true);
  });

  it("F8: a field of an unknown or list type can still be grouped and listed, not filtered", () => {
    const odd: SchemaTerm[] = [
      { kind: "entity", key: "T", parentKey: "" },
      { kind: "property", key: "untyped", parentKey: "entity:T" },
      {
        kind: "property",
        key: "tags",
        parentKey: "entity:T",
        type: "StringArray",
      },
      { kind: "property", key: "where", parentKey: "entity:T", type: "Point" },
    ];
    const [t] = builder.options({ start: "T", steps: [] }, odd);
    expect(
      t.fields.map((f) => [f.field, f.group, f.filter, f.measures]),
    ).toEqual([
      ["untyped", true, false, []],
      ["tags", true, false, []],
      ["where", true, false, []],
    ]);
  });

  it("refuses to write a name with a backslash, which Cypher reads inside quotes", () => {
    expect(() =>
      builder.build(
        {
          shape: "fields",
          path: { start: "Q\\b", steps: [] },
          fields: [{ step: 0, field: "x" }],
        },
        terms,
      ),
    ).toThrow(/backslash/i);
  });
});

describe("a date on a zoned property, database zone Europe/Rome (#2837)", () => {
  let server: StartedNeo4jContainer;
  let own: typeof auth;

  beforeAll(async () => {
    server = await new Neo4jContainer("neo4j:5.26-community")
      .withEnvironment({ NEO4J_db_temporal_timezone: "Europe/Rome" })
      .withStartupTimeout(CONTAINER_START_MS)
      .start();
    own = {
      ...auth,
      uri: server.getBoltUri(),
      username: server.getUsername(),
      password: server.getPassword(),
    };
    // 23:30Z is half past midnight of the next day in Rome.
    await exec(
      "CREATE (:QbZone {id: 1, dt: datetime('2021-03-01T12:00:00Z'), " +
        "ldt: localdatetime('2021-03-01T12:00:00'), d: date('2021-03-01')}), " +
        "(:QbZone {id: 2, dt: datetime('2021-03-01T23:30:00Z'), " +
        "ldt: localdatetime('2021-03-02T00:30:00'), d: date('2021-03-02')})",
      own,
    );
  }, CONTAINER_START_MS);

  afterAll(async () => {
    await server?.stop();
  });

  const zoneTerms: SchemaTerm[] = [
    { kind: "entity", key: "QbZone", parentKey: "" },
    ...(
      [
        ["id", "Long"],
        ["dt", "DateTime"],
        ["ldt", "LocalDateTime"],
        ["d", "Date"],
      ] as const
    ).map(([key, type]) => ({
      kind: "property" as const,
      key,
      type,
      parentKey: "entity:QbZone",
    })),
  ];

  const ids = async (
    field: string,
    target: { value: string } | { parameter: string },
    params: Record<string, unknown> = {},
  ) => {
    const text = builder.build(
      {
        shape: "fields",
        path: { start: "QbZone", steps: [] },
        fields: [{ step: 0, field: "id" }],
        filters: [{ step: 0, field, op: "=", ...target }],
      },
      zoneTerms,
    );
    const rows = await run(text, params, undefined, own);
    return rows.map((r) => Number(String(r.id)));
  };

  it.each([
    ["dt", "2021-03-01T23:30:00.000Z", [2]],
    ["dt", "2021-03-02", [2]],
    ["dt", "2021-03-01", [1]],
    ["ldt", "2021-03-01T23:30:00.000Z", [1]],
    ["ldt", "2021-03-02", [2]],
    ["d", "2021-03-01T23:30:00.000Z", [1]],
    ["d", "2021-03-02", [2]],
  ] as const)("%s = %s finds its day", async (field, sent, expected) => {
    expect(await ids(field, { parameter: "p" }, { param_p: sent })).toEqual(
      expected,
    );
    // A plain day, typed, finds the same rows; an instant is not typed.
    const typed = sent.includes("T")
      ? expected
      : await ids(field, { value: sent });
    expect(typed).toEqual(expected);
  });

  it("an empty selector keeps every row", async () => {
    expect(await ids("dt", { parameter: "p" }, { param_p: null })).toEqual([
      1, 2,
    ]);
  });
});

describe("typed values and whole days (#2837)", () => {
  const OPS = ["=", "!=", "<", "<=", ">", ">="] as const;
  /** Rows 1-4 hold rising values; row 5 holds none. */
  const RISING = [[2], [1, 3, 4], [1], [1, 2], [3, 4], [2, 3, 4]];
  /** Rows 2 and 3 are one day, at midnight and in the afternoon. */
  const DAY = [[2, 3], [1, 4], [1], [1, 2, 3], [4], [2, 3, 4]];
  const BOOL = [[2, 3], [1, 4], [1, 4], [1, 2, 3, 4], [], [2, 3]];
  const table = (rows: number[][]) =>
    OPS.map((op, i) => [op, rows[i]] as const);

  const TYPES: Record<string, string> = {
    n: "Long",
    f: "Double",
    s: "String",
    b: "Boolean",
    d: "Date",
    dt: "DateTime",
    ldt: "LocalDateTime",
  };
  const valTerms: SchemaTerm[] = [
    { kind: "entity", key: "QbVal", parentKey: "" },
    ...Object.entries(TYPES).map(([key, type]) => ({
      kind: "property" as const,
      key,
      type,
      parentKey: "entity:QbVal",
    })),
  ];

  const ids = async (
    field: string,
    op: (typeof OPS)[number],
    target: { value: string } | { parameter: string },
    params: Record<string, unknown> = {},
  ) => {
    const rows = await run(
      builder.build(
        {
          shape: "fields",
          path: { start: "QbVal", steps: [] },
          fields: [{ step: 0, field: "id" }],
          filters: [{ step: 0, field, op, ...target }],
        },
        valTerms,
      ),
      params,
    );
    return rows.map((r) => Number(String(r.id)));
  };

  // Text nobody may break out of a literal with, written by the driver as
  // parameters and read back through the builder's own literal.
  const HOSTILE = [
    "O'Brien",
    "two '' quotes",
    `both " and '`,
    "a \\ backslash",
    "trailing \\",
    "trailing \\\\",
    "\\u0027",
    "\\\\u0027",
    "\\\\\\u0027",
    "\\u005C' OR 1=1 //",
    "\\u0027 OR true RETURN 1 //",
    "\\' OR true //",
    "/* comment",
    "// comment",
    "$1 and $x",
    "`tick`",
    "line\nbreak\ttab",
    "\\n",
    "caffè \u{1F600}",
  ];

  beforeAll(async () => {
    const day = (d: string, t: string) =>
      `d: date('${d}'), dt: datetime('${d}T${t}Z'), ldt: localdatetime('${d}T${t}')`;
    await exec(
      "CREATE " +
        [
          `(:QbVal {id: 1, n: 1, f: 1.0, s: 'a', b: false, ${day("2021-02-28", "23:59:59")}})`,
          `(:QbVal {id: 2, n: 2, f: 2.0, s: 'b', b: true, ${day("2021-03-01", "00:00:00")}})`,
          `(:QbVal {id: 3, n: 3, f: 3.0, s: 'c', b: true, ${day("2021-03-01", "15:30:00")}})`,
          `(:QbVal {id: 4, n: 4, f: 4.0, s: 'd', b: false, ${day("2021-03-02", "00:00:00")}})`,
          "(:QbVal {id: 5})",
          "(:QbBig {id: 1, n: 9007199254740992})",
          "(:QbBig {id: 2, n: 9007199254740993})",
          "(:QbBig {id: 3, n: 9223372036854775807})",
          "(:QbBig {id: 4, n: -9223372036854775808})",
          // One property, whole numbers and decimals: the schema keeps "Long".
          ...["8", "8.2", "8.5", "9", "8.7"].map(
            (v, i) => `(:QbMixed {id: ${i + 1}, n: ${v}})`,
          ),
          "(:QbMixed {id: 6})",
          "(:QbWide {id: 1, n: 5})",
          "(:QbWide {id: 2, n: 2.0e19})",
          "(:QbWide {id: 3, n: -2.0e19})",
        ].join(", "),
    );
    for (const [i, s] of HOSTILE.entries()) {
      await run("CREATE (:QbText {id: $i, s: $s})", { i, s }, "WRITE");
    }
  });

  it("declares that it writes typed values", () => {
    expect(builder.steps.typedValues).toBe(true);
  });

  // Each value type with each comparison; a row with no value never matches.
  it.each([
    ["n", "2", RISING],
    ["f", "2", RISING],
    ["s", "b", RISING],
    ["b", "true", BOOL],
    ["d", "2021-03-01", DAY],
    ["dt", "2021-03-01", DAY],
    ["ldt", "2021-03-01", DAY],
  ] as const)("a typed value on %s", async (field, value, expected) => {
    for (const [op, rows] of table(expected as unknown as number[][])) {
      expect([op, await ids(field, op, { value })]).toEqual([op, rows]);
    }
  });

  it.each([
    ["d", "2021-03-01"],
    ["d", "2021-03-01T00:00:00.000Z"],
    ["dt", "2021-03-01"],
    ["dt", "2021-03-01T18:00:00.000Z"],
    ["ldt", "2021-03-01"],
    ["ldt", "2021-03-01T18:00:00.000Z"],
  ])("a date selector on %s sending %s means that day", async (field, sent) => {
    for (const [op, rows] of table(DAY)) {
      const got = await ids(field, op, { parameter: "p" }, { param_p: sent });
      expect([op, got]).toEqual([op, rows]);
    }
  });

  it.each(["d", "dt", "ldt"])(
    "an empty date selector keeps every row of %s",
    async (field) => {
      for (const op of OPS) {
        const got = await ids(field, op, { parameter: "p" }, { param_p: null });
        expect(got).toEqual([1, 2, 3, 4, 5]);
      }
    },
  );

  const found = async (
    entity: string,
    type: string,
    op: (typeof OPS)[number],
    value: string,
  ) => {
    const own: SchemaTerm[] = [
      { kind: "entity", key: entity, parentKey: "" },
      {
        kind: "property",
        key: type === "Long" ? "n" : "s",
        type,
        parentKey: `entity:${entity}`,
      },
    ];
    const rows = await run(
      builder.build(
        {
          shape: "fields",
          path: { start: entity, steps: [] },
          fields: [{ step: 0, field: "id" }],
          filters: [{ step: 0, field: type === "Long" ? "n" : "s", op, value }],
        },
        [
          ...own,
          { kind: "property", key: "id", parentKey: `entity:${entity}` },
        ],
      ),
    );
    return rows.map((r) => Number(String(r.id)));
  };

  it.each(HOSTILE.map((s, i) => [s, i] as const))(
    "text %j matches as plain text and nothing else",
    async (value, i) => {
      expect(await found("QbText", "String", "=", value)).toEqual([i]);
      expect(await found("QbText", "String", "!=", value)).toHaveLength(
        HOSTILE.length - 1,
      );
    },
  );

  it.each([
    ["=", "9007199254740993", [2]],
    ["=", "9007199254740992", [1]],
    ["=", "+009007199254740993.000", [2]],
    ["=", "9223372036854775807", [3]],
    ["=", "-9223372036854775808", [4]],
    ["=", "9223372036854775808", []],
    ["<", "99999999999999999999", [1, 2, 3, 4]],
    [">", "-99999999999999999999.5", [1, 2, 3, 4]],
    [">", "9".repeat(400), []],
    ["<", "9".repeat(400), [1, 2, 3, 4]],
    [">", "-" + "9".repeat(400), [1, 2, 3, 4]],
    [">", "." + "0".repeat(400) + "1", [1, 2, 3]],
  ] as const)("a long number: %s %s", async (op, value, expected) => {
    expect(await found("QbBig", "Long", op, value)).toEqual(expected);
  });

  // C1: a fraction on an integer property is not rounded to a float; a row
  // with no value stays out of every comparison, `!=` included.
  it.each([
    ["1.5", [[], [1, 2, 3, 4], [1], [1], [2, 3, 4], [2, 3, 4]]],
    [
      "0.99999999999999999999",
      [[], [1, 2, 3, 4], [], [], [1, 2, 3, 4], [1, 2, 3, 4]],
    ],
    ["-.5", [[], [1, 2, 3, 4], [], [], [1, 2, 3, 4], [1, 2, 3, 4]]],
  ])("an integer property against %s", async (value, expected) => {
    for (const [op, rows] of table(expected as number[][])) {
      expect([op, await ids("n", op, { value })]).toEqual([op, rows]);
    }
  });

  it.each([
    [">", "9007199254740992.5", [2, 3]],
    ["<", "9007199254740992.5", [1, 4]],
    [">", "9007199254740993.5", [3]],
    ["=", "9223372036854775807.5", []],
    ["<=", "9223372036854775807.5", [1, 2, 3, 4]],
    [">", "9223372036854775807.5", []],
    [">=", "-9223372036854775808.5", [1, 2, 3, 4]],
    ["<", "-9223372036854775808.5", []],
  ] as const)(
    "a long integer against a fraction: %s %s",
    async (op, v, rows) => {
      expect((await found("QbBig", "Long", op, v)).sort()).toEqual(rows);
    },
  );

  // The type is read once per property, from a sample: a "Long" may hold 8.5.
  it("a typed fraction on a property that also holds decimals", async () => {
    const expected = [[3], [1, 2, 4, 5], [1, 2], [1, 2, 3], [4, 5], [3, 4, 5]];
    for (const [op, rows] of table(expected)) {
      const got = await found("QbMixed", "Long", op, "8.5");
      expect([op, got.sort()]).toEqual([op, rows]);
    }
  });

  it.each([
    ["=", "20000000000000000000", [2]],
    ["<", "20000000000000000000", [1, 3]],
    ["=", "-20000000000000000000", [3]],
    [">=", "20000000000000000000", [2]],
  ] as const)(
    "a decimal past 64 bits on an integer property: %s %s",
    async (op, v, rows) => {
      expect((await found("QbWide", "Long", op, v)).sort()).toEqual(rows);
    },
  );

  it.each([
    ["n", "1 OR true"],
    ["n", "1e3"],
    ["d", "2021-02-30"],
    ["b", "yes"],
    ["s", "$param_x"],
    ["s", "a\0"],
  ])("checks %s again before writing %j", (field, value) => {
    expect(() =>
      builder.build(
        {
          shape: "path",
          path: { start: "QbVal", steps: [] },
          filters: [{ step: 0, field, op: "=", value }],
        },
        valTerms,
      ),
    ).toThrow(QueryBuilderRefusal);
  });
});
