import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { ForbiddenError } from "@/lib/auth/errors";
import { encrypt, decrypt } from "@/lib/crypto/crypto";

process.env.ENCRYPTION_KEY = "ab".repeat(32);

const mockRequireAdmin =
  vi.fn<() => Promise<{ userId: string; tenantId: string }>>();
const mockGetRow = vi.fn();
const mockAudit = vi.fn();
const upserted: {
  values?: Record<string, unknown>;
  set?: Record<string, unknown>;
} = {};
const mockDelete = vi.fn();
/** The row as the save finds it under its lock, and the lock it asked for. */
const mockLocked = vi.fn();
const mockLock = vi.fn();

vi.mock("@/lib/auth/session", () => ({ requireAdmin: mockRequireAdmin }));
vi.mock("@/lib/audit/audit", () => ({ auditRequest: mockAudit }));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/ai/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/store")>()),
  getProviderRow: mockGetRow,
}));
vi.mock("@/lib/db", () => {
  const insert = () => ({
    values: (v: Record<string, unknown>) => {
      upserted.values = v;
      return {
        onConflictDoUpdate: async (o: { set: Record<string, unknown> }) => {
          upserted.set = o.set;
        },
      };
    },
  });
  const select = () => ({
    from: () => ({
      where: () => ({
        for: async (strength: string) => {
          mockLock(strength);
          const row = await mockLocked();
          return row ? [row] : [];
        },
      }),
    }),
  });
  return {
    db: {
      transaction: (run: (tx: unknown) => unknown) => run({ select, insert }),
      delete: () => ({ where: mockDelete }),
    },
  };
});

const { GET, PUT, DELETE } = await import("../route");

const put = (body: unknown) =>
  PUT(makeRequest(body, "http://localhost/api/model-provider"));
const stored = (over: Record<string, unknown> = {}) => ({
  id: "p1",
  kind: "anthropic",
  baseUrl: null,
  credentialsEncrypted: encrypt("sk-ant-stored"),
  model: "claude-x",
  updatedAt: new Date("2026-11-27T10:00:00Z"),
  updatedByName: "Giulia Bianchi",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  upserted.values = undefined;
  upserted.set = undefined;
  mockRequireAdmin.mockResolvedValue({ userId: "admin-1", tenantId: "t-1" });
  mockGetRow.mockResolvedValue(null);
  mockLocked.mockImplementation(() => mockGetRow());
});

describe("admin only", () => {
  it.each([
    ["GET", () => GET()],
    ["PUT", () => put({ kind: "anthropic", apiKey: "k", model: "m" })],
    ["DELETE", () => DELETE(makeRequest({}))],
  ])("%s answers 403 to a non-admin and touches nothing", async (_m, call) => {
    mockRequireAdmin.mockRejectedValue(new ForbiddenError());
    expect((await call()).status).toBe(403);
    expect(upserted.values).toBeUndefined();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

describe("GET", () => {
  it("is not configured when nothing is saved", async () => {
    const body = await (await GET()).json();
    expect(body.data).toEqual({ configured: false });
  });

  it("describes the provider and never contains the key, in any form", async () => {
    mockGetRow.mockResolvedValue(stored());
    const res = await GET();
    const text = JSON.stringify(await res.json());
    expect(JSON.parse(text).data).toMatchObject({
      configured: true,
      kind: "anthropic",
      model: "claude-x",
      hasKey: true,
      keyReadable: true,
      updatedByName: "Giulia Bianchi",
    });
    expect(text).not.toContain("sk-ant-stored");
    expect(text).not.toContain(stored().credentialsEncrypted.split(":")[0]);
    expect(mockGetRow).toHaveBeenCalledWith("t-1");
  });

  it("says the key can't be read when it won't decrypt", async () => {
    mockGetRow.mockResolvedValue(stored({ credentialsEncrypted: "x:y:z" }));
    const body = await (await GET()).json();
    expect(body.data).toMatchObject({ hasKey: true, keyReadable: false });
  });
});

describe("the summaries switch (#2852)", () => {
  const sent = { kind: "anthropic", apiKey: "", model: "claude-x" };
  const moved = {
    kind: "openai-compatible",
    baseUrl: "http://localhost:11434/v1",
    model: "m",
  };

  it("GET says whether it is on", async () => {
    mockGetRow.mockResolvedValue(stored({ allowSummaries: true }));
    expect((await (await GET()).json()).data.allowSummaries).toBe(true);
  });

  it.each([true, false])("saves %s and audits it", async (allowSummaries) => {
    mockGetRow.mockResolvedValue(stored({ allowSummaries: !allowSummaries }));
    await put({ ...sent, allowSummaries });
    expect(upserted.set).toMatchObject({ allowSummaries });
    expect(mockAudit.mock.calls[0][1].details.allowSummaries).toBe(
      allowSummaries,
    );
  });

  it("a save that does not name it leaves it as saved", async () => {
    mockGetRow.mockResolvedValue(stored({ allowSummaries: true }));
    await put(sent);
    expect(upserted.set?.allowSummaries).toBeUndefined();
    expect(mockAudit.mock.calls[0][1].details.allowSummaries).toBe(true);
  });

  it.each([
    ["a first provider", null, sent.kind],
    ["a new endpoint", { allowSummaries: true }, "moved"],
  ])("is off for %s", async (_, row, kind) => {
    mockGetRow.mockResolvedValue(row && stored(row));
    await put(kind === "moved" ? moved : { ...sent, apiKey: "k" });
    expect(upserted.values).toMatchObject({ allowSummaries: false });
  });
});

describe("the summaries switch and a moved address (#2852)", () => {
  it.each([
    ["another path on the same host", "http://localhost:11434/proxy/v1"],
    ["another host", "http://other:11434/v1"],
  ])("turns it off for %s, whatever is sent", async (_, baseUrl) => {
    mockGetRow.mockResolvedValue(
      stored({
        kind: "openai-compatible",
        baseUrl: "http://localhost:11434/v1",
        allowSummaries: true,
      }),
    );
    await put({
      kind: "openai-compatible",
      baseUrl,
      model: "m",
      allowSummaries: true,
    });
    expect(upserted.set).toMatchObject({ allowSummaries: false });
    expect(mockAudit.mock.calls[0][1].details.allowSummaries).toBe(false);
  });
});

describe("PUT", () => {
  it("saves an encrypted key under the session's tenant and audits that a key changed, not the key", async () => {
    const res = await put({
      kind: "anthropic",
      apiKey: "sk-ant-new",
      model: " claude-x ",
      tenantId: "evil",
    });
    expect(res.status).toBe(200);
    expect(upserted.values).toMatchObject({
      tenantId: "t-1",
      kind: "anthropic",
      baseUrl: null,
      model: "claude-x",
      updatedBy: "admin-1",
    });
    const cipher = upserted.values!.credentialsEncrypted as string;
    expect(cipher).not.toContain("sk-ant-new");
    expect(decrypt(cipher)).toBe("sk-ant-new");
    const entry = mockAudit.mock.calls[0][1];
    expect(entry).toMatchObject({
      action: "model_provider.update",
      tenantId: "t-1",
      details: { kind: "anthropic", model: "claude-x", keyChanged: true },
    });
    expect(JSON.stringify(entry)).not.toContain("sk-ant-new");
    expect(JSON.stringify(await res.json())).not.toContain("sk-ant-new");
  });

  it("keeps the stored key when the key is blank and the kind is the same", async () => {
    const row = stored();
    mockGetRow.mockResolvedValue(row);
    await put({ kind: "anthropic", apiKey: "", model: "claude-y" });
    expect(upserted.values).toMatchObject({
      credentialsEncrypted: row.credentialsEncrypted,
      model: "claude-y",
    });
    expect(mockAudit.mock.calls[0][1].details.keyChanged).toBe(false);
  });

  it("a blank key leaves the stored ciphertext to SQL: the update never writes it, so a rotation in between is not undone", async () => {
    mockGetRow.mockResolvedValue(stored());
    await put({ kind: "anthropic", apiKey: "", model: "claude-y" });
    expect(upserted.set).not.toHaveProperty("credentialsEncrypted");
    expect(upserted.set).toMatchObject({ model: "claude-y" });

    await put({ kind: "anthropic", apiKey: "sk-ant-new", model: "claude-y" });
    expect(upserted.set).toHaveProperty("credentialsEncrypted");
  });

  it("an Anthropic save keeps its key whatever stray address the body carries", async () => {
    const row = stored();
    mockGetRow.mockResolvedValue(row);
    const res = await put({
      kind: "anthropic",
      baseUrl: "http://stray.example/v1",
      apiKey: "",
      model: "claude-y",
    });
    expect(res.status).toBe(200);
    expect(upserted.values).toMatchObject({
      credentialsEncrypted: row.credentialsEncrypted,
      baseUrl: null,
    });
  });

  it("keeps the key for the same address, written differently, but not for another origin", async () => {
    const row = stored({
      kind: "openai-compatible",
      baseUrl: "http://gpu:8000/v1",
    });
    mockGetRow.mockResolvedValue(row);
    await put({
      kind: "openai-compatible",
      baseUrl: "http://gpu:8000/other",
      model: "m",
    });
    expect(upserted.values).toMatchObject({
      credentialsEncrypted: row.credentialsEncrypted,
    });

    upserted.values = undefined;
    await put({
      kind: "openai-compatible",
      baseUrl: "http://evil.example/v1",
      model: "m",
    });
    expect(upserted.values).toMatchObject({ credentialsEncrypted: null });
  });

  it("asks for a key again when the kind changes: Anthropic needs one", async () => {
    mockGetRow.mockResolvedValue(
      stored({ kind: "openai-compatible", baseUrl: "http://x/v1" }),
    );
    const res = await put({ kind: "anthropic", model: "m" });
    expect(res.status).toBe(400);
    expect(upserted.values).toBeUndefined();
  });

  it("drops the stored key when the kind changes to a keyless compatible server", async () => {
    mockGetRow.mockResolvedValue(stored());
    await put({
      kind: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen",
    });
    expect(upserted.values).toMatchObject({
      kind: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
      credentialsEncrypted: null,
    });
    expect(mockAudit.mock.calls[0][1].details.keyChanged).toBe(true);
  });

  it.each([
    ["no model", { kind: "anthropic", apiKey: "k", model: " " }],
    [
      "compatible without an address",
      { kind: "openai-compatible", model: "m" },
    ],
    [
      "an address that is not http(s)",
      { kind: "openai-compatible", baseUrl: "ftp://x", model: "m" },
    ],
    ["an unknown kind", { kind: "gemini", apiKey: "k", model: "m" }],
  ])("rejects %s with 400 and writes nothing", async (_n, body) => {
    expect((await put(body)).status).toBe(400);
    expect(upserted.values).toBeUndefined();
  });

  it("ignores a base URL sent for Anthropic", async () => {
    await put({
      kind: "anthropic",
      apiKey: "k",
      baseUrl: "http://evil",
      model: "m",
    });
    expect(upserted.values).toMatchObject({ baseUrl: null });
  });
});

describe("DELETE", () => {
  it("removes the session tenant's provider and audits it", async () => {
    const res = await DELETE(makeRequest({}));
    expect(res.status).toBe(200);
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][1]).toMatchObject({
      action: "model_provider.delete",
      tenantId: "t-1",
    });
  });
});

describe("the ticked models (#2854)", () => {
  const TICKED = [{ id: "b" }, { id: "a", name: "Model A" }];
  const body = (over: Record<string, unknown> = {}) => ({
    kind: "anthropic",
    model: "claude-x",
    ...over,
  });

  it("saves them in the order ticked, one of each", async () => {
    mockGetRow.mockResolvedValue(stored());
    const res = await put(body({ models: [...TICKED, { id: "b" }] }));
    expect(res.status).toBe(200);
    expect(upserted.values?.models).toEqual(TICKED);
    expect(upserted.set?.models).toEqual(TICKED);
  });

  it.each([[[{ id: 5 }]], [["a"]], [[{ id: "" }]], ["a"]])(
    "refuses %j",
    async (models) => {
      mockGetRow.mockResolvedValue(stored());
      expect((await put(body({ models }))).status).toBe(400);
      expect(upserted.values).toBeUndefined();
    },
  );

  it("saves no ticks for a first provider that sends none", async () => {
    await put(body({ apiKey: "sk-ant-new" }));
    expect(upserted.values?.models).toEqual([]);
  });

  it("keeps the saved ticks when none are sent, for the same endpoint only", async () => {
    mockGetRow.mockResolvedValue(stored({ models: TICKED }));
    await put(body());
    expect(upserted.set?.models).toBeUndefined();
    await put({
      kind: "openai-compatible",
      baseUrl: "http://other.example/v1",
      model: "m",
    });
    expect(upserted.set?.models).toEqual([]);
  });

  const compat = {
    kind: "openai-compatible",
    baseUrl: "https://gw.example/openai/v1",
    model: "m",
  };
  const savedCompat = () =>
    stored({ ...compat, credentialsEncrypted: null, models: TICKED });

  it.each([
    [
      "another path on the same host",
      { ...compat, baseUrl: "https://gw.example/mistral/v1" },
    ],
    ["another host", { ...compat, baseUrl: "https://other.example/openai/v1" }],
    ["another kind", { kind: "anthropic", apiKey: "k", model: "m" }],
  ])("clears them for %s, ticks sent or not", async (_n, next) => {
    mockGetRow.mockResolvedValue(savedCompat());
    for (const models of [TICKED, undefined]) {
      expect((await put({ ...next, models })).status).toBe(200);
      expect(upserted.set?.models).toEqual([]);
    }
  });

  it("takes a trailing slash for the same address", async () => {
    mockGetRow.mockResolvedValue(savedCompat());
    await put({ ...compat, baseUrl: `${compat.baseUrl}/`, models: TICKED });
    expect(upserted.set?.models).toEqual(TICKED);
  });

  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));
  it.each([
    ["100 ticks", many(100), 200],
    ["101 ticks", many(101), 400],
    ["an id of 200", [{ id: "x".repeat(200) }], 200],
    ["an id of 201", [{ id: "x".repeat(201) }], 400],
    ["a name of 200", [{ id: "a", name: "x".repeat(200) }], 200],
    ["a name of 201", [{ id: "a", name: "x".repeat(201) }], 400],
  ])("%s", async (_n, models, status) => {
    mockGetRow.mockResolvedValue(stored());
    expect((await put(body({ models }))).status).toBe(status);
  });

  it("answers them to the admin", async () => {
    mockGetRow.mockResolvedValue(stored({ models: TICKED }));
    expect((await (await GET()).json()).data.models).toEqual(TICKED);
  });
});

describe("PUT: the row it decides from (#2854)", () => {
  const at = (path: string) => ({
    kind: "openai-compatible",
    baseUrl: `https://gw.example/${path}/v1`,
  });

  it("is the one locked for the write, not an earlier read", async () => {
    // Another admin moved the provider and ticked there since.
    mockGetRow.mockResolvedValue(stored(at("a")));
    mockLocked.mockResolvedValue(
      stored({ ...at("b"), models: [{ id: "of-b" }] }),
    );
    expect((await put({ ...at("a"), model: "m" })).status).toBe(200);
    expect(upserted.set?.models).toEqual([]);
    expect(mockLock).toHaveBeenCalledWith("update");
  });
});
