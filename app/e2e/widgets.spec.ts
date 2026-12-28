import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  typeInEditor,
  getPreview,
  SEEDED_PG_OPTION,
  uid,
  editingCrumb,
} from "./fixtures";

test.describe("Widget creation", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Widget Creation ${uid()}`,
    );
    dashboardCleanup = cleanup;
    // Navigate to the new dashboard in edit mode
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("should complete widget creation flow", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select a connection; the chart type follows the result
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN m.title AS label, m.released AS value LIMIT 5",
    );

    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();
    // Wait for preview to render
    await expect(getPreview(dialog)).toBeVisible({
      timeout: 15000,
    });

    // Add widget
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();
  });

  test("re-picking the shown chart type and connection keeps both (#2326)", async ({
    page,
  }) => {
    await page
      .getByRole("button", { name: "Add Widget", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Add Widget",
      exact: true,
    });
    const connection = dialog.getByRole("combobox", {
      name: "Connection",
      exact: true,
    });
    const chartType = dialog.getByRole("combobox", {
      name: "Chart Type",
      exact: true,
    });

    await connection.click();
    await page.getByRole("option").first().click();
    const connectionName = (await connection.textContent()) ?? "";
    expect(connectionName).not.toContain("Select a connection");
    // Nothing is picked on a new widget (#2847): pick, then pick again.
    await expect(chartType).toHaveText("Any chart type");
    for (let pick = 0; pick < 2; pick++) {
      await chartType.click();
      await page
        .getByRole("option", { name: "Bar Chart", exact: true })
        .click();
      await expect(chartType).toHaveText(/Bar Chart/);
    }

    await connection.click();
    await page
      .getByRole("option", { name: connectionName.trim() })
      .first()
      .click();
    await expect(connection).not.toHaveText(/Select a connection/);
    await expect(
      dialog.getByText("Unknown chart type", { exact: true }),
    ).toHaveCount(0);

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN m.title AS label, m.released AS value LIMIT 5",
    );
    const add = dialog.getByRole("button", { name: "Add Widget", exact: true });
    await expect(add).toBeEnabled();
    await add.click();
    await expect(dialog).not.toBeVisible();
  });

  test("should add a table widget", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    // Select connection first to avoid CM readonly race (chart type change after
    // connection is set re-renders the editor but preserves the connectionId state)
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN m.title, m.released LIMIT 10",
    );

    await expect(
      dialog.getByRole("button", { name: "Add Widget" }),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Add Widget" }).click();
  });

  test("should add a JSON viewer widget", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    // Select connection first to avoid CM readonly race
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "JSON Viewer" }).click();

    await typeInEditor(dialog, page, "MATCH (m:Movie) RETURN m LIMIT 3");

    await expect(
      dialog.getByRole("button", { name: "Add Widget" }),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Add Widget" }).click();
  });

  test("should render table with dot-notation fields (n.name)", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    // Select connection first to avoid CM readonly race
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();

    // Use a Cypher query that returns dotted field names. No LIMIT: the
    // preview sends the text as typed with rowLimit 25, and the driver stops
    // reading there (#1896).
    await typeInEditor(
      dialog,
      page,
      "MATCH (n:Person) RETURN n.name, n.born ORDER BY n.name",
    );

    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // Wait for the preview to render — should show table data (not empty)
    await expect(getPreview(dialog)).toBeVisible({
      timeout: 15_000,
    });
    // The table header should contain the dotted key as-is
    // Scope to <th> to avoid matching the CM editor content which also contains "n.name"
    await expect(
      dialog.locator("th").filter({ hasText: "n.name" }),
    ).toBeVisible({ timeout: 10_000 });
    // And the table should contain at least one data row
    await expect(dialog.locator("tbody tr").first()).toBeVisible({
      timeout: 10_000,
    });
  });

  // Flaky: CM6 __cmView not available (readonly) — typeInEditor timing in CI
  test.fixme("should add a PostgreSQL widget and preview data", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    // Select PG connection first to avoid CM readonly race
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: SEEDED_PG_OPTION }).click();
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();

    await typeInEditor(
      dialog,
      page,
      "SELECT title, released FROM movies LIMIT 5",
    );

    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // Wait for preview
    await expect(getPreview(dialog)).toBeVisible({
      timeout: 15_000,
    });
    // Should contain a movie title from the seed data
    await expect(
      dialog
        .getByText("The Matrix", { exact: true })
        .or(dialog.getByText("Top Gun")),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("modal shows connection and chart type selectors", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // The new single-view modal should show both Connection and Chart Type selectors
    await expect(
      dialog.locator("label").filter({ hasText: "Connection" }).first(),
    ).toBeVisible();
    await expect(
      dialog.getByRole("combobox", { name: "Chart Type", exact: true }),
    ).toBeVisible();

    // Query editor should be immediately visible
    await expect(
      dialog.locator("[data-testid='codemirror-container']"),
    ).toBeVisible();
  });

  test("connector combobox filters results by typed text", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Open the connection combobox (first combobox in dialog)
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    // Type a partial name that exists (e.g. "neo" matches the Neo4j connection)
    await page.getByPlaceholder("Search connections...").fill("neo");
    // At least one matching option should be visible
    await expect(page.getByRole("option").first()).toBeVisible({
      timeout: 5_000,
    });
    // Non-matching connections should not appear; pick the first visible option
    await page.getByRole("option").first().click();
    // Run button should be visible (no Next step anymore)
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeVisible();
  });
});

test.describe("Widget edit – query cache invalidation", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Widget Edit ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("re-fetches query data after editing widget with changed query", async ({
    page,
  }) => {
    // Set up response waiter BEFORE the action that triggers the request to
    // avoid a race condition where the response arrives before waitForResponse
    // starts listening.
    const firstQuery =
      "MATCH (m:Movie) RETURN m.title AS label, m.released AS value LIMIT 3";
    const secondQuery =
      "MATCH (p:Person) RETURN p.name AS label, p.born AS value LIMIT 3";

    // Step 1: add a widget via the dialog
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(dialog, page, firstQuery);

    // Set up response waiter BEFORE closing the dialog — the widget will
    // fetch its query data as soon as it mounts on the dashboard grid.
    const initialFetch = page.waitForResponse(
      (res) => res.url().includes("/api/query") && res.status() === 200,
      { timeout: 30_000 },
    );

    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // Confirm the card fetched its initial data
    await initialFetch;

    // Wait for the widget card to fully render before opening edit
    const actionsBtn = page
      .getByRole("button", { name: "Widget actions" })
      .last();
    await expect(actionsBtn).toBeVisible({ timeout: 15_000 });

    // Step 2: open edit modal and save with a different query
    const refetch = page.waitForResponse(
      (res) => res.url().includes("/api/query") && res.status() === 200,
      { timeout: 15_000 },
    );

    await actionsBtn.click();
    await page.getByRole("menuitem", { name: "Edit Widget" }).click();

    const editDialog = page.getByRole("dialog", { name: "Edit Widget" });
    await expect(editDialog).toBeVisible({ timeout: 10_000 });

    // Use the Clear query button to reliably reset CodeMirror state
    // (Ctrl+A + insertText doesn't reliably update the React-controlled CM value)
    await editDialog.getByRole("button", { name: "Clear query" }).click();
    await typeInEditor(editDialog, page, secondQuery);

    await editDialog.getByRole("button", { name: "Save Changes" }).click();
    await expect(editDialog).not.toBeVisible();

    // The query key changed (different query string), so the card must re-fetch
    await refetch;
  });
});

// ---------------------------------------------------------------------------
// Widget duplicate and fullscreen
// ---------------------------------------------------------------------------

test.describe("Widget duplicate", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Widget Dup ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("should duplicate a widget via actions menu", async ({ page }) => {
    test.setTimeout(60_000);

    // Add a widget
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(dialog, page, "MATCH (m:Movie) RETURN m.title LIMIT 3");
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });

    // Should have 1 widget
    await expect(page.locator("[data-testid='widget-card']")).toHaveCount(1, {
      timeout: 10_000,
    });

    // Open widget actions and click Duplicate
    const actionsBtn = page
      .getByRole("button", { name: "Widget actions" })
      .last();
    await expect(actionsBtn).toBeVisible({ timeout: 10_000 });
    await actionsBtn.click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();

    // Should now have 2 widget cards
    await expect(page.locator("[data-testid='widget-card']")).toHaveCount(2, {
      timeout: 10_000,
    });
  });
});

test.describe("Widget editor UX", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Widget Editor UX ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("should show no-connector warning when connection not selected", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select chart type "Data Table" but do NOT select a connection
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();

    // Warning should NOT show until user types a query
    const warning = dialog.getByTestId("no-connector-warning");
    await expect(warning).not.toBeVisible({ timeout: 2_000 });

    // Type a query without selecting a connection — warning should appear
    await typeInEditor(dialog, page, "SELECT 1");
    await expect(warning).toBeVisible({ timeout: 5_000 });
    await expect(warning).toContainText("Select a connection");

    // Now select a connection (first in dropdown)
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    // Assert warning disappears
    await expect(warning).not.toBeVisible({ timeout: 5_000 });
  });

  test("should auto-preview when connection and query are set in add mode", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select Neo4j connection
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    // Enter query via typeInEditor helper — do NOT click Run button
    await typeInEditor(dialog, page, "MATCH (m:Movie) RETURN m.title LIMIT 5");

    // Wait for auto-preview to fire and render data
    // The preview pane should show data without explicitly clicking Run
    await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });
  });

  // ── Preview row cap (#1896) ──────────────────────────────────────────
  // The preview never rewrites the query: it sends the text as typed plus
  // `rowLimit: 25`, and the driver stops reading rows there. Each query below
  // returns 100 rows and carries what the old LIMIT-appending wrapper choked
  // on or had to strip: no LIMIT of its own, and a trailing semicolon.
  const HUNDRED_ROWS = [
    ["Neo4j", "conn-neo4j-001", "UNWIND range(1, 100) AS n RETURN n"],
    [
      "PostgreSQL",
      "conn-pg-001",
      "SELECT n FROM generate_series(1, 100) AS n;",
    ],
  ] as const;

  for (const [name, connectionId, query] of HUNDRED_ROWS) {
    test(`a ${name} query run at the preview's rowLimit returns 25 of its 100 rows`, async ({
      page,
    }) => {
      const res = await page.request.post("/api/query", {
        data: { connectionId, query, rowLimit: 25 },
      });
      expect(res.status()).toBe(200);
      const body = await res.json();
      expect(body.data.data).toHaveLength(25);
      expect(body.meta.rowLimit).toBe(25);
      expect(body.meta.truncated).toBe(true);

      // A client can lower the cap, never raise it.
      const raised = await page.request.post("/api/query", {
        data: { connectionId, query, rowLimit: 1_000_000 },
      });
      expect((await raised.json()).meta.rowLimit).toBe(5000);
    });
  }

  test("the editor preview sends the query as typed with rowLimit 25, and shows no truncation warning", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const [, , query] = HUNDRED_ROWS[0];

    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();

    const previewResponse = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/query" &&
        r.request().postDataJSON()?.query === query,
    );
    await typeInEditor(dialog, page, query);
    const response = await previewResponse;

    expect(response.request().postDataJSON()).toMatchObject({
      query,
      rowLimit: 25,
    });
    expect((await response.json()).data.data).toHaveLength(25);
    await expect(dialog.getByText("Preview shows up to 25 rows")).toHaveText(
      /^Preview shows up to 25 rows · \d+ ms(, \d+ queued)?$/,
      { timeout: 15_000 },
    );
    await expect(dialog.getByText(/Showing first .* rows/)).toHaveCount(0);
  });
});

test.describe("Widget fullscreen", () => {
  test("should open fullscreen dialog and render chart", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(60_000);
    await authPage.login(ALICE.email, ALICE.password);

    // Navigate to "Movie Analytics" view mode
    await page.getByText("Movie Analytics", { exact: true }).click();
    await page.waitForURL(/\/[\w-]+$/, { timeout: 10_000 });

    // Wait for widgets to load
    await expect(
      page.locator("[data-testid='widget-card']").first(),
    ).toBeVisible({
      timeout: 15_000,
    });

    // Click fullscreen button (icon-only, named by aria-label "Fullscreen")
    const fullscreenBtn = page
      .getByRole("button", { name: "Fullscreen" })
      .first();
    await expect(fullscreenBtn).toBeVisible({ timeout: 10_000 });
    await fullscreenBtn.click();

    // A dialog should open with the chart rendered
    await expect(page.locator("[role='dialog']")).toBeVisible({
      timeout: 5_000,
    });
    // The fullscreen dialog should contain a chart (canvas or table)
    await expect(
      page
        .locator("[role='dialog'] canvas")
        .or(page.locator("[role='dialog'] table"))
        .first(),
    ).toBeVisible({ timeout: 10_000 });

    // Close with Escape
    await page.keyboard.press("Escape");
    await expect(page.locator("[role='dialog']")).not.toBeVisible({
      timeout: 5_000,
    });
  });
});

// #1952: on a dashboard whose layout the API wrote, Edit Widget opened
// nothing. The editor dismissed itself on any *interaction* outside it — and
// focus leaving counts: the card's menu hands focus back to its trigger as it
// closes, which is outside the dialog. #404 only needed the click.
test.describe("Edit Widget on an API-written layout (#1952)", () => {
  async function seedOneTable(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const { id, cleanup } = await createTestDashboard(
      request,
      `Edit widget ${uid()}`,
    );
    const res = await request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "page-1952",
              title: "Main",
              widgets: [
                {
                  id: "w-1952",
                  chartType: "table",
                  connectionId: "conn-neo4j-001",
                  query: "MATCH (m:Movie) RETURN m.title AS title LIMIT 3",
                  settings: { title: "Seeded table" },
                },
              ],
              gridLayout: [{ i: "w-1952", x: 0, y: 0, w: 6, h: 4 }],
            },
          ],
        },
      },
    });
    if (!res.ok()) {
      // Don't leave a half-seeded dashboard behind for later tests.
      await cleanup();
      throw new Error(`Seed layout failed: ${res.status()}`);
    }
    return { id, cleanup };
  }

  async function openEditor(page: import("@playwright/test").Page) {
    const card = page
      .locator("[data-testid='widget-card']")
      .filter({ hasText: "Seeded table" });
    await card.hover();
    await card.getByRole("button", { name: "Widget actions" }).click();
    await page.getByRole("menuitem", { name: "Edit Widget" }).click();
    return page.getByRole("dialog", { name: "Edit Widget" });
  }

  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  test("opens the editor", async ({ page }) => {
    const { id, cleanup } = await seedOneTable(page.request);
    try {
      await page.goto(`/${id}/edit`);
      await expect(
        page.getByRole("heading", { name: "Seeded table", exact: true }),
      ).toBeVisible({
        timeout: 15_000,
      });
      const dialog = await openEditor(page);
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      // Still open once the menu has finished handing focus back.
      await page.waitForTimeout(500);
      await expect(dialog).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  // #404's behaviour, which the fix must keep: a click outside closes it.
  test("still closes on a click outside it (#404)", async ({ page }) => {
    const { id, cleanup } = await seedOneTable(page.request);
    try {
      await page.goto(`/${id}/edit`);
      await expect(
        page.getByRole("heading", { name: "Seeded table", exact: true }),
      ).toBeVisible({
        timeout: 15_000,
      });
      const dialog = await openEditor(page);
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      // Once the dialog's layer registers above the closing card menu, its
      // pointer-events go from none to auto and Radix removes and re-adds the
      // outside-pointerdown listener in a setTimeout(0). The dialog is visible
      // before that: 7 ms later at 1x, ~130 ms at 10x CPU throttle, where an
      // immediate click was dropped in 14 of 30 runs (#2185). No person clicks
      // inside that window. Wait for the style, then one frame and one timer
      // turn so React's effect and Radix's timer have run.
      await expect(dialog).toHaveCSS("pointer-events", "auto");
      await page.evaluate(
        () =>
          new Promise<void>((r) =>
            requestAnimationFrame(() => setTimeout(r, 0)),
          ),
      );
      // The overlay, top-left: the dialog is centred and narrower.
      await page.mouse.click(5, 5);
      await expect(dialog).not.toBeVisible({ timeout: 5_000 });
    } finally {
      await cleanup();
    }
  });
});

// #2054: Escape, a click outside, the close button and Cancel closed the
// editor and dropped everything typed, without asking. With edits since it
// opened, the editor now asks first.
test.describe("Unsaved edits in the widget editor (#2054)", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;
  let dashboardId = "";

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Unsaved edits ${uid()}`,
    );
    dashboardCleanup = cleanup;
    dashboardId = id;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("Escape asks first: Keep editing keeps the query, Discard adds nothing", async ({
    page,
  }) => {
    const query = "MATCH (m:Movie) RETURN m.title AS title LIMIT 3";
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await typeInEditor(dialog, page, query);
    // typeInEditor writes through the CodeMirror API; Escape comes from
    // inside the editor, as it does when someone has been typing.
    await dialog.locator(".cm-content").click();

    const confirm = page.getByRole("alertdialog", {
      name: "Discard your changes?",
    });
    await page.keyboard.press("Escape");
    await expect(confirm).toBeVisible();
    await expect(dialog).toBeVisible();

    await confirm.getByRole("button", { name: "Keep editing" }).click();
    await expect(confirm).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".cm-content")).toHaveText(query);
    // Back where the Escape came from, so typing carries on there.
    await expect(dialog.locator(".cm-content")).toBeFocused();

    await page.keyboard.press("Escape");
    await confirm.getByRole("button", { name: "Discard" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("No widgets yet")).toBeVisible();
    await expect(page.locator("[data-testid='widget-card']")).toHaveCount(0);
  });

  test("an unchanged editor still closes at once on Escape", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await expect(dialog).toBeVisible();
    // Let opening settle: what the editor opened with is taken after it.
    await expect(
      dialog.locator("[data-testid='codemirror-container']"),
    ).toHaveAttribute("data-editor-ready", "true", { timeout: 10_000 });

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByText("No widgets yet")).toBeVisible();
  });

  test("Escape on an open select closes only the select", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await typeInEditor(dialog, page, "MATCH (n) RETURN n LIMIT 1");

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(listbox).toBeHidden();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // The next Escape is the editor's, and there are edits to ask about.
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("alertdialog", { name: "Discard your changes?" }),
    ).toBeVisible();
  });

  // Radix hears Escape on the document before the suggestion list does, so
  // the rules step's Parameter Name lost it to the editor.
  test("Escape on an open suggestion list closes only the list", async ({
    page,
  }) => {
    // A widget reading $param_movie gives the dashboard a parameter to suggest.
    const seeded = await page.request.put(`/api/dashboards/${dashboardId}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "page-2054",
              title: "Main",
              widgets: [
                {
                  id: "w-2054",
                  chartType: "table",
                  connectionId: "conn-neo4j-001",
                  query:
                    "MATCH (m:Movie) WHERE m.title = $param_movie RETURN m.title AS title",
                  settings: { title: "By movie" },
                },
              ],
              gridLayout: [{ i: "w-2054", x: 0, y: 0, w: 6, h: 4 }],
            },
          ],
        },
      },
    });
    expect(seeded.ok()).toBe(true);
    await page.reload();
    // Edit Widget: Add Widget's reset wipes the suggestions (found in passing).
    const card = page
      .locator("[data-testid='widget-card']")
      .filter({ hasText: "By movie" });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await card.hover();
    await card.getByRole("button", { name: "Widget actions" }).click();
    await page.getByRole("menuitem", { name: "Edit Widget" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Widget" });
    await dialog.getByRole("tab", { name: "Behavior" }).click();
    await dialog.getByLabel("Click action").click();
    await dialog.getByRole("button", { name: "Add rule" }).click();

    await dialog.getByPlaceholder("name", { exact: true }).click();
    const suggestions = dialog.getByRole("listbox");
    await expect(
      suggestions.getByRole("option", { name: "movie" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(suggestions).toBeHidden();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // The next Escape is the editor's, and a rule was added.
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("alertdialog", { name: "Discard your changes?" }),
    ).toBeVisible();
  });
});
