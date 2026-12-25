import { describe, it, expect, vi, beforeEach } from "vitest";
import { nextResponseMockFactory } from "@/__tests__/helpers/next-mocks";

const getSsoLoginOptions = vi.fn();

vi.mock("@/lib/auth/sso/policy", () => ({ getSsoLoginOptions }));
vi.mock("next/server", () => nextResponseMockFactory());

// Public, no auth required: the list and the flag come from the same function
// the login page reads (#2690).
describe("GET /api/auth/sso-providers", () => {
  beforeEach(() => vi.clearAllMocks());

  it("serves the sign-in ids and names and the enforce flag", async () => {
    // Public route: there is no session, so the tenant comes from the
    // deployment env, never from the request (#1607).
    vi.stubEnv("TENANT_ID", "tenant-x");
    const providers = [{ id: "sso-env-oidc", name: "SSO" }];
    getSsoLoginOptions.mockResolvedValue({ providers, enforceSso: true });
    const { GET } = await import("../route");

    const res = await GET(new Request("http://localhost/api/auth"));

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual(providers);
    expect(body.meta.enforceSso).toBe(true);
    expect(getSsoLoginOptions).toHaveBeenCalledWith("tenant-x");
    vi.unstubAllEnvs();
  });
});
