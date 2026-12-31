import { describe, it, expect, vi, beforeEach } from "vitest";
import { encrypt } from "@/lib/crypto/crypto";

process.env.ENCRYPTION_KEY = "ab".repeat(32);

const { mockRows, mockCompleteWith } = vi.hoisted(() => ({
  mockRows: vi.fn(),
  mockCompleteWith: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => ({ tenantId: "t-1" }),
}));
vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "from", "leftJoin", "where"]) {
    chain[m] = () => chain;
  }
  chain.limit = () => mockRows();
  return { db: chain };
});
vi.mock("@/lib/connector/is-containerised", () => ({
  isContainerised: () => true,
}));
vi.mock("@/lib/connector/host-alias", () => ({
  hostAliasResolves: async () => true,
}));
vi.mock("../provider", async (orig) => ({
  ...(await orig<typeof import("../provider")>()),
  completeWith: mockCompleteWith,
}));

const {
  complete,
  getProviderRow,
  ModelProviderNotConfiguredError,
  providerBodySchema,
} = await import("../store");

beforeEach(() => {
  vi.clearAllMocks();
  mockCompleteWith.mockResolvedValue("text");
});

describe("complete()", () => {
  it("fails with the typed not-configured error when nothing is saved", async () => {
    mockRows.mockResolvedValue([]);
    await expect(
      complete("s", "p", new AbortController().signal),
    ).rejects.toBeInstanceOf(ModelProviderNotConfiguredError);
    expect(mockCompleteWith).not.toHaveBeenCalled();
  });

  it("sends the prompts and the decrypted key to the saved provider and returns its text", async () => {
    mockRows.mockResolvedValue([
      {
        kind: "anthropic",
        baseUrl: null,
        credentialsEncrypted: encrypt("sk-ant-saved"),
        model: "claude-x",
      },
    ]);
    const signal = new AbortController().signal;
    expect(await complete("sys", "ask", signal)).toBe("text");
    const [config, req, passed] = mockCompleteWith.mock.calls[0];
    expect(config).toEqual({
      kind: "anthropic",
      baseUrl: null,
      apiKey: "sk-ant-saved",
      model: "claude-x",
    });
    expect(req).toMatchObject({ system: "sys", prompt: "ask" });
    expect(passed).toBe(signal);
  });

  it("reaches a loopback address from inside a container through the host alias", async () => {
    mockRows.mockResolvedValue([
      {
        kind: "openai-compatible",
        baseUrl: "http://localhost:11434/v1",
        credentialsEncrypted: null,
        model: "qwen",
      },
    ]);
    await complete("s", "p", new AbortController().signal);
    expect(mockCompleteWith.mock.calls[0][0].baseUrl).toBe(
      "http://host.docker.internal:11434/v1",
    );
  });
});

describe("the ticked models (#2854)", () => {
  const row = (models: unknown) => ({
    kind: "anthropic",
    baseUrl: null,
    credentialsEncrypted: encrypt("sk-ant-saved"),
    model: "claude-x",
    models,
  });

  it.each([
    ["the model asked for, ticked on that row", "picked", "picked"],
    ["the typed one with none asked", undefined, "claude-x"],
  ])("complete() sends %s", async (_n, model, want) => {
    mockRows.mockResolvedValue([row([{ id: "picked" }])]);
    await complete("s", "p", new AbortController().signal, model);
    expect(mockCompleteWith.mock.calls[0][0].model).toBe(want);
  });

  it.each([
    ["an object", { id: "a" }, []],
    ["a string", "a", []],
    ["null", null, []],
    ["a list with strays", [null, "a", { id: 5 }, { id: "a" }], [{ id: "a" }]],
  ])("reads a stored value that is %s", async (_n, stored, want) => {
    mockRows.mockResolvedValue([row(stored)]);
    expect((await getProviderRow("t-1"))?.models).toEqual(want);
  });
});

describe("providerBodySchema address", () => {
  const parse = (baseUrl: string) =>
    providerBodySchema.safeParse({
      kind: "openai-compatible",
      baseUrl,
      model: "m",
    }).success;

  it.each([
    "https://user:pass@host/v1",
    "http://user@host/v1",
    "http://:pass@host/v1",
  ])("rejects an address carrying credentials: %s", (url) => {
    expect(parse(url)).toBe(false);
  });

  it.each(["http://localhost:11434/v1", "https://api.openai.com/v1"])(
    "accepts an ordinary address: %s",
    (url) => {
      expect(parse(url)).toBe(true);
    },
  );
});
