import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import {
  AuthType,
  DEFAULT_CONNECTION_CONFIG,
  checkPicks,
  QueryBuilderRefusal,
  toTerms,
  type BuilderPicks,
  type SchemaTerm,
} from "@neoboard/connector-sdk";
import { PostgresConnectionModule } from "../../src/postgresql/PostgresConnectionModule";
import { PostgresSchemaManager } from "../../src/schema/pg-schema";
import { postgresQueryBuilder as builder } from "../../src/postgresql/query-builder";
import { CONTAINER_START_MS } from "../utils/container-start";

/**
 * #1696 — the table connector's query builder against a live PostgreSQL.
 *
 * Same shape of fixture as the graph connector's test: IT has orders of 100,
 * 100 and 30 (two different orders of equal value), FR one of 50; items hang
 * off orders with a COMPOSITE key, so a path through them fans out.
 */
const FIXTURE = `
CREATE TABLE customers (id int PRIMARY KEY, name text, country text, age int, since date);
CREATE TABLE orders (id int PRIMARY KEY, customer_id int REFERENCES customers(id),
                     total numeric(10,2), placed_at timestamp);
CREATE TABLE items (order_id int REFERENCES orders(id), line int, sku text, qty int,
                    PRIMARY KEY (order_id, line));
CREATE TABLE tags (id int PRIMARY KEY, label text);
CREATE TABLE order_tags (order_id int REFERENCES orders(id), tag_id int REFERENCES tags(id),
                         PRIMARY KEY (order_id, tag_id));
CREATE TABLE people (id int PRIMARY KEY, name text, boss_id int REFERENCES people(id));
CREATE TABLE nokey (x text, n int);
CREATE TABLE arr (id int PRIMARY KEY, nums numeric(10,2)[], names text[], vs character varying[], tss timestamp[]);
CREATE TYPE mood AS ENUM ('ok', 'sad');
CREATE TABLE moods (id int PRIMARY KEY, m mood, t time, iv interval, j jsonb, js json);
CREATE EXTENSION IF NOT EXISTS citext;
CREATE TABLE ci (id int PRIMARY KEY, c citext, ch character(3));
INSERT INTO ci VALUES (1,'Larry','A'),(2,'Moe','BC');
CREATE TABLE "we""ird" ("id" int PRIMARY KEY, "a" text, "sum" int, "g" text,
                        "k1" int, "m" int, "select" text, "na me" text);

INSERT INTO customers VALUES (1,'Ann','IT',30,'2020-01-15'), (2,'Bob','IT',41,'2021-06-01'),
                             (3,'Cy','FR',25,'2022-03-10');
INSERT INTO orders VALUES (1,1,100,'2021-02-01 10:00'), (2,2,100,'2021-03-01 10:00'),
                          (3,3,50,'2022-01-01 10:00'), (4,1,30,'2022-06-01 10:00');
INSERT INTO items VALUES (1,1,'i1',5),(1,2,'i2',5),(2,1,'i3',7),
                         (3,1,'i4',2),(3,2,'i5',2),(3,3,'i6',2),(4,1,'i7',1);
INSERT INTO tags VALUES (1,'red'),(2,'blue');
INSERT INTO order_tags VALUES (1,1),(1,2),(2,1);
INSERT INTO people VALUES (1,'Boss',NULL),(2,'Emp',1);
INSERT INTO moods VALUES (1,'ok','10:00','1 day','{"a":1}','{"a":1}'),(2,'ok','11:00','2 days','{"a":2}','{"a":2}'),(3,'sad','12:00','1 day','{"a":1}','{"a":1}');
INSERT INTO nokey VALUES ('p',1),('p',2),('q',3);
INSERT INTO "we""ird" VALUES (1,'p',5,'gg',1,2,'s','n1'),(2,'p',6,'gg',1,2,'s','n2');
`;

let container: StartedPostgreSqlContainer;
let conn: PostgresConnectionModule;
let terms: SchemaTerm[];

const run = (query: string, params: Record<string, unknown> = {}) =>
  new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
    conn
      .runQuery(
        { query, params },
        { onSuccess: (rows) => resolve(rows as never), onFail: reject },
        DEFAULT_CONNECTION_CONFIG,
      )
      .catch(reject);
  });

const rowsOf = (picks: BuilderPicks, params: Record<string, unknown> = {}) =>
  run(builder.build(picks, terms), params);

const fk = (from: string, col: string, to: string, ref = "id") =>
  `${from}(${col})->${to}(${ref})`;
const PLACED = fk("orders", "customer_id", "customers");
const HAS = fk("items", "order_id", "orders");

/** Customers, then their orders (the foreign key is followed backwards). */
const orders = {
  start: "customers",
  steps: [{ relationship: PLACED, direction: "in" as const, entity: "orders" }],
};
const viaItems = {
  start: "customers",
  steps: [
    { relationship: PLACED, direction: "in" as const, entity: "orders" },
    { relationship: HAS, direction: "in" as const, entity: "items" },
  ],
};

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:16-alpine").start();
  const config = {
    username: container.getUsername(),
    password: container.getPassword(),
    authType: AuthType.NATIVE,
    uri: `postgresql://${container.getHost()}:${container.getPort()}/${container.getDatabase()}`,
  };
  conn = new PostgresConnectionModule(config);
  await conn.authModule.verifyAuthentication();
  const client = await conn.getPool()!.connect();
  try {
    await client.query(FIXTURE);
  } finally {
    client.release();
  }
  terms = toTerms(await new PostgresSchemaManager().fetchSchema(config));
}, CONTAINER_START_MS);

afterAll(async () => {
  await conn?.getPool()?.end();
  await container?.stop();
});

const n = (v: unknown) => Number(v);

describe("the SQL query builder", () => {
  it("writes the approved once-per-group form", () => {
    expect(
      builder.build(
        {
          shape: "measureByGroup",
          path: orders,
          group: { step: 0, field: "country" },
          measure: { fn: "sum", step: 1, field: "total" },
          filters: [
            { step: 1, field: "placed_at", op: ">=", parameter: "from" },
          ],
          rows: 10,
        },
        terms,
      ),
    ).toBe(
      'SELECT g AS "country", coalesce(sum(m), 0) AS "total" FROM (' +
        'SELECT DISTINCT a."country" AS g, b."id" AS k1, b."total" AS m ' +
        'FROM "customers" a JOIN "orders" b ON b."customer_id" = a."id" ' +
        'WHERE ($param_from::text IS NULL OR b."placed_at" >= $param_from::date)) t ' +
        'GROUP BY g ORDER BY "total" DESC, "country" LIMIT 10',
    );
  });

  describe("E1: each shape runs and returns the expected rows", () => {
    it("a count by group", async () => {
      const rows = await rowsOf({
        shape: "measureByGroup",
        path: orders,
        group: { step: 0, field: "country" },
        measure: { fn: "count", step: 1 },
      });
      expect(rows.map((r) => [r.country, n(r.count)])).toEqual([
        ["IT", 3],
        ["FR", 1],
      ]);
    });

    it("a measure alone", async () => {
      const rows = await rowsOf({
        shape: "measure",
        path: orders,
        measure: { fn: "sum", step: 1, field: "total" },
      });
      expect(rows.map((r) => n(r.total))).toEqual([280]);
    });

    it("a list of fields as distinct rows, sorted", async () => {
      const rows = await rowsOf({
        shape: "fields",
        path: orders,
        fields: [{ step: 0, field: "country" }],
      });
      expect(rows).toEqual([{ country: "FR" }, { country: "IT" }]);
    });

    it("does not offer the path itself: a table connection has none", () => {
      expect(builder.steps.path).toBe(false);
    });

    it("rows and sort by the group, descending", async () => {
      const rows = await rowsOf({
        shape: "measureByGroup",
        path: orders,
        group: { step: 0, field: "country" },
        measure: { fn: "count", step: 1 },
        sort: { by: "group", direction: "desc" },
        rows: 1,
      });
      expect(rows.map((r) => r.country)).toEqual(["IT"]);
    });
  });

  describe("E2: a join table, a self-reference and the same entity twice", () => {
    it("crosses a join table", async () => {
      const rows = await rowsOf({
        shape: "fields",
        path: {
          start: "orders",
          steps: [
            {
              relationship: fk("order_tags", "order_id", "orders"),
              direction: "in",
              entity: "order_tags",
            },
            {
              relationship: fk("order_tags", "tag_id", "tags"),
              direction: "out",
              entity: "tags",
            },
          ],
        },
        fields: [
          { step: 0, field: "id" },
          { step: 2, field: "label" },
        ],
      });
      expect(rows.map((r) => [n(r.id), r.label])).toEqual([
        [1, "blue"],
        [1, "red"],
        [2, "red"],
      ]);
    });

    it("follows a self-reference, the same table at two steps", async () => {
      const rows = await rowsOf({
        shape: "fields",
        path: {
          start: "people",
          steps: [
            {
              relationship: fk("people", "boss_id", "people"),
              direction: "out",
              entity: "people",
            },
          ],
        },
        fields: [
          { step: 0, field: "name" },
          { step: 1, field: "name" },
        ],
      });
      expect(rows).toEqual([{ name: "Emp", name_2: "Boss" }]);
    });
  });

  describe("E3: measures count each entity once per group", () => {
    const by = (
      fn: "sum" | "avg" | "min" | "max",
      path = viaItems,
      step = 1,
      field = "total",
    ) =>
      rowsOf({
        shape: "measureByGroup",
        path,
        group: { step: 0, field: "country" },
        measure: { fn, step, field },
        sort: { by: "group", direction: "asc" },
      }).then((rows) =>
        Object.fromEntries(rows.map((r) => [r.country, n(r[field])])),
      );

    it("sum: two orders of equal value both count; a fan-out counts none twice", async () => {
      expect(await by("sum")).toEqual({ FR: 50, IT: 230 });
    });
    it("avg, min and max", async () => {
      const avg = await by("avg");
      expect(avg.FR).toBe(50);
      expect(avg.IT).toBeCloseTo(230 / 3, 6);
      expect(await by("min")).toEqual({ FR: 50, IT: 30 });
      expect(await by("max")).toEqual({ FR: 50, IT: 100 });
    });
    it("a composite key: two items of equal quantity in one order both count", async () => {
      // IT: 5 + 5 + 7 + 1; naive DISTINCT on the value would give 13.
      expect(await by("sum", viaItems, 2, "qty")).toEqual({ FR: 6, IT: 18 });
    });
  });

  describe("E4: a date and a text selector filter a date and a number field", () => {
    const count = (field: string, op: string, value: unknown) =>
      rowsOf(
        {
          shape: "measure",
          path: { start: "customers", steps: [] },
          measure: { fn: "count", step: 0 },
          filters: [{ step: 0, field, op: op as never, parameter: "p" }],
        },
        { param_p: value },
      ).then((r) => n(r[0].count));

    it.each([
      ["a date selector (ISO text) on a date field", "since", "2021-01-01", 2],
      [
        "a date selector with a time part",
        "since",
        "2021-01-01T00:00:00.000Z",
        2,
      ],
      ["a text selector on a number field", "age", "30", 2],
      ["a JS number on a number field", "age", 30, 2],
    ])("%s", async (_n, field, value, expected) => {
      expect(await count(field, ">=", value)).toBe(expected);
    });

    it("F1: a fractional selector compares numerically, never truncated", async () => {
      expect(await count("age", ">=", 30.5)).toBe(1);
      expect(await count("age", ">=", "30.5")).toBe(1);
      expect(await count("age", ">=", " 30.5 ")).toBe(1);
    });

    it("F1: text that is no number matches no row instead of failing, as on the graph connector", async () => {
      expect(await count("age", ">=", "2021-01-01")).toBe(0);
      expect(await count("age", ">=", "NaN")).toBe(0);
    });

    it("F2: a filter whose selector is empty (null) keeps every row", async () => {
      expect(await count("age", ">=", null)).toBe(3);
      expect(await count("since", "<", null)).toBe(3);
      expect(await count("country", "=", null)).toBe(3);
    });

    it("= on a citext field ignores case, on a character(n) field ignores trailing blanks", async () => {
      const ci = (field: string, value: string) =>
        rowsOf(
          {
            shape: "measure",
            path: { start: "ci", steps: [] },
            measure: { fn: "count", step: 0 },
            filters: [{ step: 0, field, op: "=" as never, parameter: "p" }],
          },
          { param_p: value },
        ).then((r) => n(r[0].count));
      expect(await ci("c", "larry")).toBe(1);
      expect(await ci("ch", "A  ")).toBe(1);
    });

    it("= and != on a text field", async () => {
      expect(await count("country", "=", "IT")).toBe(2);
      expect(await count("country", "!=", "IT")).toBe(1);
    });
  });

  it("E5: quotes, keywords and shared names build valid text", async () => {
    const path = { start: 'we"ird', steps: [] };
    const sums = await rowsOf({
      shape: "measureByGroup",
      path,
      group: { step: 0, field: "g" },
      measure: { fn: "sum", step: 0, field: "m" },
    });
    expect(sums.map((r) => [r.g, n(r.m)])).toEqual([["gg", 4]]);

    // group `a`, sum of `sum`, a key called `k1`, a column called `select`.
    const shared = await rowsOf({
      shape: "measureByGroup",
      path,
      group: { step: 0, field: "a" },
      measure: { fn: "sum", step: 0, field: "sum" },
    });
    expect(shared.map((r) => [r.a, n(r.sum)])).toEqual([["p", 11]]);

    const fields = await rowsOf({
      shape: "fields",
      path,
      fields: [
        { step: 0, field: "select" },
        { step: 0, field: "na me" },
        { step: 0, field: "k1" },
      ],
    });
    expect(fields).toHaveLength(2);
    expect(Object.keys(fields[0])).toEqual(["select", "na me", "k1"]);
  });

  describe("a table with no primary key", () => {
    const noKey = (all: SchemaTerm[]) =>
      all.filter((t) => !(t.parentKey === "entity:orders" && t.primaryKey));
    it("F3: offers a count of rows and nothing else, alone or in a join", () => {
      const [only] = builder.options({ start: "nokey", steps: [] }, terms);
      expect(only.count).toBe(true);
      expect(only.fields.every((f) => f.measures.length === 0)).toBe(true);
      expect(only.fields.find((f) => f.field === "n")).toMatchObject({
        group: true,
        filter: true,
      });
      const [, joined] = builder.options(
        {
          start: "customers",
          steps: [
            {
              relationship: fk("orders", "customer_id", "customers"),
              direction: "in",
              entity: "orders",
            },
          ],
        },
        noKey(terms),
      );
      expect(joined.count).toBe(false);
      expect(joined.fields.every((f) => f.measures.length === 0)).toBe(true);
      // Grouping, listing and filtering stay.
      expect(joined.fields.some((f) => f.group && f.filter)).toBe(true);
    });

    it("offers no count at any step of a join, first or last, and checkPicks refuses one", () => {
      const keyless = terms.filter(
        (t) => !(t.parentKey === "entity:orders" && t.primaryKey),
      );
      // orders (no key) as the start, then as the last step.
      const first = {
        start: "orders",
        steps: [
          {
            relationship: PLACED,
            direction: "out" as const,
            entity: "customers",
          },
        ],
      };
      const [start] = builder.options(first, keyless);
      expect(start.count).toBe(false);
      const picks = {
        shape: "measure" as const,
        path: orders,
        measure: { fn: "count" as const, step: 1 },
      };
      expect(
        checkPicks(picks, { terms: keyless, visible: keyless, builder }),
      ).toMatch(/cannot count/);
    });

    it("counts its rows, duplicates and all", async () => {
      const rows = await rowsOf({
        shape: "measureByGroup",
        path: { start: "nokey", steps: [] },
        group: { step: 0, field: "x" },
        measure: { fn: "count", step: 0 },
      });
      expect(rows.map((r) => [r.x, n(r.count)])).toEqual([
        ["p", 2],
        ["q", 1],
      ]);
    });
  });

  it("names the fields that can be measured by their type, and no others", () => {
    const [, orderStep] = builder.options(orders, terms);
    const by = (f: string) => orderStep.fields.find((x) => x.field === f);
    expect(by("total")?.measures).toEqual(["sum", "avg", "min", "max"]);
    expect(by("placed_at")).toMatchObject({
      group: true,
      filter: true,
      measures: [],
    });
  });
});

describe("the SQL query builder: findings of the review", () => {
  it("F4: a count counts each entity once even over a fan-out", async () => {
    // Orders by country over customers -> orders -> items: IT 3, FR 1.
    // Without DISTINCT the items repeat each order: IT 4, FR 3.
    const rows = await rowsOf({
      shape: "measureByGroup",
      path: viaItems,
      group: { step: 0, field: "country" },
      measure: { fn: "count", step: 1 },
    });
    expect(
      Object.fromEntries(rows.map((r) => [r.country, n(r.count)])),
    ).toEqual({ IT: 3, FR: 1 });
  });

  it("F9: a sum over no rows is 0, as on the graph connector", async () => {
    const rows = await rowsOf(
      {
        shape: "measure",
        path: { start: "customers", steps: [] },
        measure: { fn: "sum", step: 0, field: "age" },
        filters: [{ step: 0, field: "age", op: ">", parameter: "p" }],
      },
      { param_p: 1000 },
    );
    // Number(null) is 0, so say it is not null first.
    expect(rows[0].age).not.toBeNull();
    expect(n(rows[0].age)).toBe(0);
  });

  it("F6: no name the builder writes can hold $param_, even one it joins up itself", () => {
    expect(() =>
      builder.build(
        {
          shape: "fields",
          path: orders,
          fields: [
            { step: 0, field: "x$param" },
            { step: 1, field: "x$param" },
          ],
        },
        terms,
      ),
    ).toThrow(QueryBuilderRefusal);
    // A key column the connector itself reads is checked too.
    const keyed = terms.map((t) =>
      t.parentKey === "entity:orders" && t.key === "id"
        ? { ...t, key: "id$param_" }
        : t,
    );
    expect(() =>
      builder.build(
        {
          shape: "measure",
          path: orders,
          measure: { fn: "sum", step: 1, field: "total" },
        },
        keyed,
      ),
    ).toThrow(QueryBuilderRefusal);
  });

  it("F7: an array column is offered no filter and no measure", () => {
    const [start] = builder.options({ start: "arr", steps: [] }, terms);
    for (const f of ["nums", "names", "vs", "tss"]) {
      expect(start.fields.find((x) => x.field === f)).toMatchObject({
        filter: false,
        measures: [],
      });
    }
  });

  it("F8: an enum, a time, an interval and jsonb can be grouped and listed, not filtered; json cannot be grouped", async () => {
    const [start] = builder.options({ start: "moods", steps: [] }, terms);
    const by = (f: string) => start.fields.find((x) => x.field === f);
    for (const f of ["m", "t", "iv", "j"]) {
      expect(by(f)).toMatchObject({ group: true, filter: false, measures: [] });
    }
    expect(by("js")).toBeUndefined();
    const rows = await rowsOf({
      shape: "measureByGroup",
      path: { start: "moods", steps: [] },
      group: { step: 0, field: "m" },
      measure: { fn: "count", step: 0 },
    });
    expect(rows.map((r) => [r.m, n(r.count)])).toEqual([
      ["ok", 2],
      ["sad", 1],
    ]);
  });

  it("F12: three relationships through a join table", async () => {
    // customers <- orders <- order_tags -> tags: the alias d and the third join.
    const rows = await rowsOf({
      shape: "fields",
      path: {
        start: "customers",
        steps: [
          { relationship: PLACED, direction: "in", entity: "orders" },
          {
            relationship: fk("order_tags", "order_id", "orders"),
            direction: "in",
            entity: "order_tags",
          },
          {
            relationship: fk("order_tags", "tag_id", "tags"),
            direction: "out",
            entity: "tags",
          },
        ],
      },
      fields: [
        { step: 0, field: "name" },
        { step: 3, field: "label" },
      ],
    });
    expect(rows.map((r) => [r.name, r.label])).toEqual([
      ["Ann", "blue"],
      ["Ann", "red"],
      ["Bob", "red"],
    ]);
  });

  // #2718: a table outside public is "schema.table" in the Model, and a name
  // with a dot of its own is quoted; Build quotes each part apart, in FROM and JOIN.
  it("runs over a schema-qualified entity and a dotted table name, quoting each part apart", async () => {
    const pool = conn.getPool()!;
    await pool.query(`
      CREATE SCHEMA sx;
      CREATE TABLE sx.items (id int PRIMARY KEY, customer_id int REFERENCES public.customers(id));
      INSERT INTO sx.items VALUES (1, 1), (2, 1), (3, 3);
      CREATE TABLE "d.t" (id int PRIMARY KEY);
      INSERT INTO "d.t" VALUES (1), (2), (3);`);
    try {
      const fresh = toTerms(
        await new PostgresSchemaManager().fetchSchema({
          username: container.getUsername(),
          password: container.getPassword(),
          authType: AuthType.NATIVE,
          uri: `postgresql://${container.getHost()}:${container.getPort()}/${container.getDatabase()}`,
        }),
      );
      const rows = await run(
        builder.build(
          {
            shape: "fields",
            path: {
              start: "customers",
              steps: [
                {
                  relationship: fk("sx.items", "customer_id", "customers"),
                  direction: "in",
                  entity: "sx.items",
                },
              ],
            },
            fields: [
              { step: 0, field: "name" },
              { step: 1, field: "id" },
            ],
          },
          fresh,
        ),
      );
      expect(rows.map((r) => [r.name, n(r.id)])).toEqual([
        ["Ann", 1],
        ["Ann", 2],
        ["Cy", 3],
      ]);
      const dotted = await run(
        builder.build(
          {
            shape: "measure",
            path: { start: '"d.t"', steps: [] },
            measure: { fn: "count", step: 0 },
          },
          fresh,
        ),
      );
      expect(n(dotted[0].count)).toBe(3);
    } finally {
      await pool.query('DROP SCHEMA sx CASCADE; DROP TABLE "d.t"');
    }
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

  const HOSTILE = [
    "O'Brien",
    "two '' quotes",
    `both " and '`,
    "a \\ backslash",
    "trailing \\",
    "trailing \\\\",
    "\\u0027",
    "\\\\u0027",
    "\\' OR true --",
    "' OR 1=1 --",
    "-- comment",
    "/* comment",
    "$1 and $x",
    "; SELECT 1",
    "line\nbreak\ttab",
    "caffè \u{1F600}",
  ];

  let own: SchemaTerm[];

  beforeAll(async () => {
    const row = (i: number, v: string, b: boolean, d: string, t: string) =>
      `(${i}, ${i}, ${i}, ${i}, ${i}, '${v}', '${v}', '${v}', ${b}, '${d}', '${d} ${t}', '${d} ${t}+00')`;
    const client = await conn.getPool()!.connect();
    try {
      await client.query(
        "CREATE TABLE vals (id int PRIMARY KEY, n int, big bigint, x numeric, r real, " +
          "s text, c citext, ch character(3), b boolean, d date, ts timestamp, tz timestamptz);" +
          "INSERT INTO vals VALUES " +
          [
            row(1, "a", false, "2021-02-28", "23:59:59"),
            row(2, "b", true, "2021-03-01", "00:00:00"),
            row(3, "c", true, "2021-03-01", "15:30:00"),
            row(4, "d", false, "2021-03-02", "00:00:00"),
          ].join(", ") +
          ";INSERT INTO vals (id) VALUES (5);" +
          "CREATE TABLE big (id int PRIMARY KEY, n bigint, u uuid);" +
          "INSERT INTO big (id, n) VALUES (1, 9007199254740992), (2, 9007199254740993), " +
          "(3, 9223372036854775807), (4, -9223372036854775808);" +
          "UPDATE big SET u = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' WHERE id = 1;" +
          "CREATE TABLE hostile (id int PRIMARY KEY, s text);" +
          "CREATE TABLE reals (id int PRIMARY KEY, r real, f double precision);" +
          "INSERT INTO reals VALUES (1, 0.1, 0.1), (2, 7.7, 7.7), (3, NULL, NULL);" +
          // The largest number each floating type holds.
          "CREATE TABLE edges (id int PRIMARY KEY, r real, f double precision);" +
          "INSERT INTO edges VALUES (1, '3.4028235e38', '1.7976931348623157e308'), (2, 0, 0);" +
          "CREATE TABLE zoned (id int PRIMARY KEY, tz timestamptz, ts timestamp, d date);",
      );
      for (const [i, s] of HOSTILE.entries()) {
        await client.query("INSERT INTO hostile VALUES ($1, $2)", [i, s]);
      }
    } finally {
      client.release();
    }
    const config = {
      username: container.getUsername(),
      password: container.getPassword(),
      authType: AuthType.NATIVE,
      uri: `postgresql://${container.getHost()}:${container.getPort()}/${container.getDatabase()}`,
    };
    own = toTerms(await new PostgresSchemaManager().fetchSchema(config));
  });

  const textOf = (
    table: string,
    field: string,
    op: (typeof OPS)[number],
    target: { value: string } | { parameter: string },
  ) =>
    builder.build(
      {
        shape: "fields",
        path: { start: table, steps: [] },
        fields: [{ step: 0, field: "id" }],
        filters: [{ step: 0, field, op, ...target }],
      },
      own,
    );

  const ids = async (
    table: string,
    field: string,
    op: (typeof OPS)[number],
    target: { value: string } | { parameter: string },
    params: Record<string, unknown> = {},
  ) =>
    (await run(textOf(table, field, op, target), params)).map((r) => n(r.id));

  it("declares that it writes typed values", () => {
    expect(builder.steps.typedValues).toBe(true);
  });

  it("writes a whole day on the bare field, so an index still works", () => {
    expect(textOf("vals", "ts", "=", { value: "2021-03-01" })).toContain(
      `WHERE (a."ts" >= '2021-03-01'::date AND a."ts" < ('2021-03-01'::date + 1)) `,
    );
  });

  // Each value type with each comparison; a row with no value never matches.
  it.each([
    ["n", "2", RISING],
    ["big", "2", RISING],
    ["x", "2.0", RISING],
    ["r", "2", RISING],
    ["s", "b", RISING],
    ["c", "B", RISING],
    ["ch", "b", RISING],
    ["b", "true", BOOL],
    ["d", "2021-03-01", DAY],
    ["ts", "2021-03-01", DAY],
    ["tz", "2021-03-01", DAY],
  ])("a typed value on %s", async (field, value, expected) => {
    for (const [op, rows] of table(expected)) {
      const got = await ids("vals", field, op, { value });
      expect([op, got]).toEqual([op, rows]);
    }
  });

  it.each([
    ["d", "2021-03-01"],
    ["d", "2021-03-01T00:00:00.000Z"],
    ["ts", "2021-03-01"],
    ["ts", "2021-03-01T18:00:00.000Z"],
    ["tz", "2021-03-01"],
    ["tz", "2021-03-01T18:00:00.000Z"],
  ])("a date selector on %s sending %s means that day", async (field, sent) => {
    for (const [op, rows] of table(DAY)) {
      const got = await ids(
        "vals",
        field,
        op,
        { parameter: "p" },
        { param_p: sent },
      );
      expect([op, got]).toEqual([op, rows]);
    }
  });

  it.each(["d", "ts", "tz"])(
    "an empty date selector keeps every row of %s",
    async (field) => {
      for (const op of OPS) {
        const got = await ids(
          "vals",
          field,
          op,
          { parameter: "p" },
          { param_p: null },
        );
        expect(got).toEqual([1, 2, 3, 4, 5]);
      }
    },
  );

  describe.each(["on", "off"])(
    "with standard_conforming_strings %s",
    (setting) => {
      it.each(HOSTILE.map((s, i) => [s, i] as const))(
        "text %j matches as plain text and nothing else",
        async (value, i) => {
          const client = await conn.getPool()!.connect();
          try {
            await client.query(`SET standard_conforming_strings = ${setting}`);
            const equal = await client.query(
              textOf("hostile", "s", "=", { value }),
            );
            expect(equal.rows).toEqual([{ id: i }]);
            const other = await client.query(
              textOf("hostile", "s", "!=", { value }),
            );
            expect(other.rows).toHaveLength(HOSTILE.length - 1);
          } finally {
            await client.query("RESET standard_conforming_strings");
            client.release();
          }
        },
      );
    },
  );

  it.each([
    ["=", "9007199254740993", [2]],
    ["=", "9007199254740992", [1]],
    ["=", "+009007199254740993.000", [2]],
    ["=", "9223372036854775807", [3]],
    ["=", "9223372036854775808", []],
    ["<", "99999999999999999999", [1, 2, 3, 4]],
    [">", "-99999999999999999999.5", [1, 2, 3, 4]],
    [">", "9".repeat(400), []],
    ["<", "9".repeat(400), [1, 2, 3, 4]],
    [">", "." + "0".repeat(400) + "1", [1, 2, 3]],
  ] as const)("a long number: %s %s", async (op, value, expected) => {
    expect(await ids("big", "n", op, { value })).toEqual(expected);
  });

  it.each([
    "9".repeat(400),
    "-" + "9".repeat(400),
    "." + "0".repeat(400) + "1",
  ])("refuses a number outside a floating field's range (%s)", (value) => {
    expect(() => textOf("vals", "r", "<", { value })).toThrow(
      QueryBuilderRefusal,
    );
  });

  // F1: as numeric a real column is compared in double precision, and 0.1 is
  // then not 0.1.
  it.each([
    ["0.1", [[1], [2], [], [1], [2], [1, 2]]],
    ["7.7", [[2], [1], [1], [1, 2], [], [2]]],
  ])("compares a real column as real: %s", async (value, expected) => {
    for (const [op, rows] of table(expected as number[][])) {
      expect([op, await ids("reals", "r", op, { value })]).toEqual([op, rows]);
      const picked = await ids(
        "reals",
        "r",
        op,
        { parameter: "p" },
        { param_p: value },
      );
      expect([op, picked]).toEqual([op, rows]);
    }
  });

  it.each([
    ["3.5e38", "<", [1, 2]],
    ["-3.5e38", ">", [1, 2]],
    ["1e400", "<", [1, 2]],
    ["3.5e38", "=", []],
    ["1e-50", ">", [1, 2]],
    ["1e-50", "<", []],
    ["-1e-50", "<", []],
    ["nothing", "!=", []],
    // Past what PostgreSQL reads as a number at all.
    ["1e131072", "!=", []],
    ["1e-16384", "!=", []],
  ] as const)(
    "a selector's %s against a real column matches like a number (%s)",
    async (sent, op, expected) => {
      const got = await ids(
        "reals",
        "r",
        op,
        { parameter: "p" },
        { param_p: sent },
      );
      expect(got).toEqual(expected);
    },
  );

  it.each([
    ["1e400", "<", [1, 2]],
    ["-1e400", ">", [1, 2]],
    ["1e400", "=", []],
    ["1e-400", ">", [1, 2]],
    ["1e-400", "<", []],
    ["-1e-400", "<", []],
  ] as const)(
    "a selector's %s against a double column matches like a number (%s)",
    async (sent, op, expected) => {
      const got = await ids(
        "reals",
        "f",
        op,
        { parameter: "p" },
        { param_p: sent },
      );
      expect(got).toEqual(expected);
    },
  );

  // PostgreSQL rounds up to the halfway point past the largest number to that
  // number, and raises from there on.
  it.each([
    ["r", "3.40282351e38", "=", [1]],
    ["r", "3.40282357e38", "<", [1, 2]],
    ["r", "-3.40282357e38", ">", [1, 2]],
    ["r", "340282356779733661637539395458142568448", "<", [1, 2]],
    ["f", "1.7976931348623158e308", "=", [1]],
    ["f", "1.7976931348623159e308", "<", [1, 2]],
    ["f", "-1.7976931348623159e308", ">", [1, 2]],
  ] as const)(
    "a selector at the top of column %s: %s %s",
    async (field, sent, op, expected) => {
      const got = await ids(
        "edges",
        field,
        op,
        { parameter: "p" },
        { param_p: sent },
      );
      expect(got).toEqual(expected);
    },
  );

  // C2: only what PostgreSQL itself raises on is refused.
  it.each([
    ["f", "0." + "0".repeat(307) + "229"],
    ["r", "0." + "0".repeat(44) + "1"],
    ["r", "340282346000000000000000000000000000000"],
  ])("writes a number %s can hold: %s", async (field, value) => {
    const got = await ids("reals", field, "!=", { value });
    expect(got).toEqual([1, 2]);
  });

  it.each([
    ["f", "0." + "0".repeat(400) + "1"],
    ["f", "9".repeat(400)],
    ["r", "0." + "0".repeat(50) + "1"],
    ["r", "35" + "0".repeat(37)],
  ])("refuses a number %s cannot hold: %s", (field, value) => {
    expect(() => textOf("reals", field, "<", { value })).toThrow(
      QueryBuilderRefusal,
    );
  });

  // F6: `'5'::numeric` against an integer column is a sequential scan.
  it("a whole number on an integer column uses its index", async () => {
    expect(textOf("vals", "id", "=", { value: "+005.0" })).toContain(
      `a."id" = '5'::bigint`,
    );
    const client = await conn.getPool()!.connect();
    try {
      await client.query("BEGIN; SET LOCAL enable_seqscan = off");
      const plan = await client.query(
        "EXPLAIN " + textOf("vals", "id", "=", { value: "5" }),
      );
      expect(JSON.stringify(plan.rows)).toContain("Index Cond");
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  // F2: the day of an instant is the session zone's, on a field with a zone.
  it.each([
    ["tz", "2021-03-01T23:30:00.000Z", [2]],
    ["tz", "2021-03-02", [2]],
    ["tz", "2021-03-01", [1]],
    ["ts", "2021-03-01T23:30:00.000Z", [1]],
    ["ts", "2021-03-02", [2]],
    ["d", "2021-03-01T23:30:00.000Z", [1]],
    ["d", "2021-03-02", [2]],
  ] as const)(
    "in Europe/Rome %s = %s finds its day",
    async (field, sent, expected) => {
      const client = await conn.getPool()!.connect();
      try {
        await client.query("BEGIN; SET LOCAL TIME ZONE 'Europe/Rome'");
        await client.query(
          "INSERT INTO zoned VALUES " +
            "(1, '2021-03-01T12:00:00Z', '2021-03-01 12:00', '2021-03-01'), " +
            "(2, '2021-03-01T23:30:00Z', '2021-03-02 00:30', '2021-03-02')",
        );
        const selected = await client.query(
          textOf("zoned", field, "=", { parameter: "p" }).replaceAll(
            "$param_p",
            "$1",
          ),
          [sent],
        );
        expect(selected.rows.map((r) => r.id)).toEqual(expected);
        // A plain day, typed, finds the same rows; an instant is not typed.
        const day = sent.includes("T") ? undefined : sent;
        const typed = day
          ? await client.query(textOf("zoned", field, "=", { value: day }))
          : selected;
        expect(typed.rows.map((r) => r.id)).toEqual(expected);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    },
  );

  it("compares a uuid, and refuses text that is none", async () => {
    const u = "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11";
    expect(await ids("big", "u", "=", { value: u })).toEqual([1]);
    expect(() => textOf("big", "u", "=", { value: "abc" })).toThrow(
      QueryBuilderRefusal,
    );
  });

  it.each([
    ["n", "1 OR true"],
    ["n", "1e3"],
    ["d", "2021-02-30"],
    ["b", "yes"],
    ["s", "$param_x"],
    ["s", "a\0"],
  ])("checks %s again before writing %j", (field, value) => {
    expect(() => textOf("vals", field, "=", { value })).toThrow(
      QueryBuilderRefusal,
    );
  });
});
