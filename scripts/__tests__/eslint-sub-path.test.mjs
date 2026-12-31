import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";

/**
 * #2691 — under a sub-path, Next prefixes `<Link>`, the router and
 * `redirect()`, and the app's `fetch` patch covers `/api/` calls. A plain link
 * or a browser address written by hand leaves the sub-path, so ESLint refuses
 * it in app/src; `withBase()` is the way through.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url)).replace(
  /\/$/,
  "",
);
const eslint = new ESLint({ cwd: ROOT });

async function refused(code, filePath = "app/src/components/probe.tsx") {
  const [res] = await eslint.lintText(code, {
    filePath: `${ROOT}/${filePath}`,
  });
  return res.messages.filter((m) => m.ruleId === "no-restricted-syntax").length;
}

describe("plain addresses cannot leave the sub-path (#2691)", () => {
  it.each([
    'export const A = () => <a href="/users">u</a>;',
    'export const A = () => <a href={"/users"}>u</a>;',
    "export const A = ({ id }: { id: string }) => <a href={`/model#${id}`}>m</a>;",
    'window.open("/api/docs");',
    "export const o = (id: string) => window.open(`/${id}`);",
    'window.location.href = "/login";',
    'location.href = "/login";',
    'window.location.assign("/login");',
    'location.replace("/login");',
    'export const s = new EventSource("/api/x");',
    'declare const signOut: (o: object) => void;\nsignOut({ callbackUrl: "/login" });',
    'declare const signIn: (p: string, o: object) => void;\nsignIn("x", { redirectTo: "/a" });',
    'declare const ListRow: (p: { href: string }) => null;\nexport const A = () => <ListRow href="/a" />;',
    'declare const PageHeader: (p: { breadcrumb: object[] }) => null;\nexport const A = () => <PageHeader breadcrumb={[{ label: "D", href: "/" }]} />;',
  ])("refuses %s", async (code) => {
    expect(await refused(code)).toBe(1);
  });

  it.each([
    'declare const withBase: (p: string) => string;\nexport const A = () => <a href={withBase("/users")}>u</a>;',
    'export const A = () => <a href="https://example.com/a">e</a>;',
    'export const A = () => <a href="//example.com/a">e</a>;',
    'export const A = () => <a href="#top">t</a>;',
    'declare const Link: (p: { href: string }) => null;\nexport const A = () => <Link href="/users" />;',
    'declare const router: { replace: (u: string) => void };\nrouter.replace("/users");',
    'export const r = "/a-b".replace("/a", "/b");',
    'export const f = () => fetch("/api/query");',
  ])("allows %s", async (code) => {
    expect(await refused(code)).toBe(0);
  });

  it("leaves component/ alone: it is handed its addresses", async () => {
    expect(
      await refused(
        'export const A = () => <a href="/x">x</a>;',
        "component/src/charts/probe.tsx",
      ),
    ).toBe(0);
  });
});
