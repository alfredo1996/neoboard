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
        'WHERE ($param_from::text IS NULL OR b."placed_at" >= $param_from::timestamp)) t ' +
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
