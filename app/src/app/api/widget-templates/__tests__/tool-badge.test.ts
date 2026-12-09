import { describe, it, expect, vi, beforeEach } from "vitest";

// The library lists each template with the tools it backs, for the badge
// (#2419, AC12). Seams: the handler, the session, and the rows in the order
// the route asks.
const mockRequireSession = vi.fn();
const selectQueue: unknown[][] = [];

vi.mock("@/lib/auth/session", () => ({
  requireSession: mockRequireSession,
  requireUserId: vi.fn(),
}));
vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {
    then: (resolve: (v: unknown) => void) => resolve(selectQueue.shift() ?? []),
  };
  for (const m of ["select", "from", "where", "orderBy", "limit", "offset"]) {
    chain[m] = () => chain;
  }
  return { db: { select: () => chain } };
});

const get = () =>
  new Request("http://localhost/api/widget-templates") as Request;

describe("GET /api/widget-templates, tool names", () => {
  let route: typeof import("../route");

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    selectQueue.length = 0;
    mockRequireSession.mockResolvedValue({
      userId: "u1",
      tenantId: "t1",
      role: "creator",
      canWrite: true,
    });
    route = await import("../route");
  });

  it("names the tools each template backs, and none for the others", async () => {
    selectQueue.push(
      [{ total: 2 }],
      [
        { id: "a", name: "Actors" },
        { id: "b", name: "Top" },
      ],
      [
        { templateId: "a", slug: "actors_per_movie" },
        { templateId: "a", slug: "actors_by_year" },
      ],
    );
    const body = await (await route.GET(get())).json();
    expect(
      body.data.map((t: { id: string; toolNames: string[] }) => [
        t.id,
        t.toolNames,
      ]),
    ).toEqual([
      ["a", ["saved_actors_per_movie", "saved_actors_by_year"]],
      ["b", []],
    ]);
  });
});
