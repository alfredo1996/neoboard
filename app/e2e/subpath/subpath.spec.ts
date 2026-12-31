import * as fs from "node:fs";
import { test, expect, ALICE } from "../fixtures";
import { openAccountMenu } from "../pages/sidebar";

/**
 * #2691 — the app built with `BASE_PATH=/reports`, served by `next start` with
 * no gateway in front: anything asked outside the prefix is a leak (and a 404).
 * Run with `npx playwright test --project=subpath`, which builds the app again.
 */
const BASE = "/reports";
const inside = (path: string) => path === BASE || path.startsWith(`${BASE}/`);

test("a sign-in, a dashboard, an export and a sign-out stay under /reports", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const origin = new URL(baseURL!).origin;
  const leaks: string[] = [];
  const failed: string[] = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === origin && !inside(url.pathname))
      leaks.push(url.pathname);
  });
  context.on("response", (response) => {
    if (response.url().startsWith(origin) && response.status() >= 400)
      failed.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  /** Plain links Next does not prefix: none may point outside. */
  const expectLinksInside = async () => {
    // First: a call that left the prefix is why a page would have no links.
    expect(leaks).toEqual([]);
    const hrefs = await page
      .locator('a[href^="/"]')
      .evaluateAll((all) => all.map((a) => a.getAttribute("href")!));
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs.filter((href) => !inside(href.split(/[?#]/)[0]))).toEqual([]);
  };
  const signIn = async () => {
    await page
      .locator('form[data-hydrated="true"]')
      .waitFor({ state: "attached" });
    await page.getByLabel("Email").fill(ALICE.email);
    await page.getByLabel("Password", { exact: true }).fill(ALICE.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  };
  const sessionCookies = async () =>
    (await context.cookies())
      .filter((cookie) => cookie.name.endsWith("authjs.session-token"))
      .map((cookie) => cookie.path);

  // The app's own address, signed out: the proxy has to run for it.
  await page.goto(BASE);
  await expect(page).toHaveURL(`${origin}${BASE}/login?callbackUrl=%2F`);

  // Icons and manifest.
  for (const selector of ['link[rel="icon"]', 'link[rel="manifest"]']) {
    const href = await page.locator(selector).getAttribute("href");
    expect(inside(href!)).toBe(true);
    expect((await page.request.get(href!)).status()).toBe(200);
  }

  // A deep link, then the way back to it.
  await page.goto(`${BASE}/connections`);
  await signIn();
  await expect(page).toHaveURL(`${origin}${BASE}/connections`);
  await expect(
    page.getByRole("heading", { name: "Connections", level: 1, exact: true }),
  ).toBeVisible();
  expect(await sessionCookies()).toEqual([BASE]);
  await expectLinksInside();

  // The list, an export through the app's own fetch, then a dashboard.
  await page.goto(BASE);
  const row = page.getByRole("row").filter({ hasText: "Movie Analytics" });
  await expect(row.getByRole("link")).toHaveAttribute(
    "href",
    `${BASE}/dash-001`,
  );
  await expectLinksInside();
  await row
    .getByRole("button", {
      name: "Dashboard options for Movie Analytics",
      exact: true,
    })
    .click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export", exact: true }).click();
  const exported = JSON.parse(
    fs.readFileSync(await (await download).path(), "utf8"),
  );
  expect(exported.dashboard.name).toBe("Movie Analytics");

  await row.getByRole("link").click();
  await expect(page).toHaveURL(`${origin}${BASE}/dash-001`);
  // Rows from a query: the Details page's table.
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  await expect(page.getByRole("cell").first()).toBeVisible({ timeout: 15_000 });
  await expectLinksInside();

  // API docs and the spec "Try it out" is built from.
  const docs = await page.request.get(`${BASE}/api/docs`);
  expect(await docs.text()).toContain(`url: "${BASE}/api/openapi.json"`);
  const spec = await page.request.get(`${BASE}/api/openapi.json`);
  expect((await spec.json()).servers[0].url).toBe(BASE);

  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(`${origin}${BASE}/login`);
  await expect.poll(sessionCookies).toEqual([]);

  expect(leaks).toEqual([]);
  expect(failed).toEqual([]);
});
