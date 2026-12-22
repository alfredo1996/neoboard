import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../commands/setup.js", () => ({
  runSetup: vi.fn(),
}));

vi.mock("../../commands/db/seed.js", () => ({
  runDbSeed: vi.fn(),
}));

vi.mock("../../commands/doctor.js", () => ({
  checkCredentialDecryption: vi.fn(async () => ({
    name: "Credential decryption",
    status: "ok",
    message: "stored credentials decrypt",
  })),
  printResults: vi.fn(() => false),
}));

vi.mock("../../lib/output.js", () => ({
  success: vi.fn(),
  banner: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  createSpinner: vi.fn(() => ({
    start: vi.fn(),
    succeed: vi.fn(),
    fail: vi.fn(),
  })),
}));

vi.mock("../../lib/exec.js", () => ({
  run: vi.fn(),
}));

vi.mock("../../lib/prompt.js", () => ({
  confirm: vi.fn(),
}));

vi.mock("../../lib/config.js", () => ({
  assertCheckout: vi.fn(),
  paths: { root: "/repo" },
  getMode: vi.fn(() => "local"),
  readProjectConfig: vi.fn(() => ({ ports: { app: 3000 } })),
}));

// runDemoSeed / runDemoReset delegate env construction to buildSeedEnv; its
// content logic is unit-tested in docker-env.test.ts. Here we assert delegation.
vi.mock("../../lib/docker-env.js", () => ({
  buildSeedEnv: vi.fn(() => ({ SEED_ENV: "from-buildSeedEnv" })),
}));

vi.mock("../../lib/showcases.js", () => ({
  loadShowcases: vi.fn(async () => ({
    SHOWCASES: [
      {
        key: "chart-gallery",
        label: "Chart Gallery",
        description: "17 pages",
        jsonPath: "/repo/scripts/demo/chart-gallery.json",
      },
      {
        key: "click-actions",
        label: "Click Actions",
        description: "3 pages",
        jsonPath: "/repo/scripts/demo/click-actions.json",
      },
    ],
    SHOWCASE_KEYS: new Set(["chart-gallery", "click-actions"]),
    parseOnlyFlag: (raw: string | undefined): string[] | undefined => {
      if (!raw) return undefined;
      const keys = raw
        .split(",")
        .map((k: string) => k.trim())
        .filter(Boolean);
      const valid = new Set(["chart-gallery", "click-actions"]);
      const invalid = keys.filter((k: string) => !valid.has(k));
      if (invalid.length > 0) {
        throw new Error(`Unknown showcase key(s): ${invalid.join(", ")}`);
      }
      return keys;
    },
  })),
}));

import { runSetup } from "../../commands/setup.js";
import { runDbSeed } from "../../commands/db/seed.js";
import {
  checkCredentialDecryption,
  printResults,
} from "../../commands/doctor.js";
import { assertCheckout, getMode } from "../../lib/config.js";
import { banner, error as logError, info } from "../../lib/output.js";
import { run as execRun } from "../../lib/exec.js";
import { confirm } from "../../lib/prompt.js";
import { loadShowcases } from "../../lib/showcases.js";
import { buildSeedEnv } from "../../lib/docker-env.js";
import {
  runDemo,
  runDemoSeed,
  runDemoList,
  runDemoReset,
} from "../../commands/demo.js";

const mockRunSetup = vi.mocked(runSetup);
const mockRunDbSeed = vi.mocked(runDbSeed);
const mockExecRun = vi.mocked(execRun);
const mockConfirm = vi.mocked(confirm);
const mockLogError = vi.mocked(logError);
const mockInfo = vi.mocked(info);
const mockBuildSeedEnv = vi.mocked(buildSeedEnv);

beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = 0;
  mockRunSetup.mockResolvedValue(true);
  mockRunDbSeed.mockResolvedValue({ owner: null, accounts: [] });
  vi.mocked(printResults).mockReset().mockReturnValue(false);
  vi.mocked(getMode).mockReturnValue("local");
});

describe("checkout-only demo commands (#2762)", () => {
  it.each([
    ["demo seed", () => runDemoSeed()],
    ["demo list", () => runDemoList()],
    ["demo reset", () => runDemoReset({ force: true })],
  ])("%s stops at assertCheckout before reading the checkout", async (name, call) => {
    vi.mocked(assertCheckout).mockImplementationOnce(() => {
      throw new Error("needs a checkout");
    });
    await expect(call()).rejects.toThrow("needs a checkout");
    expect(assertCheckout).toHaveBeenCalledWith(name);
    expect(loadShowcases).not.toHaveBeenCalled();
    expect(mockExecRun).not.toHaveBeenCalled();
  });
});

describe("runDemo", () => {
  it("calls setup then seed", async () => {
    await runDemo();
    expect(mockRunSetup).toHaveBeenCalledBefore(mockRunDbSeed);
  });

  it("passes mode and full=true to setup", async () => {
    await runDemo({ mode: "local" });
    expect(mockRunSetup).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "local", full: true }),
    );
  });

  it("tells setup it seeds its own users, so the ready box skips the signup guidance (#2057)", async () => {
    // The demo seeds admin@, creator@ and reader@ right after the stack is
    // up. A "create your admin account" line, or the bootstrap token, sends
    // the user to a setup page that is gone by the time they open it.
    await runDemo();
    expect(mockRunSetup).toHaveBeenCalledWith(
      expect.objectContaining({ seedsUsers: true }),
    );
  });

  it("seeds both neo4j and demo data", async () => {
    await runDemo();
    // No dockerNetwork flag — docker vs local is derived inside the seed
    // path via getMode (#1039).
    expect(mockRunDbSeed).toHaveBeenCalledWith({
      neo4j: true,
      demo: true,
    });
  });

  it("banner prints a login only when created or confirmed, and names the owner (#1863)", async () => {
    mockRunDbSeed.mockResolvedValue({
      owner: "boss@example.com",
      accounts: [
        { role: "admin", email: "admin@neoboard.local", status: "default" },
        { role: "creator", email: "creator@neoboard.local", status: "changed" },
        { role: "reader", email: "reader@neoboard.local", status: "created" },
      ],
    });
    await runDemo();
    const lines = vi.mocked(banner).mock.calls[0][0].join("\n");
    expect(lines).toContain("admin@neoboard.local / admin123");
    expect(lines).toContain("reader@neoboard.local / reader123");
    expect(lines).toContain("creator@neoboard.local (password changed since");
    expect(lines).not.toContain("creator123");
    expect(lines).toContain("showcases belong to boss@example.com");
  });

  // #2057: start leaves this check to demo. The seed re-encrypts the demo
  // connections with the current key, so a re-run on stale volumes under a
  // regenerated docker/.env is repaired rather than refused.
  it("checks credential decryption after the seed, not before it", async () => {
    await runDemo();
    expect(vi.mocked(checkCredentialDecryption)).toHaveBeenCalledAfter(
      mockRunDbSeed,
    );
  });

  it("stops before the credentials box when the key still does not decrypt, naming a fresh demo", async () => {
    vi.mocked(getMode).mockReturnValue("docker");
    vi.mocked(printResults).mockReturnValue(true);
    await runDemo();
    expect(banner).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(mockInfo).toHaveBeenCalledWith(
      expect.stringContaining("neoboard stop --volumes"),
    );
  });

  it("reports a mismatch and carries on in local mode, as start does", async () => {
    vi.mocked(printResults).mockReturnValue(true);
    await runDemo();
    expect(banner).toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it("aborts without seeding or credentials banner when setup fails", async () => {
    mockRunSetup.mockResolvedValue(false);
    await runDemo();
    expect(mockRunDbSeed).not.toHaveBeenCalled();
    expect(banner).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});

describe("runDemoSeed", () => {
  it("invokes seed-demo.mjs with no --only when no filter given", async () => {
    await runDemoSeed();
    expect(mockExecRun).toHaveBeenCalledWith(
      expect.stringMatching(/node ".*seed-demo\.mjs"$/),
      expect.any(Object),
    );
  });

  it("passes --only flag through to the seed script", async () => {
    await runDemoSeed({ only: "chart-gallery" });
    expect(mockExecRun).toHaveBeenCalledWith(
      expect.stringContaining("--only=chart-gallery"),
      expect.any(Object),
    );
  });

  it("supports multiple keys in --only", async () => {
    await runDemoSeed({ only: "chart-gallery,click-actions" });
    expect(mockExecRun).toHaveBeenCalledWith(
      expect.stringContaining("--only=chart-gallery,click-actions"),
      expect.any(Object),
    );
  });

  it("rejects unknown showcase keys with a helpful message", async () => {
    await runDemoSeed({ only: "bogus" });
    expect(mockLogError).toHaveBeenCalledWith(
      expect.stringContaining("Unknown showcase key"),
    );
    expect(process.exitCode).toBe(1);
    expect(mockExecRun).not.toHaveBeenCalled();
  });
});

describe("runDemoList", () => {
  it("prints every showcase key", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDemoList();
    const output = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(output).toContain("chart-gallery");
    expect(output).toContain("click-actions");
    logSpy.mockRestore();
  });

  it("prints usage hints", async () => {
    await runDemoList();
    const infoCalls = mockInfo.mock.calls.map((c) => String(c[0])).join("\n");
    expect(infoCalls).toContain("neoboard demo seed");
  });
});

describe("runDemoReset", () => {
  it("prompts for confirmation when --force is not set", async () => {
    mockConfirm.mockResolvedValueOnce(false);
    await runDemoReset();
    expect(mockConfirm).toHaveBeenCalled();
    expect(mockExecRun).not.toHaveBeenCalled();
  });

  it("aborts when the user declines", async () => {
    mockConfirm.mockResolvedValueOnce(false);
    await runDemoReset();
    expect(mockExecRun).not.toHaveBeenCalled();
  });

  it("runs seed script with --reset when --force is set", async () => {
    await runDemoReset({ force: true });
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockExecRun).toHaveBeenCalledWith(
      expect.stringContaining("--reset"),
      expect.any(Object),
    );
  });

  it("runs seed script with --reset after user confirms", async () => {
    mockConfirm.mockResolvedValueOnce(true);
    await runDemoReset();
    expect(mockExecRun).toHaveBeenCalledWith(
      expect.stringContaining("--reset"),
      expect.any(Object),
    );
  });

  it("propagates errors from the seed script", async () => {
    mockExecRun.mockImplementationOnce(() => {
      throw new Error("script crashed");
    });
    await expect(runDemoReset({ force: true })).rejects.toThrow(
      "script crashed",
    );
  });
});

describe("buildSeedEnv (via runDemoSeed)", () => {
  it("seeds with the environment from buildSeedEnv so the encryption key is threaded (#1039)", async () => {
    await runDemoSeed();
    expect(mockBuildSeedEnv).toHaveBeenCalled();
    const callEnv = mockExecRun.mock.calls[0]?.[1]?.env;
    expect(callEnv).toEqual({ SEED_ENV: "from-buildSeedEnv" });
  });
});

describe("runDemoSeed error paths", () => {
  it("propagates errors from the seed script", async () => {
    mockExecRun.mockImplementationOnce(() => {
      throw new Error("seed crashed");
    });
    await expect(runDemoSeed()).rejects.toThrow("seed crashed");
  });
});
