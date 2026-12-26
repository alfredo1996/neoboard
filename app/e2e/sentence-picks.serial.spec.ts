import type { Browser, Locator, Page } from "@playwright/test";
import {
  test,
  expect,
  ALICE,
  SEEDED_PG_OPTION,
  createTestDashboard,
  editingCrumb,
  saveDashboard,
  uid,
} from "./fixtures";
import { AuthPage } from "./pages/auth";
import {
  startStubModelServer,
  type StubModelServer,
} from "./stub-model-server";

/**
 * A sentence fills the Build window's picks (#2663). The provider is
 * workspace-wide, so this spec is `.serial` and removes what it saved. The
 * model is a stub server: no real model is called.
 */
test.describe.configure({ mode: "serial" });

let stub: StubModelServer;
test.beforeAll(async () => {
  stub = await startStubModelServer();
});
test.afterAll(async () => {
  await stub.close();
});

const SHOTS = process.env.BUILD_SHOTS_DIR;
const SCHEME = process.env.BUILD_SCHEME === "dark" ? "dark" : "light";
test.use({ colorScheme: SCHEME, viewport: { width: 1440, height: 900 } });

const NO_PROVIDER =
  "No model provider is set for this workspace. An admin sets one in Settings → Model provider.";
const FILLED =
  "Filled from your sentence. Check the picks before you use the query.";
const ALL_ROWS = "It names no number of rows, so up to 1,000 are taken.";
const MARK = "Chosen by the AI, check it.";

const button = (where: Locator, name: string) =>
  where.getByRole("button", { name, exact: true });
const textbox = (where: Locator, name: string) =>
  where.getByRole("textbox", { name, exact: true });
const cell = (where: Locator, name: string) =>
  where.getByRole("cell", { name, exact: true });
const windowOf = (page: Page) =>
  page.getByRole("dialog", { name: "Build a query", exact: true });
const docOf = (dialog: Locator) =>
  dialog
    .locator("[data-testid='codemirror-container']")
    .evaluate((el: HTMLElement) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).__cmView.state.doc.toString(),
    );

/**
 * A new admin on a new dashboard. The limit of 10 sentences a minute is per
 * user and Describe's spec spends Alice's, so a retry here would be refused.
 * Alice, in her own context, saves the provider and makes the user; the
 * dashboard, the provider and the user go afterwards.
 */
async function onDashboard(
  page: Page,
  browser: Browser,
  provider: boolean,
  run: () => Promise<void>,
) {
  const aliceContext = await browser.newContext();
  const alice = aliceContext.request;
  let userId = "";
  try {
    await new AuthPage(await aliceContext.newPage()).login(
      ALICE.email,
      ALICE.password,
    );
    if (provider) {
      const saved = await alice.put("/api/model-provider", {
        data: {
          kind: "openai-compatible",
          baseUrl: stub.baseUrl,
          apiKey: "sk-e2e-picks",
          model: "stub-model",
        },
      });
      expect(saved.ok()).toBe(true);
    }
    const email = `picks-${uid()}@example.com`;
    const password = "password123";
    const user = await alice.post("/api/users", {
      data: { name: "Picks", email, password, role: "admin", canWrite: true },
    });
    expect(user.status()).toBe(201);
    userId = (await user.json()).data.id as string;
    await new AuthPage(page).login(email, password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Picks ${uid()}`,
    );
    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
      await run();
    } finally {
      await cleanup();
    }
  } finally {
    await alice.delete("/api/model-provider");
    if (userId) await alice.delete(`/api/users/${userId}`);
    await aliceContext.close();
  }
}

async function addWidget(page: Page, connection: RegExp, chart?: string) {
  await page
    .getByRole("button", { name: "Add Widget", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Add Widget", exact: true });
  if (chart) {
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: chart, exact: true }).click();
  }
  await dialog
    .getByRole("combobox", { name: "Connection", exact: true })
    .click();
  await page.getByRole("option", { name: connection }).click();
  return dialog;
}

async function say(win: Locator, sentence: string) {
  await textbox(win, "Describe the chart you want").fill(sentence);
  await button(win, "Fill the picks").click();
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${SCHEME}.png` });
};

test("a sentence fills the picks, which are used, saved and reopened with the same rows", async ({
  page,
  browser,
}) => {
  await onDashboard(page, browser, true, async () => {
    const title = `Older ${uid()}`;
    const dialog = await addWidget(page, /Movies Graph/, "Data Table");
    await dialog.getByLabel("Widget Title").fill(title);
    await button(dialog, "Build…").click();
    const win = windowOf(page);
    await say(win, "Movies released before 1990, with their title and year");

    await expect(
      win.getByText(`${FILLED} ${ALL_ROWS}`, { exact: true }),
    ).toBeVisible();
    await expect(textbox(win, "Rows")).toHaveValue("1000");
    await expect(textbox(win, "Filter 1 value")).toHaveValue("1990");
    await expect(
      win.getByRole("combobox", { name: "Field 1", exact: true }),
    ).toHaveText("Movie · title");
    const preview = win.getByTestId("build-preview");
    await expect(preview).toContainText("1–3 of 3", { timeout: 20_000 });
    await expect(cell(preview, "Top Gun")).toBeVisible();
    // The sentence says 1990, so the value is not the AI's to check.
    await expect(win.getByText(MARK)).toHaveCount(0);
    await shot(page, "sentence-filled");

    await button(win, "Use this query").click();
    await expect.poll(() => docOf(dialog)).toContain("< 1990");
    await button(dialog, "Add Widget").click();
    await expect(dialog).toBeHidden();
    await saveDashboard(page);

    await page.reload();
    await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
    const card = page.locator("[data-widget-id]").filter({ hasText: title });
    await expect(card).toContainText("3 rows", { timeout: 20_000 });
    await card.hover();
    await button(card, "Widget actions").click();
    await page
      .getByRole("menuitem", { name: "Edit Widget", exact: true })
      .click();
    const edit = page.getByRole("dialog", { name: "Edit Widget", exact: true });
    await button(edit, "Build…").click();
    const again = windowOf(page);
    await expect(textbox(again, "Rows")).toHaveValue("1000");
    await expect(again.getByTestId("build-preview")).toContainText("1–3 of 3", {
      timeout: 20_000,
    });
    await expect(
      cell(again.getByTestId("build-preview"), "Top Gun"),
    ).toBeVisible();

    const audit = await page.request.get(
      "/api/audit-logs?action=query.generate&limit=1",
    );
    expect((await audit.json()).data[0].details).toMatchObject({
      chartType: "table",
      as: "picks",
    });
  });
});

test("the picks made by hand come back, and a sentence that does not fit is written as a query", async ({
  page,
  browser,
}) => {
  await onDashboard(page, browser, true, async () => {
    const dialog = await addWidget(page, /Movies Graph/);
    await button(dialog, "Build…").click();
    const win = windowOf(page);
    await win
      .getByRole("combobox", { name: "Start entity", exact: true })
      .click();
    await page.getByRole("option", { name: "Person", exact: true }).click();
    await textbox(win, "Rows").fill("7");

    await say(win, "Movies per release year");
    await expect(textbox(win, "Rows")).toHaveValue("1000");
    await expect(
      win.getByRole("combobox", { name: "Group by", exact: true }),
    ).toHaveText("Movie · released");
    await shot(page, "sentence-undo");
    await button(win, "Bring back my picks").click();
    await expect(textbox(win, "Rows")).toHaveValue("7");
    await expect(
      win
        .getByRole("list", { name: "Path", exact: true })
        .getByRole("listitem"),
    ).toHaveText(["Path", "Person"]);

    // A quoted part with no space to break at stays inside the window. The
    // answer is made here: it spends none of the minute's sentences.
    const long = "x".repeat(300);
    await page.route("**/api/ai/fill-picks", (route) =>
      route.fulfill({
        json: {
          data: { misfit: { part: long, reason: "absent" } },
          error: null,
          meta: null,
        },
      }),
    );
    await say(win, long);
    await expect(win.getByRole("alert")).toContainText(long);
    expect(
      await win.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(0);
    await page.unroute("**/api/ai/fill-picks");

    await say(win, "Movies not yet reviewed");
    await expect(win.getByRole("alert")).toContainText(
      "Build can’t do this part: “not yet reviewed”. Build can’t look for what is missing. Nothing was changed.",
    );
    await expect(textbox(win, "Rows")).toHaveValue("7");
    await shot(page, "sentence-misfit");
    await button(win, "Write it as a query").click();
    await expect(win).toBeHidden();
    await expect.poll(() => docOf(dialog)).toContain("m.released AS year");
  });
});

test("a value the sentence does not say is marked, until it is edited", async ({
  page,
  browser,
}) => {
  await onDashboard(page, browser, true, async () => {
    const dialog = await addWidget(page, SEEDED_PG_OPTION, "Data Table");
    await button(dialog, "Build…").click();
    const win = windowOf(page);
    await say(win, "Who directed Top Gun");

    const code = textbox(win, "Filter 2 value");
    // The sentence says "directed"; the stored code is compared with capitals.
    await expect(code).toHaveValue("DIRECTED");
    await expect(code).toHaveAccessibleDescription(MARK);
    // "Top Gun" is in the sentence: one mark, under the other filter.
    await expect(win.getByText(MARK)).toHaveCount(1);
    await expect(
      cell(win.getByTestId("build-preview"), "Tony Scott"),
    ).toBeVisible({ timeout: 20_000 });
    await shot(page, "sentence-guessed");

    // On a narrow window the map's card grows around its lists (F12).
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 1024, height: 768 });
    const card = win.getByTestId("build-map").locator("..");
    await expect
      .poll(async () => {
        const around = (await card.boundingBox())!;
        const last = (await button(win, "Clear").boundingBox())!;
        return around.y + around.height - (last.y + last.height);
      })
      .toBeGreaterThanOrEqual(0);
    await page.setViewportSize(size);

    // An answer that lands while the cursor is in a pick field takes the field
    // away: the focus goes to the sentence, not to the dialog.
    let land = () => {};
    const held = new Promise<void>((done) => (land = done));
    await page.route("**/api/ai/fill-picks", async (route) => {
      await held;
      await route.continue();
    });
    await say(win, "Who directed Top Gun");
    await code.focus();
    await expect(code).toBeFocused();
    land();
    await expect(win.getByText(FILLED, { exact: false })).toBeVisible();
    await expect(textbox(win, "Describe the chart you want")).toBeFocused();
    await page.unroute("**/api/ai/fill-picks");

    await code.fill("ACTED_IN");
    await expect(
      cell(win.getByTestId("build-preview"), "Tom Cruise"),
    ).toBeVisible({ timeout: 20_000 });
    await expect(code).toHaveAccessibleDescription("");
    await expect(win.getByText(MARK)).toHaveCount(0);
  });
});

test("with no provider the Build window has no sentence row", async ({
  page,
  browser,
}) => {
  await onDashboard(page, browser, false, async () => {
    const dialog = await addWidget(page, /Movies Graph/);
    // The editor has had its answer: there is none.
    await expect(dialog.getByText(NO_PROVIDER, { exact: true })).toBeVisible();
    await button(dialog, "Build…").click();
    const win = windowOf(page);
    await expect(
      win.getByRole("combobox", { name: "Start entity", exact: true }),
    ).toBeVisible();
    await expect(win.getByTestId("build-sentence")).toHaveCount(0);
  });
});
