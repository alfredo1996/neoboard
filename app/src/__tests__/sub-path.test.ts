import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { NextRequest } from "next/server";

/**
 * #2691 — NeoBoard under a sub-path (`BASE_PATH` at build time). Next prefixes
 * what it builds itself; this pins what the app prefixes, both ways.
 */

const seen = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@/lib/auth/config", () => {
  const record = (req: { url: string }) => {
    seen.urls.push(req.url);
    return new Response();
  };
  return { GET: record, POST: record };
});

const session = vi.hoisted(() => ({ basePath: "" as string | undefined }));
vi.mock("next-auth/react", () => ({
  SessionProvider: (props: { basePath?: string }) => {
    session.basePath = props.basePath;
    return null;
  },
}));
vi.mock("@neoboard/components", () => ({
  Toaster: () => null,
  TooltipProvider: () => null,
}));

/** Imports a module as a build with this `BASE_PATH` would evaluate it. */
async function built<T>(base: string, load: () => Promise<T>): Promise<T> {
  vi.resetModules();
  vi.stubEnv("BASE_PATH", base);
  vi.stubEnv("NEXT_PUBLIC_BASE_PATH", base);
  return load();
}

beforeEach(() => {
  seen.urls.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("withBase", () => {
  it.each([
    ["/reports", "/api/x", "/reports/api/x"],
    ["/reports", "/", "/reports"],
    ["", "/api/x", "/api/x"],
    ["", "/", "/"],
  ])("built for %j, %s is %s", async (base, path, expected) => {
    const { withBase } = await built(base, () => import("@/lib/base-path"));
    expect(withBase(path)).toBe(expected);
  });
});

describe("browser fetch", () => {
  async function fetched(base: string, input: string) {
    const original = vi.fn();
    vi.stubGlobal("window", { fetch: original });
    await built(base, () => import("@/instrumentation-client"));
    await window.fetch(input, { method: "POST" });
    expect(original).toHaveBeenCalledWith(expect.anything(), {
      method: "POST",
    });
    return {
      asked: original.mock.calls[0][0],
      patched: window.fetch !== original,
    };
  }

  it.each([
    ["/api/query", "/reports/api/query"],
    ["/reports/api/auth/session", "/reports/api/auth/session"],
    ["https://unpkg.com/api/x", "https://unpkg.com/api/x"],
    ["//other.host/api/x", "//other.host/api/x"],
  ])("under /reports, %s asks %s", async (input, expected) => {
    expect((await fetched("/reports", input)).asked).toBe(expected);
  });

  it("is left alone on a build at the root", async () => {
    expect(await fetched("", "/api/query")).toEqual({
      asked: "/api/query",
      patched: false,
    });
  });
});

describe("Auth.js route", () => {
  it.each([
    ["/reports", "http://h/reports/api/auth/providers?a=1"],
    ["", "http://h/api/auth/providers?a=1"],
  ])("built for %j, Auth.js is asked %s", async (base, expected) => {
    const route = await built(
      base,
      () => import("@/app/api/auth/[...nextauth]/route"),
    );
    // Next strips basePath before a route handler sees the request.
    const req = () => new NextRequest("http://h/api/auth/providers?a=1");
    await route.GET(req());
    await route.POST(req());
    expect(seen.urls).toEqual([expected, expected]);
  });
});

describe("session client", () => {
  it.each([
    ["/reports", "/reports/api/auth"],
    ["", undefined],
  ])("built for %j, asks Auth.js at %s", async (base, expected) => {
    const { Providers } = await built(
      base,
      () => import("@/components/providers"),
    );
    renderToString(createElement(Providers, null, null));
    expect(session.basePath).toBe(expected);
  });
});

describe("addresses Next does not prefix", () => {
  it.each(["/reports", ""])("API docs and spec, built for %j", async (base) => {
    const docs = await built(base, () => import("@/app/api/docs/route"));
    expect(await docs.GET().text()).toContain(
      `url: "${base}/api/openapi.json"`,
    );
    const spec = await built(base, () => import("@/lib/api/openapi-spec"));
    expect(spec.default.servers[0].url).toBe(base);
  });

  it.each(["/reports", ""])(
    "icons and manifest, built for %j",
    async (base) => {
      const { metadata } = await built(base, () => import("@/app/layout"));
      expect(metadata.icons).toEqual({
        icon: `${base}/logo.svg`,
        apple: `${base}/logo.svg`,
      });
      expect(metadata.manifest).toBe(`${base}/site.webmanifest`);
      expect(metadata.openGraph?.images).toEqual([
        { url: `${base}/og-image.svg`, width: 1200, height: 630 },
      ]);
      expect(metadata.twitter?.images).toEqual([`${base}/og-image.svg`]);
    },
  );

  it("the manifest names its icon relative to itself", () => {
    const manifest = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../public/site.webmanifest"),
        "utf8",
      ),
    );
    expect(manifest.icons[0].src).toBe("logo.svg");
  });

  it.each(["/reports", ""])("next.config, built for %j", async (base) => {
    const { default: config } = await built(
      base,
      () => import("../../next.config"),
    );
    expect(config.basePath).toBe(base || undefined);
    expect(config.env).toEqual({ NEXT_PUBLIC_BASE_PATH: base });
  });
});
