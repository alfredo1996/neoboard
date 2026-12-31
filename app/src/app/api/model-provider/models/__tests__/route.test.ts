// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { ForbiddenError, UnauthorizedError } from "@/lib/auth/errors";
import { encrypt } from "@/lib/crypto/crypto";
import { ProviderError } from "@/lib/ai/provider";
import { apiLogger } from "@/lib/logger";

process.env.ENCRYPTION_KEY = "ab".repeat(32);

const m = vi.hoisted(() => ({
  admin: vi.fn(),
  row: vi.fn(),
  list: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ requireAdmin: m.admin }));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/ai/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/store")>()),
  getProviderRow: m.row,
}));
vi.mock("@/lib/ai/provider", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/provider")>()),
  listModelsWith: m.list,
}));

const { GET } = await import("../route");
const get = () =>
  GET(new Request("http://localhost/api/model-provider/models"));

beforeEach(() => {
  vi.clearAllMocks();
  m.admin.mockResolvedValue({ userId: "admin-1", tenantId: "t-1" });
  m.row.mockResolvedValue({
    kind: "anthropic",
    baseUrl: null,
    credentialsEncrypted: encrypt("sk-ant-stored"),
    model: "claude-x",
  });
  m.list.mockResolvedValue([{ id: "a", name: "A" }]);
});

describe("GET /api/model-provider/models (#2854)", () => {
  it.each([
    ["a creator", new ForbiddenError(), 403],
    ["a reader", new ForbiddenError(), 403],
    ["no session", new UnauthorizedError(), 401],
  ])("refuses %s and calls nothing", async (_who, error, status) => {
    m.admin.mockRejectedValue(error);
    expect((await get()).status).toBe(status);
    expect(m.row).not.toHaveBeenCalled();
    expect(m.list).not.toHaveBeenCalled();
  });

  it("lists with the tenant's saved key, and answers nothing of it", async () => {
    const res = await get();
    const text = JSON.stringify(await res.json());
    expect(res.status).toBe(200);
    expect(text).toContain('"models":[{"id":"a","name":"A"}]');
    expect(text).not.toContain("sk-ant");
    expect(m.row).toHaveBeenCalledWith("t-1");
    expect(m.list.mock.calls[0][0]).toMatchObject({ apiKey: "sk-ant-stored" });
  });

  it.each([
    ["has no list", new ProviderError("model", "nope", 404)],
    ["fails some other way", new Error("sk-ant-stored")],
  ])("an endpoint that %s gives an empty list", async (_n, error) => {
    m.list.mockRejectedValue(error);
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ models: [], cut: false });
  });

  it.each([
    [1_000, false],
    [1_001, true],
  ])("of %i listed, says whether the list was cut", async (count, cut) => {
    m.list.mockResolvedValue(
      Array.from({ length: count }, (_, i) => ({ id: `m${i}` })),
    );
    const { data } = await (await get()).json();
    expect(data.models).toHaveLength(1_000);
    expect(data.cut).toBe(cut);
  });

  it("logs nothing of a failure", async () => {
    const spies = [
      ...(["log", "info", "warn", "error", "debug"] as const).map((k) =>
        vi.spyOn(console, k),
      ),
      ...(["info", "warn", "error", "debug"] as const).map((k) =>
        vi.spyOn(apiLogger, k),
      ),
    ];
    m.list.mockRejectedValue(new Error("sk-ant-stored"));
    await get();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("gives the endpoint 15 seconds", async () => {
    const deadline = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(deadline.signal);
    await get();
    expect(timeout).toHaveBeenCalledWith(15_000);
    deadline.abort();
    expect(m.list.mock.calls[0][1].aborted).toBe(true);
    timeout.mockRestore();
  });

  it("with no provider saved there is nothing to ask", async () => {
    m.row.mockResolvedValue(null);
    expect((await get()).status).toBe(400);
    expect(m.list).not.toHaveBeenCalled();
  });
});
