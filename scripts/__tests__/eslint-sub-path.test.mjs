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
    'export const A = ({ c }: { c: boolean }) => <a href={c ? "/a" : "https://x"}>u</a>;',
    'export const A = ({ c }: { c: boolean }) => <a href={c ? "#t" : `/b`}>u</a>;',
    'export const A = ({ id }: { id: string }) => <a href={"/m#" + id}>m</a>;',
    'export const A = ({ id }: { id: string }) => <a href={"/m/" + id + "/e"}>m</a>;',
    'export const A = () => <img alt="" src="/logo.svg" />;',
    'export const A = () => <iframe title="d" src={"/api/docs"} />;',
    'declare const Image: (p: { src: string }) => null;\nexport const A = () => <Image src="/logo.svg" />;',
    'export const A = () => <form action="/api/x" />;',
    'open("/x");',
    'globalThis.open("/x");',
    'window.location = "/x";',
    'location = "/x";',
    'export const o = (c: boolean) => window.open(c ? "/a" : "https://x");',
    'navigator.sendBeacon("/api/x");',
    'export const w = new Worker("/w.js");',
    'export const w = new SharedWorker("/w.js");',
    'export const r = new Request("/api/x");',
    'declare const xhr: XMLHttpRequest;\nxhr.open("GET", "/api/x");',
    'export const f = () => fetch("/logo.svg");',
    'export const f = () => fetch(new URL("/api/x", location.href));',
    'declare const NextResponse: { redirect: (u: URL) => void };\nexport const f = (o: string) => NextResponse.redirect(new URL("/login", o));',
    'export const f = (req: Request) => fetch(new URL("/api/x", req.url));',
    'declare const NextResponse: { redirect: (u: URL) => void };\nexport const f = (request: { nextUrl: URL }) => NextResponse.redirect(new URL("/login", request.nextUrl));',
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
    "export const f = (id: string) => fetch(`/api/query/${id}`);",
    'export const f = () => fetch("https://example.com/logo.svg");',
    'export const A = ({ c }: { c: boolean }) => <a href={c ? "#a" : "https://x"}>u</a>;',
    'export const A = ({ base }: { base: string }) => <a href={base + "/a"}>u</a>;',
    'declare const withBase: (p: string) => string;\nexport const A = () => <img alt="" src={withBase("/logo.svg")} />;',
    'export const A = () => <img alt="" src="data:image/png;base64,AA==" />;',
    'declare const Link: (p: { href: string }) => null;\nexport const A = ({ id }: { id: string }) => <Link href={"/m#" + id} />;',
    'declare const router: { push: (u: string) => void };\nexport const g = (c: boolean) => router.push(c ? "/a" : "/b");',
    'export const u = new URL("/x", "https://n.invalid");',
    'export const f = () => fetch(new URL("/v1/items", "https://api.example.com"));',
    'declare const NextResponse: { redirect: (u: URL) => void };\nexport const f = () => NextResponse.redirect(new URL("/login", "http://idp.example.com"));',
    'export const f = () => fetch(new URL("/v1/items", "HTTPS://api.example.com"));',
    'export const q = (db: { open: (n: string) => void }) => db.open("/tmp/x");',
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
