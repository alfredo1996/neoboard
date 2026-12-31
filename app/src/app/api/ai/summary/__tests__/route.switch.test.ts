/**
 * The switch at the moment of sending (#2852): the real `complete()` over a
 * faked database row and a faked provider, so what is checked is what leaves.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeRequest } from "@/__tests__/helpers/request-helpers";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";
import { encryptJson } from "@/lib/crypto/crypto";

process.env.ENCRYPTION_KEY = "ab".repeat(32);

const m = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  execute: vi.fn(),
  audit: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => ({
    userId: "u-switch",
    tenantId: "t-1",
    role: "creator",
  }),
}));
vi.mock("next/server", () => nextResponseMockFactory());
vi.mock("@/lib/audit/audit", () => ({ auditRequest: m.audit }));
vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {};
  for (const step of ["select", "from", "leftJoin", "where"]) {
    chain[step] = () => chain;
  }
  // A copy: a row already read does not change under its reader.
  chain.limit = async () => [{ ...m.row }];
  return { db: chain };
});
vi.mock("@/lib/ontology/concepts", async (orig) => ({
  ...(await orig<typeof import("@/lib/ontology/concepts")>()),
  usableConnections: async () => [
    {
      id: "c1",
      type: "neo4j",
      configEncrypted: encryptJson({ uri: "bolt://x" }),
    },
  ],
}));
vi.mock("@/lib/query/query-executor", async (orig) => ({
  ...(await orig<typeof import("@/lib/query/query-executor")>()),
  executeQuery: m.execute,
}));

const { POST } = await import("../route");

const saved = {
  id: "p",
  kind: "openai-compatible",
  baseUrl: "http://old.test/v1",
  credentialsEncrypted: null,
  model: "m",
  models: [],
  allowSummaries: true,
};
const ask = () =>
  POST(
    makeRequest(
      {
        connectionId: "c1",
        chartType: "table",
        sentence: "who",
        query: "RETURN 1",
      },
      "http://localhost/api/ai/summary",
    ),
  );
/** The query runs, and meanwhile the admin saves the provider row anew. */
const runsWhile = (change: Record<string, unknown>) =>
  m.execute.mockImplementation(async () => {
    Object.assign(m.row, change);
    return { data: [{ name: "Ada" }], truncated: false };
  });

beforeEach(() => {
  vi.clearAllMocks();
  m.row = { ...saved };
  m.fetch.mockImplementation(async () =>
    Response.json({ choices: [{ message: { content: "One person." } }] }),
  );
  vi.stubGlobal("fetch", m.fetch);
});

describe("POST /api/ai/summary: the switch when the rows would leave", () => {
  it("sends to the saved address, audited before it does", async () => {
    let auditedFirst = false;
    m.fetch.mockImplementation(async () => {
      auditedFirst = m.audit.mock.calls.length === 1;
      return Response.json({ choices: [{ message: { content: "One." } }] });
    });
    runsWhile({});
    expect((await ask()).status).toBe(200);
    expect(m.fetch.mock.calls[0][0]).toBe(
      "http://old.test/v1/chat/completions",
    );
    expect(auditedFirst).toBe(true);
    expect(m.audit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["turned off", { allowSummaries: false }],
    [
      "moved to another address, which turns it off",
      { baseUrl: "http://new.test/v1", allowSummaries: false },
    ],
  ])("sends nothing when it is %s while the query runs", async (_, change) => {
    runsWhile(change);
    const res = await ask();
    expect(res.status).toBe(403);
    expect((await res.json()).error.details).toEqual({
      reason: "summaries_off",
    });
    expect(m.fetch).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("writes no audit row when the saved key cannot be read, since nothing leaves", async () => {
    runsWhile({ credentialsEncrypted: "not:a:key" });
    expect((await ask()).status).toBe(502);
    expect(m.fetch).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});
