import { describe, it, expect, vi, beforeEach } from "vitest";
import { ontologyTerms } from "@/lib/db/schema";

const rows = new Map<unknown, unknown[]>();
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: (table: unknown) => ({
        where: () => Promise.resolve(rows.get(table) ?? []),
      }),
    }),
  },
}));

type Conn = { id: string; tenantId: string; name: string; type: string };
let usable: Conn[] = [];
let live: unknown[] | undefined;
const asked: unknown[][] = [];
vi.mock("@/lib/ontology/concepts", async (orig) => ({
  ...(await orig<typeof import("@/lib/ontology/concepts")>()),
  usableConnections: vi.fn(async (...args: unknown[]) => {
    asked.push(args);
    return usable;
  }),
  liveTermsById: vi.fn(async (cs: Conn[]) => new Map([[cs[0].id, live]])),
}));
vi.mock("@neoboard/connection", () => ({ getConnector: () => undefined }));

import { getVisibleModel } from "../visible-model";
import { GroundingStructureUnavailableError } from "../grounding";

const session = { userId: "u1", role: "creator", tenantId: "t1" } as const;
const entity = (key: string) => ({ kind: "entity", key, parentKey: "" });
const prop = (e: string, key: string) => ({
  kind: "property",
  key,
  parentKey: `entity:${e}`,
});

beforeEach(() => {
  rows.clear();
  asked.length = 0;
  usable = [{ id: "c1", tenantId: "t1", name: "n", type: "any-type" }];
  live = [
    entity("A"),
    entity("B"),
    prop("A", "id"),
    prop("A", "x"),
    prop("B", "y"),
  ];
});

describe("getVisibleModel", () => {
  it("is null for a connection the caller cannot use, asked of this caller only", async () => {
    usable = [];
    expect(await getVisibleModel(session, "c1")).toBeNull();
    expect(asked[0]).toEqual([session, ["c1"]]);
  });

  it("lays stored names over the live terms and drops hidden ones and what they hold", async () => {
    rows.set(ontologyTerms, [
      { ...entity("B"), displayName: "", description: "", hidden: true },
      { ...prop("A", "id"), displayName: "Key", description: "", hidden: true },
      { ...prop("A", "x"), displayName: "Ex", description: "", hidden: false },
    ]);
    const model = await getVisibleModel(session, "c1");
    expect(model?.type).toBe("any-type");
    expect(model?.visible.map((t) => [t.key, t.displayName])).toEqual([
      ["A", ""],
      ["x", "Ex"],
    ]);
    // The connector's own terms are untouched: a hidden key still joins.
    expect(model?.terms).toBe(live);
  });

  it("throws when the structure cannot be read", async () => {
    live = undefined;
    await expect(getVisibleModel(session, "c1")).rejects.toBeInstanceOf(
      GroundingStructureUnavailableError,
    );
  });
});
