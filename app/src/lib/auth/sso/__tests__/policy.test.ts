import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  makeSelectChain,
  sqlColumns,
  sqlValues,
} from "@/__tests__/helpers/drizzle-mocks";
import {
  getSsoLoginOptions,
  isBreakGlassEmail,
  isSsoEnforced,
} from "../policy";

const { select, providers } = vi.hoisted(() => ({
  select: vi.fn(),
  providers: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { select } }));
vi.mock("../provider-cache", () => ({ getCachedSsoProviders: providers }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEOBOARD_EDITION", "enterprise");
  vi.stubEnv("OIDC_ENFORCE_SSO", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("isSsoEnforced", () => {
  it.each([
    ["community, env and switch on", "", "true", [{ id: "p" }], false],
    ["the env variable", "enterprise", "true", [], true],
    ["a provider's switch", "enterprise", "", [{ id: "p" }], true],
    ["neither", "enterprise", "", [], false],
  ])("%s", async (_, edition, env, rows, expected) => {
    vi.stubEnv("NEOBOARD_EDITION", edition);
    vi.stubEnv("OIDC_ENFORCE_SSO", env);
    select.mockReturnValue(makeSelectChain(rows));

    expect(await isSsoEnforced("t1")).toBe(expected);
  });

  it("asks for an enabled, enforcing provider of this tenant", async () => {
    const chain = makeSelectChain([]);
    select.mockReturnValue(chain);

    await isSsoEnforced("t1");

    const [expr] = chain.calls.where[0];
    expect(sqlColumns(expr)).toEqual(
      expect.arrayContaining(["tenant_id", "enabled", "enforce_sso"]),
    );
    expect(sqlValues(expr)).toEqual(expect.arrayContaining(["t1", true]));
  });

  it("fails closed when the providers cannot be read", async () => {
    select.mockImplementation(() => {
      throw new Error("db down");
    });

    expect(await isSsoEnforced("t1")).toBe(true);
  });
});

describe("isBreakGlassEmail", () => {
  it.each([
    [" Admin@Example.com ", "admin@example.com", true],
    ["admin@example.com", "other@example.com", false],
    [undefined, "admin@example.com", false],
    ["", "", false],
  ])("BOOTSTRAP_ADMIN_EMAIL=%j, %j -> %j", (env, email, expected) => {
    vi.stubEnv("BOOTSTRAP_ADMIN_EMAIL", env);
    expect(isBreakGlassEmail(email)).toBe(expected);
  });
});

describe("getSsoLoginOptions", () => {
  it("lists sign-in ids and names only, in the cache's order", async () => {
    providers.mockResolvedValue([
      { id: "sso-env-oidc", name: "SSO", clientSecret: "s" },
      { id: "sso-abc", name: "Other", clientSecret: "s" },
    ]);
    select.mockReturnValue(makeSelectChain([]));

    expect(await getSsoLoginOptions("t1")).toEqual({
      providers: [
        { id: "sso-env-oidc", name: "SSO" },
        { id: "sso-abc", name: "Other" },
      ],
      enforceSso: false,
    });
  });
});
