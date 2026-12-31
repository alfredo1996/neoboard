import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it, vi } from "vitest";
import { audited } from "@/lib/mcp/tools";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/audit/audit", () => ({ auditRequest: vi.fn() }));

describe("audited — a failed statement (#2862)", () => {
  it("tells the agent nothing of it", async () => {
    const result = await audited(
      new Request("http://localhost/api/mcp"),
      { userId: "u1", tenantId: "t1", role: "creator", canWrite: true },
      "list_dashboards",
      undefined,
      () =>
        Promise.reject(
          new DrizzleQueryError(
            "select $1",
            ["planted.zq9@example.test"],
            new Error("zq cause"),
          ),
        ),
    );
    expect(result).toEqual({
      isError: true,
      content: [{ type: "text", text: "Tool call failed" }],
    });
  });
});
