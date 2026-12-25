import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { QueryBuilderRefusal, registerConnector } from "@neoboard/connection";
import { GroundingStructureUnavailableError } from "@/lib/ontology/grounding";
import type {
  ConnectorPlugin,
  QueryBuilder,
  SchemaTerm,
} from "@neoboard/connection";

const m = vi.hoisted(() => ({ session: vi.fn(), model: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({ requireSession: m.session }));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/ontology/visible-model", () => ({
  getVisibleModel: m.model,
}));

const { POST } = await import("../route");

// Three connectors nothing in app/ has heard of (E8).
const base = (type: string): ConnectorPlugin => ({
  type,
  label: type,
  category: "database",
  fields: [],
  createModule: () => ({}) as never,
});
const fieldsOf = (
  entity: string,
  terms: SchemaTerm[],
  measures: Array<"sum"> = ["sum"],
) =>
  terms
    .filter((t) => t.kind === "property" && t.parentKey === `entity:${entity}`)
    .map((t) => ({
      field: t.key,
      group: true,
      filter: true,
      measures: t.key === "qty" ? measures : [],
    }));
const make = (steps: QueryBuilder["steps"], tag: string): QueryBuilder => ({
  steps,
  options: (path, terms) =>
    [path.start, ...path.steps.map((s) => s.entity)].map((entity) => ({
      entity,
      count: steps.measures.includes("count"),
      fields: fieldsOf(entity, terms),
    })),
  build: () => `BUILT-${tag}`,
});
// A connector that needs the primary key to offer a sum, as a table one does:
// it reads the key from the terms it is handed.
const keyed: QueryBuilder = {
  ...make(
    {
      ...{
        follow: true,
        filter: true,
        measures: ["count", "sum"],
        path: false,
        sort: true,
        rows: true,
      },
    } as QueryBuilder["steps"],
    "keyed",
  ),
  options: (path, terms) =>
    [path.start, ...path.steps.map((s) => s.entity)].map((entity) => {
      const hasKey = terms.some(
        (t) => t.primaryKey && t.parentKey === `entity:${entity}`,
      );
      return {
        entity,
        count: true,
        fields: fieldsOf(entity, terms, hasKey ? ["sum"] : []),
      };
    }),
};
const FULL = {
  follow: true,
  filter: true,
  measures: ["count", "sum"],
  path: false,
  sort: true,
  rows: true,
} as QueryBuilder["steps"];

beforeAll(() => {
  registerConnector({ ...base("stub-none") });
  registerConnector({
    ...base("stub-full"),
    queryBuilder: make(FULL, "full"),
  });
  registerConnector({ ...base("stub-keyed"), queryBuilder: keyed });
  registerConnector({
    ...base("stub-partial"),
    // Nothing but a count by group: no follow, no filter, no sort.
    queryBuilder: make(
      {
        follow: false,
        filter: false,
        measures: ["count"],
        path: false,
        sort: false,
        rows: false,
      },
      "partial",
    ),
  });
});

const e = (key: string, extra = {}): SchemaTerm => ({
  kind: "entity",
  key,
  parentKey: "",
  ...extra,
});
const p = (entity: string, key: string): SchemaTerm => ({
  kind: "property",
  key,
  parentKey: `entity:${entity}`,
});
const TERMS: SchemaTerm[] = [
  e("Shop"),
  e("Sale"),
  e("Secret"),
  p("Shop", "city"),
  p("Sale", "qty"),
  { ...p("Sale", "id"), primaryKey: true }, // the key: hidden below
  p("Sale", "x$param_y"),
  {
    kind: "relationship",
    key: "SOLD_AT",
    parentKey: "",
    joins: [{ from: "Sale", to: "Shop" }],
  },
];
const named = (t: SchemaTerm) => ({
  ...t,
  displayName: t.key === "qty" ? "Quantity" : "",
  description: "",
  hidden: false,
  orphaned: false,
});
const HIDDEN = new Set(["Secret", "id"]);
const model = (type = "stub-full") => ({
  type,
  terms: TERMS,
  visible: TERMS.filter((t) => !HIDDEN.has(t.key)).map(named),
});

const ask = (b: Record<string, unknown>) =>
  POST(makeRequest({ connectionId: "c1", ...b }, "http://localhost/q"));
const path = {
  start: "Sale",
  steps: [{ relationship: "SOLD_AT", direction: "out", entity: "Shop" }],
};
const picks = (over: Record<string, unknown> = {}) => ({
  shape: "measureByGroup",
  path,
  group: { step: 1, field: "city" },
  measure: { fn: "sum", step: 0, field: "qty" },
  ...over,
});
const data = async (res: Response) => (await res.json()).data;

beforeEach(() => {
  vi.clearAllMocks();
  m.session.mockResolvedValue({
    userId: "u-1",
    tenantId: "t-1",
    role: "creator",
  });
  m.model.mockResolvedValue(model());
});

describe("POST /api/query-builder: who may ask", () => {
  it("E7: a reader gets 403 and nothing is read", async () => {
    m.session.mockResolvedValue({ userId: "u", tenantId: "t", role: "reader" });
    expect((await ask({ action: "options" })).status).toBe(403);
    expect(m.model).not.toHaveBeenCalled();
  });

  it("E7: a connection the caller cannot use is 404, asked for with the session's tenant and user", async () => {
    m.model.mockResolvedValue(null);
    expect((await ask({ action: "options" })).status).toBe(404);
    expect(m.model).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t-1", userId: "u-1" }),
      "c1",
    );
  });

  it("E7: a tenant or user in the body is not read", async () => {
    await ask({ action: "options", tenantId: "t-evil", userId: "u-evil" });
    expect(m.model.mock.calls[0][0]).toMatchObject({
      tenantId: "t-1",
      userId: "u-1",
    });
  });

  it("E8: a connector with no builder is refused", async () => {
    m.model.mockResolvedValue(model("stub-none"));
    const res = await ask({ action: "options" });
    expect(res.status).toBe(400);
  });

  it("refuses a body that is not one of the two actions", async () => {
    expect((await ask({ action: "drop" })).status).toBe(400);
  });
});

describe("action: options", () => {
  it("lists the visible entities to start from, never a hidden one", async () => {
    const out = await data(await ask({ action: "options" }));
    expect(out.entities.map((x: { entity: string }) => x.entity)).toEqual([
      "Shop",
      "Sale",
    ]);
    expect(out.steps).toEqual(FULL);
  });

  it("offers, for a path, what can be followed and the fields of each step", async () => {
    const out = await data(await ask({ action: "options", path }));
    expect(out.follow).toEqual([
      expect.objectContaining({
        relationship: "SOLD_AT",
        direction: "in",
        entity: "Sale",
      }),
    ]);
    const [sale, shop] = out.path;
    // The hidden key and the name holding $param_ are not offered; the connector's
    // own offer of qty survives, under its display name.
    expect(sale.fields.map((f: { field: string }) => f.field)).toEqual(["qty"]);
    expect(sale.fields[0]).toMatchObject({
      displayName: "Quantity",
      measures: ["sum"],
    });
    expect(shop.fields.map((f: { field: string }) => f.field)).toEqual([
      "city",
    ]);
  });

  it("E8: offers only the steps a partial builder declares, and follows nothing", async () => {
    m.model.mockResolvedValue(model("stub-partial"));
    const out = await data(
      await ask({ action: "options", path: { start: "Sale", steps: [] } }),
    );
    expect(out.steps).toMatchObject({
      follow: false,
      filter: false,
      measures: ["count"],
    });
    expect(out.follow).toEqual([]);
  });

  it("refuses a path through an entity the caller cannot see", async () => {
    const res = await ask({
      action: "options",
      path: { start: "Secret", steps: [] },
    });
    expect(res.status).toBe(400);
  });
});

describe("action: build", () => {
  it("returns the connector's text for picks it allows", async () => {
    const res = await ask({ action: "build", picks: picks() });
    expect(res.status).toBe(200);
    expect(await data(res)).toEqual({ query: "BUILT-full" });
  });

  it("E6: a hidden key column does not block a sum: the connector gets the whole terms, not the visible ones", async () => {
    // `id` is hidden and is what a keyed connector sums on; nobody picked it.
    // Handing it `model.visible` would drop the key, and the sum would be refused.
    m.model.mockResolvedValue(model("stub-keyed"));
    expect((await ask({ action: "build", picks: picks() })).status).toBe(200);
    const offered = await data(await ask({ action: "options", path }));
    expect(
      offered.path[0].fields.map((f: { measures: string[] }) => f.measures),
    ).toContainEqual(["sum"]);
    // The key itself is still not a pick.
    const picked = picks({ group: { step: 0, field: "id" } });
    expect((await ask({ action: "build", picks: picked })).status).toBe(400);
  });

  it.each([
    ["an unknown field", picks({ group: { step: 1, field: "nope" } })],
    [
      "a hidden entity",
      picks({
        path: { start: "Secret", steps: [] },
        group: { step: 0, field: "id" },
        measure: { fn: "count", step: 0 },
      }),
    ],
    [
      "an unknown relationship",
      picks({
        path: { ...path, steps: [{ ...path.steps[0], relationship: "NOPE" }] },
      }),
    ],
    [
      "a name holding $param_",
      picks({ group: { step: 0, field: "x$param_y" } }),
    ],
    [
      "a parameter name with a space",
      picks({
        filters: [{ step: 0, field: "qty", op: ">=", parameter: "a b" }],
      }),
    ],
    [
      "a parameter named with $param_",
      picks({
        filters: [{ step: 0, field: "qty", op: ">=", parameter: "$param_x" }],
      }),
    ],
    [
      "a sum of a field the connector offers no sum of",
      picks({ measure: { fn: "sum", step: 1, field: "city" } }),
    ],
  ])("E6: refuses %s", async (_n, bad) => {
    const res = await ask({ action: "build", picks: bad });
    expect(res.status).toBe(400);
    expect((await res.json()).data).toBeNull();
  });

  it("E6/E8: refuses a step the connector does not declare", async () => {
    m.model.mockResolvedValue(model("stub-partial"));
    for (const bad of [
      picks(),
      picks({
        path: { start: "Sale", steps: [] },
        group: { step: 0, field: "qty" },
        measure: { fn: "count", step: 0 },
        sort: { by: "group", direction: "asc" },
      }),
      picks({
        path: { start: "Sale", steps: [] },
        group: { step: 0, field: "qty" },
        measure: { fn: "count", step: 0 },
        filters: [{ step: 0, field: "qty", op: "=", parameter: "q" }],
      }),
    ]) {
      expect((await ask({ action: "build", picks: bad })).status).toBe(400);
    }
  });

  it("E8: a connector with no key concept still builds the sums it declares", async () => {
    // The stub's options say sum on qty and know no key: nothing in the app asks for one.
    m.model.mockResolvedValue({
      ...model("stub-full"),
      terms: TERMS.filter((t) => t.key !== "id"),
    });
    expect((await ask({ action: "build", picks: picks() })).status).toBe(200);
  });

  it("answers 400 when the connector refuses a name, and no text", async () => {
    registerConnector({
      ...base("stub-refuses"),
      queryBuilder: {
        ...make(FULL, "x"),
        build: () => {
          throw new QueryBuilderRefusal("cannot quote");
        },
      },
    });
    m.model.mockResolvedValue(model("stub-refuses"));
    const res = await ask({ action: "build", picks: picks() });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain("cannot quote");
  });

  it("answers 500 without the message when the connector's builder breaks", async () => {
    registerConnector({
      ...base("stub-breaks"),
      queryBuilder: {
        ...make(FULL, "x"),
        build: () => {
          throw new TypeError("Cannot read properties of undefined (secret)");
        },
      },
    });
    m.model.mockResolvedValue(model("stub-breaks"));
    const res = await ask({ action: "build", picks: picks() });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});

describe("a connection whose structure cannot be read", () => {
  it("answers 502, whatever is asked", async () => {
    m.model.mockRejectedValue(new GroundingStructureUnavailableError("c1"));
    expect((await ask({ action: "options" })).status).toBe(502);
    expect((await ask({ action: "build", picks: picks() })).status).toBe(502);
  });
});

describe("action: build with a typed value (#2837)", () => {
  const typed: QueryBuilder = {
    ...make({ ...FULL, typedValues: true }, "typed"),
    options: (path, terms) =>
      make(FULL, "typed")
        .options(path, terms)
        .map((s) => ({
          ...s,
          fields: s.fields.map((f) => ({ ...f, valueType: "text" as const })),
        })),
  };
  beforeAll(() => {
    registerConnector({ ...base("stub-typed"), queryBuilder: typed });
    registerConnector({
      ...base("stub-selectors"),
      queryBuilder: { ...typed, steps: FULL },
    });
  });

  const build = async (type: string, value: unknown) => {
    m.model.mockResolvedValue(model(type));
    const res = await ask({
      action: "build",
      picks: {
        shape: "measure",
        path: { start: "Shop", steps: [] },
        measure: { fn: "count", step: 0 },
        filters: [{ step: 0, field: "city", op: "=", value }],
      },
    });
    return { status: res.status, body: JSON.stringify(await res.json()) };
  };

  it("builds with a value the connector declares it can write", async () => {
    expect((await build("stub-typed", "Turin")).status).toBe(200);
  });

  it.each([
    [
      "of the wrong type",
      "stub-typed",
      "secret-" + "x".repeat(500),
      "at most 500 characters",
    ],
    ["holding $param_", "stub-typed", "secret $param_a", "cannot hold"],
    [
      "for a connector with no typed values",
      "stub-selectors",
      "secret",
      "cannot filter by a typed value",
    ],
    ["that is not text", "stub-typed", 7, "a value is text"],
  ])(
    "answers 400 for a value %s, logging and echoing nothing of it",
    async (_n, type, value, message) => {
      const logged = (["log", "info", "warn", "error", "debug"] as const).map(
        (k) => vi.spyOn(console, k),
      );
      const res = await build(type, value);
      expect(res.status).toBe(400);
      expect(res.body).toContain(message);
      expect(res.body).not.toContain("secret");
      for (const spy of logged) {
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
      }
    },
  );
});
