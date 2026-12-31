// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { ForbiddenError, UnauthorizedError } from "@/lib/auth/errors";
import { encrypt } from "@/lib/crypto/crypto";
import { ProviderError } from "@/lib/ai/provider";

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
    expect((await res.json()).data).toEqual({ models: [] });
  });

  it("with no provider saved there is nothing to ask", async () => {
    m.row.mockResolvedValue(null);
    expect((await get()).status).toBe(400);
    expect(m.list).not.toHaveBeenCalled();
  });
});
