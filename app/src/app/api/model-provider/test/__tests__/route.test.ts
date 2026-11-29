import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { ForbiddenError } from "@/lib/auth/errors";
import { encrypt } from "@/lib/crypto/crypto";
import { ProviderError } from "@/lib/ai/provider";

process.env.ENCRYPTION_KEY = "ab".repeat(32);

const { mockRequireAdmin, mockGetRow, mockComplete } = vi.hoisted(() => ({
  mockRequireAdmin:
    vi.fn<() => Promise<{ userId: string; tenantId: string }>>(),
  mockGetRow: vi.fn(),
  mockComplete: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireAdmin: mockRequireAdmin }));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/ai/provider", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/provider")>()),
  completeWith: mockComplete,
}));
vi.mock("@/lib/ai/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/store")>()),
  getProviderRow: mockGetRow,
}));

const { POST } = await import("../route");

const post = (body: unknown) =>
  POST(makeRequest(body, "http://localhost/api/model-provider/test"));
const form = {
  kind: "openai-compatible",
  baseUrl: "http://localhost:11434/v1",
  apiKey: "sk-typed",
  model: "qwen",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ userId: "a", tenantId: "t-1" });
  mockGetRow.mockResolvedValue(null);
  mockComplete.mockResolvedValue("ok");
});

describe("POST /api/model-provider/test", () => {
  it("is 403 to a non-admin and calls no model", async () => {
    mockRequireAdmin.mockRejectedValue(new ForbiddenError());
    expect((await post(form)).status).toBe(403);
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it("tests the form's unsaved values, with one tiny request and a deadline", async () => {
    const res = await post(form);
    expect((await res.json()).data).toMatchObject({
      success: true,
      code: "ok",
      message: expect.stringContaining("qwen"),
    });
    const [config, req, signal] = mockComplete.mock.calls[0];
    expect(config).toMatchObject({
      kind: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
      apiKey: "sk-typed",
      model: "qwen",
    });
    expect(req.maxTokens).toBeLessThanOrEqual(32);
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("uses the stored key for a blank key of the same kind, but not across kinds", async () => {
    mockGetRow.mockResolvedValue({
      kind: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
      credentialsEncrypted: encrypt("sk-stored"),
    });
    await post({ ...form, apiKey: "" });
    expect(mockComplete.mock.calls[0][0].apiKey).toBe("sk-stored");

    mockGetRow.mockResolvedValue({
      kind: "anthropic",
      credentialsEncrypted: encrypt("sk-ant-stored"),
    });
    await post({ ...form, apiKey: "" });
    expect(mockComplete.mock.calls[1][0].apiKey).toBeNull();
  });

  it("a changed address with a blank key never sends the saved key to the new host", async () => {
    mockGetRow.mockResolvedValue({
      kind: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
      credentialsEncrypted: encrypt("sk-stored"),
    });
    await post({ ...form, baseUrl: "http://evil.example/v1", apiKey: "" });
    expect(mockComplete.mock.calls[0][0].apiKey).toBeNull();
    expect(JSON.stringify(mockComplete.mock.calls)).not.toContain("sk-stored");
  });

  it("answers 400 for Anthropic with no key to test", async () => {
    const res = await post({ kind: "anthropic", model: "m" });
    expect(res.status).toBe(400);
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it.each([
    [new ProviderError("auth", "x", 401), "rejected the key", "401"],
    [new ProviderError("model", "x", 404), "doesn't know the model", "404"],
    [
      new ProviderError("model", "x", 404),
      "address may not be the API's",
      "404",
    ],
    [
      new ProviderError("unreachable", "x", undefined, "localhost:11434"),
      "Couldn't reach localhost:11434",
      "",
    ],
    [new ProviderError("timeout", "x"), "No answer in 15 s", ""],
    [new ProviderError("other", "x", 500), "error", "500"],
  ])("explains %#: %s", async (error, words, status) => {
    mockComplete.mockRejectedValue(error);
    const data = (await (await post(form)).json()).data;
    expect(data).toMatchObject({ success: false, code: error.code });
    expect(data.message).toContain(words);
    expect(data.message).toContain(status);
  });

  it("never echoes the key, even from an unexpected error that carries it", async () => {
    mockComplete.mockRejectedValue(new Error("boom sk-typed boom"));
    const text = JSON.stringify(await (await post(form)).json());
    expect(text).not.toContain("sk-typed");
    expect(JSON.parse(text).data).toMatchObject({
      success: false,
      code: "other",
    });
  });

  it("says the saved key can't be read when it won't decrypt", async () => {
    mockGetRow.mockResolvedValue({
      kind: "openai-compatible",
      baseUrl: form.baseUrl,
      credentialsEncrypted: "x:y:z",
    });
    const data = (await (await post({ ...form, apiKey: "" })).json()).data;
    expect(data).toMatchObject({ success: false, code: "key_unreadable" });
    expect(mockComplete).not.toHaveBeenCalled();
  });
});
