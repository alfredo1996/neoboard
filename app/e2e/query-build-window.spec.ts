import type { Locator, Page } from "@playwright/test";
import {
  test,
  expect,
  ALICE,
  BOB,
  SEEDED_PG_OPTION,
  createTestDashboard,
  editingCrumb,
  putPage,
  saveDashboard,
  typeInEditor,
  uid,
} from "./fixtures";

/**
 * The Build window (#2664): the connection's Model as a graph, three lines and
 * the real chart, then "Use this query". The path is started through the
 * window's labelled lists (what a map click also fills), so the specs do not
 * depend on where the canvas draws a node; the click handlers are unit-tested.
 */
test.describe.configure({ mode: "serial" });

const SELECTOR = {
  id: "w-year",
  chartType: "parameter-select",
  connectionId: "",
  query: "",
  settings: {
    title: "Year",
    chartOptions: { parameterName: "year", parameterType: "text" },
  },
};

const BAR_TITLE = "Build bar chart";

let cleanup: (() => Promise<void>) | undefined;
test.afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function open(page: Page, withSelector = false) {
  const made = await createTestDashboard(page.request, `Build ${uid()}`);
  // Asserted, and made as whoever is signed in: the fixture's own delete
  // ignores a refusal and the dashboard then outlives the run (#2664).
  cleanup = async () => {
    const res = await page.request.delete(`/api/dashboards/${made.id}`);
    expect(res.ok()).toBeTruthy();
  };
  if (withSelector) {
    await putPage(
      page.request,
      made.id,
      [SELECTOR],
      [{ i: "w-year", x: 0, y: 0, w: 4, h: 2 }],
    );
  }
  await page.goto(`/${made.id}/edit`);
  await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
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

const windowOf = (page: Page) =>
  page.getByRole("dialog", { name: "Build a query", exact: true });

async function pick(page: Page, win: Locator, list: string, option: string) {
  await win.getByRole("combobox", { name: list, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

const docOf = (dialog: Locator) =>
  dialog
    .locator("[data-testid='codemirror-container']")
    .evaluate((el: HTMLElement) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).__cmView.state.doc.toString(),
    );

// The editor's text lands a beat after a click: read it until it settles.
const docHas = (dialog: Locator, text: string) =>
  expect.poll(() => docOf(dialog), { timeout: 10_000 }).toContain(text);

const boxOf = async (where: Locator) => (await where.boundingBox())!;
const midY = (box: { y: number; height: number }) => box.y + box.height / 2;

const button = (where: Locator, name: string) =>
  where.getByRole("button", { name, exact: true });

async function followActedIn(page: Page) {
  const win = windowOf(page);
  await pick(page, win, "Start entity", "Movie");
  await pick(page, win, "Then follow", "← ACTED_IN ← Person");
  await button(win, "+ Follow").click();
  return win;
}

const SHOTS = process.env.BUILD_SHOTS_DIR;
const SCHEME = process.env.BUILD_SCHEME === "dark" ? "dark" : "light";
// BUILD_WIDTH=820 looks at the tablet floor.
const WIDTH = Number(process.env.BUILD_WIDTH ?? 1440);
test.use({
  colorScheme: SCHEME,
  viewport: { width: WIDTH, height: WIDTH < 1000 ? 1100 : 900 },
});

test("graph demo: a bar chart and a graph are built, saved, reopened and changed", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  await open(page, true);

  // A bar chart: Count of Movie by Person · name, Movie ← ACTED_IN ← Person.
  const dialog = await addWidget(page, /Movies Graph/);
  await dialog.getByLabel("Widget Title").fill(BAR_TITLE);
  await expect(button(dialog, "Build…")).toBeEnabled();
  await button(dialog, "Build…").click();
  const win = await followActedIn(page);
  await expect(
    win.getByRole("list", { name: "Path", exact: true }).getByRole("listitem"),
  ).toHaveText(["Path", "Movie", "ACTED_IN", "Person"]);
  await expect(
    win.getByRole("combobox", { name: "Group by", exact: true }),
  ).toHaveText("Person · name");
  await expect(
    win.getByTestId("build-preview").locator("canvas").first(),
  ).toBeVisible({ timeout: 20_000 });

  // A filter offers the dashboard's selector, and says why.
  await button(win, "+ Add a filter").click();
  await pick(page, win, "Filter 1 field", "Movie · released");
  // Unfinished: the query cannot be used yet.
  await expect(button(win, "Use this query")).toBeDisabled();
  await button(win, "Filter 1: follow a selector").click();
  await expect(
    win.getByText(
      "Movie · released holds numbers, so only selectors that send one number are offered: Year. Until you choose one, the chart ignores this filter.",
      { exact: true },
    ),
  ).toBeVisible();
  await pick(page, win, "Filter 1 selector", "Selector: Year");
  await expect(win.getByTestId("build-waiting-params")).toHaveText(
    "Waiting for parameters…",
  );
  // The remove button stays beside its selector, never alone on a line (#2784).
  const selector = await boxOf(
    win.getByRole("combobox", { name: "Filter 1 selector", exact: true }),
  );
  const remove = await boxOf(button(win, "Remove filter 1"));
  expect(Math.abs(midY(remove) - midY(selector))).toBeLessThan(4);
  // In a short window the query box keeps its line instead of being squashed
  // by the rows above it (#2784).
  const full = page.viewportSize()!;
  await page.setViewportSize({ width: 1024, height: 768 });
  await button(win, "Show the query").click();
  await expect
    .poll(() =>
      win
        .getByTestId("build-query-text")
        .evaluate((el) => el.scrollHeight - el.clientHeight),
    )
    .toBeLessThanOrEqual(0);
  await button(win, "Show the query").click();
  await page.setViewportSize(full);
  await button(win, "Remove filter 1").click();
  await expect(
    win.getByTestId("build-preview").locator("canvas").first(),
  ).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId("build-preview")).toContainText(
    "Preview shows up to 25 rows · ",
    { timeout: 20_000 },
  );
  if (SHOTS) {
    await page.screenshot({
      path: `${SHOTS}/window-bar-${SCHEME}${WIDTH === 1440 ? "" : `-${WIDTH}`}.png`,
    });
  }

  // Showing the query moves nothing: not the map, the chart or the button
  // that hides it again (#2784).
  const still = async () => [
    await boxOf(win.getByTestId("build-map")),
    (await boxOf(win.getByTestId("build-preview"))).width,
    await boxOf(button(win, "Show the query")),
  ];
  const before = await still();
  await button(win, "Show the query").click();
  await expect(win.getByTestId("build-query-text")).toContainText("ACTED_IN");
  expect(await still()).toEqual(before);
  await button(win, "Show the query").click();
  await expect(win.getByTestId("build-query-text")).toBeHidden();
  await button(win, "Use this query").click();
  await expect(win).toBeHidden();
  await docHas(dialog, "ACTED_IN");
  await expect(dialog.getByTestId("describe-note")).toContainText(
    "Written from your picks in Build.",
  );
  await button(dialog, "Add Widget").click();
  await expect(dialog).toBeHidden();

  // A graph: the path itself, 50 rows by default.
  const graphDialog = await addWidget(page, /Movies Graph/, "Graph");
  await button(graphDialog, "Build…").click();
  const gwin = await followActedIn(page);
  await expect(
    gwin.getByText("The path itself", { exact: true }),
  ).toBeVisible();
  await expect(
    gwin.getByRole("textbox", { name: "Rows", exact: true }),
  ).toHaveValue("50");
  await expect(
    gwin.getByTestId("build-preview").locator("canvas").first(),
  ).toBeVisible({ timeout: 20_000 });
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/window-graph-${SCHEME}.png` });
  }
  await button(gwin, "Use this query").click();
  await docHas(graphDialog, "ACTED_IN");
  await button(graphDialog, "Add Widget").click();
  await expect(graphDialog).toBeHidden();
  await saveDashboard(page);

  // Reopen the bar chart: the picks are back; change one.
  await page.reload();
  await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
  const card = page.locator("[data-widget-id]").filter({ hasText: BAR_TITLE });
  await card.hover();
  await button(card, "Widget actions").click();
  await page
    .getByRole("menuitem", { name: "Edit Widget", exact: true })
    .click();
  const edit = page.getByRole("dialog", { name: "Edit Widget", exact: true });
  await button(edit, "Build…").click();
  const again = windowOf(page);
  await expect(
    again
      .getByRole("list", { name: "Path", exact: true })
      .getByRole("listitem"),
  ).toHaveText(["Path", "Movie", "ACTED_IN", "Person"]);
  await expect(
    again.getByRole("combobox", { name: "Group by", exact: true }),
  ).toHaveText("Person · name");
  await expect(again.getByTestId("build-replace-warning")).toBeHidden();
  await pick(page, again, "Group by", "Movie · title");
  await expect(
    again.getByRole("combobox", { name: "Group by", exact: true }),
  ).toHaveText("Movie · title");
  await button(again, "Show the query").click();
  await expect(again.getByTestId("build-query-text")).toContainText("title");
  await button(again, "Use this query").click();
  await docHas(edit, "title");
  await button(edit, "Restore the query from before").click();
  await docHas(edit, "ACTED_IN");
});

test("a typed query is flagged before it is replaced, and restored after", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  await open(page);
  const dialog = await addWidget(page, /Movies Graph/);
  await typeInEditor(dialog, page, "RETURN 1 AS typed");
  await button(dialog, "Build…").click();
  const win = windowOf(page);
  await pick(page, win, "Start entity", "Movie");
  await expect(win.getByTestId("build-replace-warning")).toContainText(
    "The editor holds a query you typed.",
  );
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/window-warning-${SCHEME}.png` });
  }
  // Cancel changes nothing.
  await button(win, "Cancel").click();
  await expect.poll(() => docOf(dialog)).toBe("RETURN 1 AS typed");
  await button(dialog, "Build…").click();
  await pick(page, windowOf(page), "Start entity", "Movie");
  await button(windowOf(page), "Replace my query").click();
  await docHas(dialog, "Movie");
  await button(dialog, "Restore the query from before").click();
  await expect.poll(() => docOf(dialog)).toBe("RETURN 1 AS typed");
});

test("table demo: a foreign key is a relationship named by its column", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  await open(page);
  const dialog = await addWidget(page, SEEDED_PG_OPTION);
  await button(dialog, "Build…").click();
  const win = windowOf(page);
  await pick(page, win, "Start entity", "roles");
  await pick(page, win, "Then follow", "→ movie_id → movies");
  await button(win, "+ Follow").click();
  await expect(
    win.getByRole("list", { name: "Path", exact: true }).getByRole("listitem"),
  ).toHaveText(["Path", "roles", "movie_id", "movies"]);
  await expect(
    win.getByTestId("build-preview").locator("canvas").first(),
  ).toBeVisible({ timeout: 20_000 });
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/window-table-${SCHEME}.png` });
  }
  await button(win, "Use this query").click();
  await docHas(dialog, "movies");
});

test("a list of fields sits inside the preview's card", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  await open(page);
  const dialog = await addWidget(page, SEEDED_PG_OPTION, "Data Table");
  await button(dialog, "Build…").click();
  const win = windowOf(page);
  await pick(page, win, "Start entity", "movies");
  await pick(page, win, "What to show", "A list of fields");
  // The table pulls itself 8px out of its box, which crossed the card's
  // border while the box had no padding (#2784).
  const preview = win.getByTestId("build-preview");
  const rows = preview.getByRole("region");
  // "title" is a column of the list only, not of the default measure by a group.
  await expect(
    rows.getByRole("columnheader", { name: "title", exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  const table = await boxOf(rows);
  const frame = await boxOf(preview);
  expect(table.x).toBeGreaterThan(frame.x);
  expect(table.x + table.width).toBeLessThan(frame.x + frame.width);
});

test("a widget on its own database has Build greyed, with the reason", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  await open(page);
  const dialog = await addWidget(page, SEEDED_PG_OPTION);
  await dialog.getByRole("combobox", { name: /Database/ }).click();
  const db = page.getByRole("option").nth(1);
  const name = ((await db.textContent()) ?? "").trim();
  await db.click();
  await expect(button(dialog, "Build…")).toBeDisabled();
  // The empty note region adds no gap under the editor (it once added 6 px).
  await expect(dialog.locator("output").first()).toHaveCSS("margin-top", "0px");
  await expect(button(dialog, "Build…")).toHaveAttribute(
    "aria-describedby",
    "describe-override-note",
  );
  // Describe follows the same pattern: visible, disabled, reason linked (#2665).
  const describe = dialog.getByRole("textbox", {
    name: "Describe the chart you want",
    exact: true,
  });
  await expect(describe).toBeDisabled();
  await expect(describe).toHaveAttribute(
    "aria-describedby",
    "describe-override-note",
  );
  // With no model provider (the seed has none) the note names only Build.
  await expect(dialog.locator("#describe-override-note")).toContainText(
    `this widget runs on “${name}”. Clear Database to`,
  );
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/override-${SCHEME}.png` });
  }
});

test("a viewer sees the built chart wait for the selector, then draw once it is set", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  await open(page, true);
  const dialog = await addWidget(page, /Movies Graph/);
  await dialog.getByLabel("Widget Title").fill(BAR_TITLE);
  await button(dialog, "Build…").click();
  const win = await followActedIn(page);
  await button(win, "+ Add a filter").click();
  await pick(page, win, "Filter 1 field", "Movie · released");
  await button(win, "Filter 1: follow a selector").click();
  await pick(page, win, "Filter 1 selector", "Selector: Year");
  await expect(win.getByTestId("build-waiting-params")).toBeVisible();
  await button(win, "Use this query").click();
  await button(dialog, "Add Widget").click();
  await expect(dialog).toBeHidden();
  await saveDashboard(page);

  // The saved dashboard, read by Bob: shared with him as a viewer, not his own.
  const id = /\/([^/]+)\/edit$/.exec(page.url())?.[1] ?? "";
  const share = await page.request.post(`/api/dashboards/${id}/share`, {
    data: { email: BOB.email, role: "viewer" },
  });
  expect(share.ok()).toBeTruthy();
  try {
    await authPage.logout();
    await authPage.login(BOB.email, BOB.password);
    await page.goto(`/${id}`);
    const bar = page.locator("[data-widget-id]").filter({ hasText: BAR_TITLE });
    await expect(
      bar.getByText("Pick a year above to see this.", { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await page
      .locator("[data-widget-id='w-year']")
      .getByRole("textbox")
      .fill("1999");
    await page.keyboard.press("Enter");
    await expect(bar.locator("canvas").first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      bar.getByText("Pick a year above to see this.", { exact: true }),
    ).toBeHidden();
  } finally {
    // Only its owner can delete it, so the cleanup needs Alice back.
    await authPage.logout();
    await authPage.login(ALICE.email, ALICE.password);
  }
});

test("with no selector, a typed value filters the saved widget", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  await open(page);
  const title = `Before 1990 ${uid()}`;
  const dialog = await addWidget(page, /Movies Graph/, "Data Table");
  await dialog.getByLabel("Widget Title").fill(title);
  await button(dialog, "Build…").click();
  const win = windowOf(page);
  await pick(page, win, "Start entity", "Movie");
  await button(win, "+ Add a filter").click();
  await pick(page, win, "Filter 1 field", "Movie · released");
  await pick(page, win, "Filter 1 comparison", "<");
  await expect(button(win, "Use this query")).toBeDisabled();
  await win
    .getByRole("textbox", { name: "Filter 1 value", exact: true })
    .fill("1990");

  // Three movies are older than 1990: "Top Gun" is one, "The Matrix" (1999) not.
  const cell = (where: Locator, name: string) =>
    where.getByRole("cell", { name, exact: true });
  const preview = win.getByTestId("build-preview");
  await expect(preview).toContainText("1–3 of 3", { timeout: 20_000 });
  await expect(cell(preview, "Top Gun")).toBeVisible();
  await expect(cell(preview, "The Matrix")).toHaveCount(0);
  await expect(button(win, "Use this query")).toBeEnabled();
  await button(win, "Use this query").click();
  await docHas(dialog, "< 1990");
  await button(dialog, "Add Widget").click();
  await expect(dialog).toBeHidden();
  await saveDashboard(page);

  await page.reload();
  await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
  const card = page.locator("[data-widget-id]").filter({ hasText: title });
  // The saved card is shorter, so it pages: the same three rows, two then one.
  await expect(card).toContainText("3 rows", { timeout: 20_000 });
  await expect(cell(card, "Stand By Me")).toBeVisible();
  await expect(cell(card, "The Matrix")).toHaveCount(0);
  await button(card, "Next").click();
  await expect(cell(card, "Top Gun")).toBeVisible();
});
