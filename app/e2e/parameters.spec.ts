import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  saveDashboard,
  typeInEditor,
  getPreview,
  uid,
  editingCrumb,
  dashboardCrumb,
} from "./fixtures";

/** The active-filter strip under the header (#2297); present only while a filter is set. */
const filterStrip = (page: import("@playwright/test").Page) =>
  page.getByRole("region", { name: "Active filters" });

/** Cancel on an edited widget asks first (#2054): Discard, and the empty
 *  dashboard is back with nothing added. */
async function cancelAndDiscard(
  page: import("@playwright/test").Page,
  dialog: import("@playwright/test").Locator,
) {
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page
    .getByRole("alertdialog", { name: "Discard your changes?" })
    .getByRole("button", { name: "Discard" })
    .click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("No widgets yet")).toBeVisible();
}

test.describe("Parameter selectors", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Params ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("should create a parameter-select widget", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select "Parameter Selector" chart type
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Parameter Selector" }).click();
    // Select Neo4j connection
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    // Configure the query for distinct values via the Seed Query editor
    // (SeedQueryInput is a CodeMirror QueryEditor, #2513)
    await dialog
      .getByRole("textbox", { name: "Seed Query", exact: true })
      .fill(
        "MATCH (m:Movie) RETURN DISTINCT m.released ORDER BY m.released LIMIT 10",
      );

    // Set the parameter name
    const paramInput = dialog.getByLabel("Parameter Name");
    await expect(paramInput).toBeVisible({ timeout: 5_000 });
    await paramInput.fill("year");

    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();
  });

  // #2104: the preview reads named columns as the dashboard does, in any order.
  test("Test Seed Query previews the label column when it comes first (#2104)", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Parameter Selector" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await dialog
      .getByRole("textbox", { name: "Seed Query", exact: true })
      .fill("RETURN 'Heat' AS label, 7 AS value");

    await dialog.getByRole("button", { name: "Test Seed Query" }).click();
    await expect(dialog.getByText("1 option loaded — see preview")).toBeVisible(
      { timeout: 15_000 },
    );
    await getPreview(dialog).getByRole("combobox").click();
    await expect(page.getByRole("option", { name: "Heat" })).toBeVisible();
  });

  // #2513: the Seed Query is the widget query's editor, so MATCH is highlighted
  // with the very class the widget query gives it, and Test Seed Query runs the text.
  test("Seed Query highlights Cypher like the widget query and runs what was typed (#2513)", async ({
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
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page
      .getByRole("option", { name: "Movies Graph (Neo4j) Neo4j", exact: true })
      .click();
    const matchClass = (root: import("@playwright/test").Locator) =>
      root
        .locator("span", { hasText: /^MATCH$/ })
        .first()
        .getAttribute("class");

    // The widget query editor (a table, the default type) names the class.
    await typeInEditor(dialog, page, "MATCH (n) RETURN n");
    const widgetEditor = dialog.locator(".cm-content");
    await expect
      .poll(() => matchClass(widgetEditor), { timeout: 10_000 })
      .toBeTruthy();
    const widgetClass = await matchClass(widgetEditor);

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page
      .getByRole("option", { name: "Parameter Selector", exact: true })
      .click();
    const seed = dialog.getByRole("textbox", {
      name: "Seed Query",
      exact: true,
    });
    await seed.fill("MATCH (n) RETURN 1 AS value, 'x' AS label LIMIT 1");
    await expect
      .poll(() => matchClass(seed), { timeout: 10_000 })
      .toBe(widgetClass);

    await dialog
      .getByRole("button", { name: "Test Seed Query", exact: true })
      .click();
    await expect(
      dialog.getByText("1 option loaded — see preview", { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("should create a widget with click action and verify action rules UI", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // A new widget has no type picked, and this one is about a bar chart.
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Bar Chart", exact: true }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    // Write query and run it
    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[:ACTED_IN]->(m:Movie) RETURN m.title AS movie, count(p) AS cast_size ORDER BY cast_size DESC LIMIT 5",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();
    // Wait for preview
    await expect(getPreview(dialog)).toBeVisible({
      timeout: 15_000,
    });

    // Navigate to Advanced tab — click action settings live there
    await dialog.getByRole("tab", { name: "Behavior" }).click();
    // Enable click action
    await dialog.getByLabel("Click action").click();

    // The rules sit under the switch: "Add rule" appears, no separate screen
    await expect(
      dialog.getByRole("button", { name: "Add rule" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Add rule" }).click();

    // The rule group opens with "Then" (defaults to Set parameter)
    const rule = dialog.getByRole("group", { name: "Rule 1" });
    await expect(
      rule.getByRole("radio", { name: "Set parameter" }),
    ).toBeChecked({
      timeout: 5_000,
    });
    // Parameter input should appear
    await expect(rule.getByText("Parameter", { exact: true })).toBeVisible();
    // "Value from" — visible for bar charts
    await expect(rule.getByText("Value from", { exact: true })).toBeVisible();

    // Add the widget
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();
  });
});

test.describe("Parameter bar on view page", () => {
  test("seeded dashboard should render without parameter bar initially", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    await page.getByText("Movie Analytics", { exact: true }).click();
    await page.waitForURL(/\/[\w-]+$/, { timeout: 10_000 });

    // The dashboard should load with widgets
    await expect(
      page.getByRole("heading", {
        name: "Top 10 Movies by Cast Size",
        exact: true,
      }),
    ).toBeVisible({
      timeout: 15_000,
    });
    // No parameter bar should be visible initially (no filters active)
    await expect(filterStrip(page)).not.toBeVisible();
  });
});

test.describe("Parameter-to-refresh cycle", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  /**
   * End-to-end test that verifies the full parameter flow:
   * 1. Create a parameter-select widget that populates a dropdown
   * 2. Create a dependent table widget whose query references $param_year
   * 3. Save the dashboard, switch to view mode
   * 4. Select a year value from the parameter dropdown
   * 5. Verify the dependent widget doesn't show a query error
   */
  test("selecting a parameter value should refresh dependent widgets", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);

    // Create a fresh dashboard for this test via API
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Param Cycle ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();

    // --- Widget 1: Parameter-select (year dropdown) ---
    // Use .first() because a fresh dashboard shows both a toolbar and an empty-state "Add Widget" button
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    // Scope dialog to the "Add Widget" modal by name to avoid matching Radix popovers
    // that also have role="dialog" and can cause strict mode violations
    let dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select "Parameter Selector" chart type
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Parameter Selector" }).click();
    // Select Neo4j connection
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    // Configure query for distinct years via the Seed Query editor
    // (SeedQueryInput is a CodeMirror QueryEditor, #2513)
    await dialog
      .getByRole("textbox", { name: "Seed Query", exact: true })
      .fill(
        "MATCH (m:Movie) RETURN DISTINCT m.released ORDER BY m.released LIMIT 10",
      );

    // Set parameter name
    const paramNameInput = dialog.getByLabel("Parameter Name");
    await paramNameInput.fill("year");

    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();

    // --- Widget 2: Dependent table using $param_year ---
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select "Data Table" chart type
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();
    // Select connection
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) WHERE m.released = toInteger($param_year) RETURN m.title AS title LIMIT 5",
    );
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();

    // Save, and wait for it to land before leaving: a Back click while the
    // save is in flight opens the unsaved-changes guard (#1767).
    await saveDashboard(page);

    // Navigate to view mode via the dashboard crumb
    await dashboardCrumb(page).click();
    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 10_000 });

    // The parameter-select widget should render a dropdown with "year" label
    // (a combobox, not the text: the waiting widget's badge says "Year" too, #2214)
    await expect(page.getByRole("combobox", { name: "Year" })).toBeVisible({
      timeout: 15_000,
    });

    // Select a value from the parameter dropdown.
    // The ParamSelector placeholder uses Unicode ellipsis "…" (U+2026), not three periods
    const paramTrigger = page.getByText("Select a value…");
    await paramTrigger.click();
    // Pick the first available year option from the Radix select dropdown.
    // Use toPass() to handle Radix animation instability (element may be
    // detached/re-mounted during the opening animation).
    await expect(async () => {
      await page.getByRole("option").first().click({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });

    // After selecting a parameter, the dependent table widget should refresh
    // and should NOT show a "Query Failed" error (it had one before selection
    // because $param_year was not yet set).
    // Wait for query re-execution by checking that no error appears.
    await expect(page.locator("text=Query Failed")).not.toBeVisible({
      timeout: 10_000,
    });
  });
});

test.describe("Click actions", () => {
  /**
   * Helper: create a dashboard with click-action widgets via the API.
   * Returns the dashboard ID and a cleanup function.
   */
  async function createClickActionDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `Click Actions ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-cell-click",
          title: "Cell Click",
          widgets: [
            {
              id: "ca-w1",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) RETURN m.title AS title, m.released AS released ORDER BY m.title LIMIT 20",
              settings: {
                title: "Movies",
                clickAction: {
                  type: "set-parameter",
                  parameterMapping: {
                    parameterName: "param_clicked_movie",
                    sourceField: "",
                  },
                },
              },
            },
            {
              id: "ca-w2",
              chartType: "bar",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (p:Person)-[:ACTED_IN]->(m:Movie) WHERE m.title = $param_clicked_movie RETURN p.name AS name, 1 AS count",
              settings: { title: "Cast" },
            },
          ],
          gridLayout: [
            { i: "ca-w1", x: 0, y: 0, w: 6, h: 5 },
            { i: "ca-w2", x: 6, y: 0, w: 6, h: 5 },
          ],
        },
        {
          id: "page-navigate",
          title: "Navigate to Page",
          widgets: [
            {
              id: "ca-w3",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) RETURN m.title AS title, m.released AS released ORDER BY m.title LIMIT 20",
              settings: {
                title: "Click to navigate",
                clickAction: {
                  type: "set-parameter-and-navigate",
                  parameterMapping: {
                    parameterName: "param_clicked_movie",
                    sourceField: "",
                  },
                  targetPageId: "page-cell-click",
                },
              },
            },
          ],
          gridLayout: [{ i: "ca-w3", x: 0, y: 0, w: 12, h: 5 }],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("cell-click on table sets a parameter and updates dependent widgets", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createClickActionDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      // Wait for the table with movie titles to render.
      // Use "Apollo 13" — it's 3rd alphabetically, guaranteed on page 1
      // of the DataGrid (ORDER BY m.title LIMIT 20 returns first 20, paged at 10).
      const movieCell = page.locator("td").filter({ hasText: "Apollo 13" });
      await expect(movieCell.first()).toBeVisible({ timeout: 15_000 });

      // Click a cell in the movies table
      await movieCell.first().click();

      // The parameter bar should appear with a cross-filter tag
      await expect(filterStrip(page)).toBeVisible({ timeout: 5_000 });

      // The dependent widgets should re-run without errors
      await expect(page.locator("text=Query Failed")).not.toBeVisible({
        timeout: 10_000,
      });
    } finally {
      await cleanup();
    }
  });

  test("click action with navigate-to-page switches to target page", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createClickActionDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      // Wait for the dashboard to load and render page tabs
      await expect(
        page.getByRole("tab", { name: "Navigate to Page" }),
      ).toBeVisible({ timeout: 15_000 });

      // Navigate to the "Navigate to Page" tab
      await page.getByRole("tab", { name: "Navigate to Page" }).click();

      // Wait for the table on the ACTIVE page to load.
      // Both pages have "Apollo 13" in their tables, but page 1 is now hidden
      // (className="hidden", aria-hidden="true"). Scope to the visible container
      // so we don't accidentally pick page 1's hidden <td>.
      const activePage = page.locator('div[aria-hidden="false"]');
      const movieCell = activePage
        .locator("td")
        .filter({ hasText: "Apollo 13" });
      await expect(movieCell.first()).toBeVisible({ timeout: 15_000 });

      // Click a movie title cell — should navigate to page 1 and set the parameter
      await movieCell.first().click();

      // After navigation, "Cell Click" tab should be active
      await expect(
        page.getByRole("tab", { name: "Cell Click" }),
      ).toHaveAttribute("data-state", "active", { timeout: 5_000 });

      // The parameter bar should show the clicked value.
      // Both pages may render parameter bars, so use .first() to avoid
      // strict mode violation from matching 2 strips.
      await expect(filterStrip(page).first()).toBeVisible({
        timeout: 5_000,
      });
    } finally {
      await cleanup();
    }
  });

  test("widget editor shows manage action rules button when click action enabled", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Click UI ${uid()}`,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible();

      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });

      // Select "Data Table" chart type
      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "Data Table" }).click();
      // Select connection
      await dialog
        .getByRole("combobox", { name: "Connection", exact: true })
        .click();
      await page.getByRole("option").first().click();

      // Navigate to Advanced tab and enable click action
      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await dialog.getByLabel("Click action").click();

      // Rules are inline: an "Add rule" button, and no rule yet
      await expect(
        dialog.getByRole("button", { name: "Add rule" }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("group", { name: /^Rule \d+$/ }),
      ).toHaveCount(0);

      await cancelAndDiscard(page, dialog);
    } finally {
      await cleanup();
    }
  });

  test("action rules editor opens and allows adding rules", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Action Rules ${uid()}`,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible({ timeout: 15_000 });

      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });

      // Select Bar chart + connection
      await dialog
        .getByRole("combobox", { name: "Connection", exact: true })
        .click();
      await page.getByRole("option").first().click();

      // Run a query to get available fields
      await typeInEditor(
        dialog,
        page,
        "MATCH (p:Person)-[:ACTED_IN]->(m:Movie) RETURN m.title AS movie, count(p) AS cast_size LIMIT 5",
      );
      await expect(
        dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
      ).toBeEnabled({ timeout: 10_000 });
      await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();
      await expect(getPreview(dialog)).toBeVisible({
        timeout: 15_000,
      });

      // Navigate to Advanced tab and enable click action
      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await dialog.getByLabel("Click action").click();

      // Add a rule inline
      await dialog.getByRole("button", { name: "Add rule" }).click();
      const rule = dialog.getByRole("group", { name: "Rule 1" });
      await expect(rule).toBeVisible();
      // Then, defaulting to Set parameter
      await expect(
        rule.getByRole("radio", { name: "Set parameter" }),
      ).toBeChecked({ timeout: 5_000 });
      // Parameter
      await expect(rule.getByText("Parameter", { exact: true })).toBeVisible();
      // Value from (for bar chart, not table)
      await expect(rule.getByText("Value from", { exact: true })).toBeVisible();

      // Delete it again
      await rule.getByRole("button", { name: "Delete rule 1" }).click();
      await expect(rule).toHaveCount(0);

      await cancelAndDiscard(page, dialog);
    } finally {
      await cleanup();
    }
  });

  test("widget editor hides click action for unsupported chart types", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Unsupported Click ${uid()}`,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible();

      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });

      // Select connection first
      await dialog
        .getByRole("combobox", { name: "Connection", exact: true })
        .click();
      await page.getByRole("option").first().click();

      // Select "Single Value" chart type
      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "Single Value" }).click();

      // Navigate to Advanced tab — click action should NOT be visible
      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await expect(dialog.getByLabel("Click action")).not.toBeVisible();

      // Switch to "JSON Viewer" — click action should also NOT be visible
      await dialog.getByRole("tab", { name: "Data" }).click();
      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "JSON Viewer" }).click();
      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await expect(dialog.getByLabel("Click action")).not.toBeVisible();

      // Switch to "Bar Chart" — click action should be visible
      await dialog.getByRole("tab", { name: "Data" }).click();
      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "Bar Chart" }).click();
      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await expect(dialog.getByLabel("Click action")).toBeVisible();

      await cancelAndDiscard(page, dialog);
    } finally {
      await cleanup();
    }
  });

  test("action rules editor shows trigger column for table chart type", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Clickable Cols ${uid()}`,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible({ timeout: 15_000 });

      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });

      // Select "Data Table" chart type
      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "Data Table" }).click();
      // Select connection
      await dialog
        .getByRole("combobox", { name: "Connection", exact: true })
        .click();
      await page.getByRole("option").first().click();

      // Write query and run it to populate available fields
      await typeInEditor(
        dialog,
        page,
        "MATCH (m:Movie) RETURN m.title AS title, m.released AS released LIMIT 5",
      );
      await expect(
        dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
      ).toBeEnabled({ timeout: 10_000 });
      await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();
      // Wait for preview to render
      await expect(getPreview(dialog)).toBeVisible({
        timeout: 15_000,
      });

      // Navigate to Advanced tab and enable click action
      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await dialog.getByLabel("Click action").click();

      // Add a rule
      await dialog.getByRole("button", { name: "Add rule" }).click();
      const rule = dialog.getByRole("group", { name: "Rule 1" });
      await expect(rule).toBeVisible();

      // Should show the "Column" selector for tables
      await expect(rule.getByText("Column", { exact: true })).toBeVisible({
        timeout: 5_000,
      });
      // Should show the "Parameter" input
      await expect(rule.getByText("Parameter", { exact: true })).toBeVisible();
      // A table rule has "Value from" too, and it starts on the clicked cell (#2624)
      await expect(
        rule.getByRole("combobox", { name: "Value from", exact: true }),
      ).toHaveText("Clicked cell");

      await cancelAndDiscard(page, dialog);
    } finally {
      await cleanup();
    }
  });
});

/**
 * Helper: create a dashboard with a parameter-select widget and a table whose
 * title contains $param_year.
 */
async function createInterpolatedTitleDashboard(
  request: import("@playwright/test").APIRequestContext,
) {
  const res = await request.post("/api/dashboards", {
    data: { name: `Interpolation ${uid()}` },
  });
  if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
  const { id } = (await res.json()).data;

  const layout = {
    version: 2 as const,
    pages: [
      {
        id: "page-interp",
        title: "Main",
        widgets: [
          {
            id: "interp-param",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Year",
              chartOptions: {
                parameterType: "select",
                parameterName: "year",
                seedQuery:
                  "MATCH (m:Movie) RETURN DISTINCT m.released ORDER BY m.released LIMIT 10",
              },
            },
          },
          {
            id: "interp-table",
            chartType: "table",
            connectionId: "conn-neo4j-001",
            query:
              "MATCH (m:Movie) WHERE m.released = $param_year RETURN m.title AS title LIMIT 5",
            settings: {
              title: "Movies from $param_year",
            },
          },
        ],
        gridLayout: [
          { i: "interp-param", x: 0, y: 0, w: 4, h: 3 },
          { i: "interp-table", x: 4, y: 0, w: 8, h: 5 },
        ],
      },
    ],
  };

  const putRes = await request.put(`/api/dashboards/${id}`, {
    data: { layoutJson: layout },
  });
  if (!putRes.ok())
    throw new Error(`Update dashboard failed: ${putRes.status()}`);

  return {
    id,
    cleanup: async () => {
      await request.delete(`/api/dashboards/${id}`);
    },
  };
}

test.describe("Parameter interpolation in titles", () => {
  test("widget title interpolates parameter values", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createInterpolatedTitleDashboard(
      page.request,
    );

    try {
      await page.goto(`/${id}`);

      // Initially the title names the parameter in words, and the card says
      // what to do instead of showing the raw token (#2214).
      await expect(
        page.getByRole("heading", { name: "Movies from [Year]", exact: true }),
      ).toBeVisible({
        timeout: 15_000,
      });
      const card = page.locator('[data-widget-id="interp-table"]');
      await expect(
        card.getByText("Pick a year above to see this."),
      ).toBeVisible();
      await expect(card.getByRole("button", { name: "Year" })).toBeVisible();
      await expect(card.getByText(/\$param_/)).toHaveCount(0);

      // Select a year from the parameter dropdown
      const paramTrigger = page.getByText("Pick a year…");
      await paramTrigger.click();
      // Pick the first available year option
      await expect(async () => {
        await page.getByRole("option").first().click({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });

      // After selecting a value, the placeholder should no longer be visible
      // and the title should contain "Movies from" followed by a year number
      await expect(
        page.getByRole("heading", { name: "Movies from [Year]", exact: true }),
      ).not.toBeVisible({
        timeout: 5_000,
      });
      // The widget card should show the interpolated title
      await expect(
        page.getByRole("heading", { name: /^Movies from \d{4}$/ }),
      ).toBeVisible({
        timeout: 5_000,
      });
    } finally {
      await cleanup();
    }
  });
});

// #2114: a link carries "1999"; `released = $param_year` needs the option's 1999.
test("a numeric select restored from a link filters its widget", async ({
  authPage,
  page,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await createInterpolatedTitleDashboard(page.request);

  try {
    await page.goto(`/${id}?param_year=1999`);
    await expect(page.getByRole("cell", { name: "The Matrix" })).toBeVisible({
      timeout: 15_000,
    });
    // Typing the value is not a pick: the chip still credits the link.
    await expect(page.locator('[title$="Set by URL"]')).toContainText("1999");
    await expect(
      page.locator('[title$="Set by Parameter Selector"]'),
    ).toHaveCount(0);
  } finally {
    await cleanup();
  }
});

// #2124: the link types 1999 itself; the seed stops before it, or never runs.
for (const [where, selectorPage] of [
  ["past its seed's LIMIT", 0],
  ["on an unopened page", 1],
] as const) {
  test(`a numeric select linked ${where} filters its widget`, async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Typed link ${uid()}`,
    );
    const pages: Record<string, unknown>[][] = [
      [
        {
          id: "typed-table",
          chartType: "table",
          connectionId: "conn-neo4j-001",
          query:
            "MATCH (m:Movie) WHERE m.released = $param_year RETURN m.title AS title",
          settings: { title: "Movies" },
        },
      ],
      [],
    ];
    pages[selectorPage].push({
      id: "typed-param",
      chartType: "parameter-select",
      connectionId: "conn-neo4j-001",
      query: "",
      settings: {
        chartOptions: {
          parameterType: "select",
          parameterName: "year",
          syncToUrl: true,
          seedQuery:
            "MATCH (m:Movie) RETURN DISTINCT m.released ORDER BY m.released LIMIT 3",
        },
      },
    });

    try {
      const put = await page.request.put(`/api/dashboards/${id}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: pages.map((widgets, n) => ({
              id: `page-${n}`,
              title: `Page ${n + 1}`,
              widgets,
              gridLayout: widgets.map((w, x) => ({
                i: w.id,
                x: x * 6,
                y: 0,
                w: 6,
                h: 5,
              })),
            })),
          },
        },
      });
      expect(put.ok()).toBe(true);
      await page.goto(`/${id}?param_year=n:1999`);
      await expect(page.getByRole("cell", { name: "The Matrix" })).toBeVisible({
        timeout: 15_000,
      });
      // #2159: the trigger shows the linked value its seed never loaded.
      if (selectorPage === 0) {
        await expect(page.getByRole("combobox", { name: "Year" })).toHaveText(
          "1999",
        );
      }
    } finally {
      await cleanup();
    }
  });
}

test.describe("Run and save with a parameter (#1912)", () => {
  // The shortcut used to run the query without its parameters, so the server
  // answered "Expected parameter(s): param_year", nothing was added and the
  // dialog stayed open. It closes only when the run succeeds and the widget
  // is saved into the layout.
  test("Cmd/Ctrl+Shift+Enter adds a widget whose query uses a parameter", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    // A year selector to give $param_year a value.
    const { id, cleanup } = await createInterpolatedTitleDashboard(
      page.request,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible();

      await page.getByText("Pick a year…").click();
      await expect(async () => {
        await page.getByRole("option").first().click({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });
      await expect(page.getByRole("listbox")).toBeHidden();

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
      await typeInEditor(
        dialog,
        page,
        "MATCH (m:Movie) WHERE m.released = $param_year RETURN m.title AS run_and_save_title LIMIT 5",
      );
      // The preview can run: the parameter is bound, not waited for.
      await expect(dialog.getByText("run_and_save_title")).toBeVisible({
        timeout: 15_000,
      });

      await page.keyboard.press("ControlOrMeta+Shift+Enter");

      await expect(dialog).not.toBeVisible({ timeout: 10_000 });
      // …and the widget is on the dashboard, not merely closed.
      await expect(page.getByText("run_and_save_title")).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      await cleanup();
    }
  });
});

test.describe("Clickable columns restriction", () => {
  /**
   * Helper: create a dashboard with a table that has clickableColumns restricted
   * to only "title".
   */
  async function createRestrictedColumnsDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `Restricted Cols ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-restrict",
          title: "Main",
          widgets: [
            {
              id: "rc-w1",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) RETURN m.title AS title, m.released AS released ORDER BY m.title LIMIT 20",
              settings: {
                title: "Movies (click title only)",
                clickAction: {
                  type: "set-parameter",
                  parameterMapping: {
                    parameterName: "param_movie",
                    sourceField: "",
                  },
                  clickableColumns: ["title"],
                },
              },
            },
          ],
          gridLayout: [{ i: "rc-w1", x: 0, y: 0, w: 12, h: 6 }],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("only restricted columns show link styling and respond to clicks", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createRestrictedColumnsDashboard(
      page.request,
    );

    try {
      await page.goto(`/${id}`);

      // Wait for the table to render (query + rendering can be slow under load)
      const titleCell = page.locator("td").filter({ hasText: "Apollo 13" });
      await expect(titleCell.first()).toBeVisible({ timeout: 30_000 });

      // Title cells expose a clickable button (#980 — keyboard reachable).
      const titleButton = titleCell.first().locator("button");
      await expect(titleButton).toBeVisible();

      // Released cells (year numbers) are NOT clickable — no button inside.
      // Find a released cell in the same row as "Apollo 13" — a year column prints bare (#2408).
      const releasedCell = page.locator("td").filter({ hasText: "1995" });
      await expect(releasedCell.first()).toBeVisible();
      await expect(releasedCell.first().locator("button")).toHaveCount(0);

      // Click the released cell — should NOT set a parameter
      await releasedCell.first().click();
      await expect(filterStrip(page)).not.toBeVisible({ timeout: 2_000 });

      // Click the title cell — SHOULD set a parameter
      await titleCell.first().click();
      await expect(filterStrip(page)).toBeVisible({ timeout: 5_000 });
    } finally {
      await cleanup();
    }
  });

  test("an action cell keeps the cell's size: same padding, no fill, azure text (#2406)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createRestrictedColumnsDashboard(
      page.request,
    );

    try {
      await page.goto(`/${id}`);
      const row = page.locator("tbody tr").filter({ hasText: "Apollo 13" });
      await expect(row.first()).toBeVisible({ timeout: 30_000 });
      const [action, plain] = await row.first().locator("td").all();
      const box = (td: typeof action) =>
        td.evaluate((el) => {
          const cs = getComputedStyle(el);
          const btn = el.querySelector("button");
          return {
            padding: `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
            height: el.getBoundingClientRect().height,
            fill: btn ? getComputedStyle(btn).backgroundColor : null,
            color: btn ? getComputedStyle(btn).color : null,
            tdColor: cs.color,
          };
        });
      // Underlined on hover: the decoration reaches the cell's own span.
      await action.hover();
      expect(
        await action
          .locator("button > *")
          .first()
          .evaluate((el) => getComputedStyle(el).textDecorationLine),
      ).toBe("underline");
      await page.mouse.move(0, 0);
      await expect
        .poll(() =>
          action
            .locator("button > *")
            .first()
            .evaluate((el) => getComputedStyle(el).textDecorationLine),
        )
        .toBe("none");
      const a = await box(action);
      const p = await box(plain);
      expect(a.padding).toBe(p.padding);
      expect(a.height).toBe(p.height);
      expect(a.fill).toBe("rgba(0, 0, 0, 0)");
      expect(a.color).not.toBe(a.tdColor);
    } finally {
      await cleanup();
    }
  });
});

test.describe("Multi-rule click actions", () => {
  /**
   * Helper: create a dashboard with a table that has two action rules:
   * - Click "title" column → set param_movie
   * - Click "released" column → set param_year
   */
  async function createMultiRuleDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `Multi Rule ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-multi",
          title: "Main",
          widgets: [
            {
              id: "mr-w1",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) RETURN m.title AS title, m.released AS released ORDER BY m.title LIMIT 20",
              settings: {
                title: "Movies (multi-rule)",
                clickAction: {
                  type: "set-parameter",
                  rules: [
                    {
                      id: "rule-title",
                      triggerColumn: "title",
                      type: "set-parameter",
                      parameterMapping: {
                        parameterName: "param_movie",
                        sourceField: "title",
                      },
                    },
                    {
                      id: "rule-year",
                      triggerColumn: "released",
                      type: "set-parameter",
                      parameterMapping: {
                        parameterName: "param_year",
                        sourceField: "released",
                      },
                    },
                  ],
                },
              },
            },
          ],
          gridLayout: [{ i: "mr-w1", x: 0, y: 0, w: 12, h: 6 }],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("multi-rule table: clicking different columns sets different parameters", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createMultiRuleDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      // Wait for table to load
      const titleCell = page.locator("td").filter({ hasText: "Apollo 13" });
      await expect(titleCell.first()).toBeVisible({ timeout: 15_000 });

      // Both title and released columns expose clickable buttons (#980)
      const titleBadge = titleCell.first().locator("button");
      await expect(titleBadge).toBeVisible();

      const yearCell = page.locator("td").filter({ hasText: "1995" });
      await expect(yearCell.first().locator("button")).toBeVisible();

      // Click title column — should set param_movie
      await titleCell.first().click();
      await expect(filterStrip(page)).toBeVisible({ timeout: 5_000 });

      // Reset
      await filterStrip(page)
        .getByRole("button", { name: "Clear all" })
        .click();
      await expect(filterStrip(page)).not.toBeVisible({ timeout: 5_000 });

      // Click year column — should set param_year
      await yearCell.first().click();
      await expect(filterStrip(page)).toBeVisible({ timeout: 5_000 });
    } finally {
      await cleanup();
    }
  });

  test("an action cell in a numeric column stays right-aligned under its header (#2406)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createMultiRuleDashboard(page.request);

    try {
      await page.goto(`/${id}`);
      const yearCell = page
        .locator("tbody td")
        .filter({ hasText: "1995" })
        .first();
      await expect(yearCell).toBeVisible({ timeout: 30_000 });
      const gap = await yearCell.evaluate((td) => {
        const cs = getComputedStyle(td);
        // The text itself, not the button box: the old full-width button was
        // flush right while its text sat left.
        const range = document.createRange();
        range.selectNodeContents(td.querySelector("button")!);
        const text = range.getBoundingClientRect();
        return {
          align: cs.textAlign,
          // distance from the text's right edge to the cell's content edge
          gap:
            td.getBoundingClientRect().right -
            parseFloat(cs.paddingRight) -
            text.right,
        };
      });
      expect(gap.align).toBe("right");
      expect(Math.abs(gap.gap)).toBeLessThan(1);
    } finally {
      await cleanup();
    }
  });
});

test.describe("Filter line chips (#2252)", () => {
  test("removing a chip clears that parameter and the widget that needs it waits again", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const res = await page.request.post("/api/dashboards", {
      data: { name: `Chip ${uid()}` },
    });
    expect(res.ok()).toBe(true);
    const { id } = (await res.json()).data;
    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-chip",
          title: "Main",
          widgets: [
            {
              id: "chip-src",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) RETURN m.title AS title ORDER BY m.title LIMIT 20",
              settings: {
                title: "Pick a movie",
                clickAction: {
                  type: "set-parameter",
                  rules: [
                    {
                      id: "rule-title",
                      triggerColumn: "title",
                      type: "set-parameter",
                      parameterMapping: {
                        parameterName: "movie",
                        sourceField: "title",
                      },
                    },
                  ],
                },
              },
            },
            {
              id: "chip-dep",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) WHERE m.title = $param_movie RETURN m.released AS released",
              settings: { title: "Needs a movie" },
            },
          ],
          gridLayout: [
            { i: "chip-src", x: 0, y: 0, w: 6, h: 6 },
            { i: "chip-dep", x: 6, y: 0, w: 6, h: 6 },
          ],
        },
      ],
    };
    const putRes = await page.request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    expect(putRes.ok()).toBe(true);

    try {
      await page.goto(`/${id}`);
      const dependent = page.locator('[data-widget-id="chip-dep"]');
      await expect(dependent).toContainText(/Waiting for |to see this\./, {
        timeout: 15_000,
      });

      await page.locator("td").filter({ hasText: "Apollo 13" }).first().click();
      const line = filterStrip(page);
      await expect(line).toContainText("Movie: Apollo 13", {
        timeout: 10_000,
      });
      await expect(dependent.getByRole("cell", { name: "1995" })).toBeVisible({
        timeout: 15_000,
      });

      await line.getByRole("button", { name: "Remove Movie filter" }).click();
      await expect(line).toHaveCount(0);
      await expect(dependent).toContainText(/Waiting for |to see this\./, {
        timeout: 10_000,
      });
    } finally {
      await page.request.delete(`/api/dashboards/${id}`);
    }
  });

  test("clicking a chip's sentence scrolls to and rings the widget that set it", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const res = await page.request.post("/api/dashboards", {
      data: { name: `Chip jump ${uid()}` },
    });
    expect(res.ok()).toBe(true);
    const { id } = (await res.json()).data;
    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-jump",
          title: "Main",
          widgets: [
            {
              id: "jump-spacer",
              chartType: "markdown",
              connectionId: "",
              query: "",
              settings: {
                title: "Spacer",
                chartOptions: { content: "## Far above" },
              },
            },
            {
              id: "jump-src",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) RETURN m.title AS title ORDER BY m.title LIMIT 20",
              settings: {
                title: "Far below",
                clickAction: {
                  type: "set-parameter",
                  rules: [
                    {
                      id: "rule-title",
                      triggerColumn: "title",
                      type: "set-parameter",
                      parameterMapping: {
                        parameterName: "movie",
                        sourceField: "title",
                      },
                    },
                  ],
                },
              },
            },
          ],
          gridLayout: [
            { i: "jump-spacer", x: 0, y: 0, w: 12, h: 16 },
            { i: "jump-src", x: 0, y: 16, w: 12, h: 6 },
          ],
        },
      ],
    };
    const putRes = await page.request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    expect(putRes.ok()).toBe(true);

    try {
      await page.goto(`/${id}`);
      const source = page.locator('[data-widget-id="jump-src"]');
      const cell = source.locator("td").filter({ hasText: "Apollo 13" });
      await cell.first().scrollIntoViewIfNeeded();
      await cell.first().click();
      const line = filterStrip(page);
      await expect(line).toContainText("Movie: Apollo 13", {
        timeout: 10_000,
      });

      // Back at the top the source is off screen.
      await page.evaluate(() => {
        const m = document.querySelector("main");
        if (m) m.scrollTop = 0;
      });
      const viewportHeight = page.viewportSize()!.height;
      await expect
        .poll(async () => (await source.boundingBox())!.y)
        .toBeGreaterThan(viewportHeight);

      await line.getByRole("button", { name: "Movie: Apollo 13" }).click();
      await expect
        .poll(
          async () => {
            const box = await source.boundingBox();
            return box !== null && box.y >= 0 && box.y < viewportHeight;
          },
          { timeout: 10_000 },
        )
        .toBe(true);
      await expect(source).toHaveClass(/widget-highlight/);
    } finally {
      await page.request.delete(`/api/dashboards/${id}`);
    }
  });
});

// ── Parameter type injection tests ─────────────────────────────────────────
// Cover parameter types that have Vitest coverage but no E2E testing:
// date, date-range, date-relative, number-range, multi-select, cascading-select

test.describe("Date parameter widget", () => {
  async function createDateParamDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `Date Param ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-date",
          title: "Main",
          widgets: [
            {
              id: "date-param",
              chartType: "parameter-select",
              connectionId: "",
              query: "",
              settings: {
                title: "Date",
                chartOptions: {
                  parameterType: "date",
                  parameterName: "test_date",
                },
              },
            },
            {
              id: "date-table",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) RETURN m.title AS title, m.released AS year ORDER BY m.released LIMIT 5",
              settings: {
                title: "Movies (date: $param_test_date)",
                chartOptions: {},
              },
            },
          ],
          gridLayout: [
            { i: "date-param", x: 0, y: 0, w: 4, h: 3 },
            { i: "date-table", x: 4, y: 0, w: 8, h: 5 },
          ],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("date picker widget renders and allows date selection", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createDateParamDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      // Wait for the date picker widget to render
      await expect(page.getByText("Pick a date…")).toBeVisible({
        timeout: 15_000,
      });
      // Until a date is picked the title names the parameter in words (#2214)
      await expect(
        page.getByRole("heading", {
          name: "Movies (date: [Date])",
          exact: true,
        }),
      ).toBeVisible();

      // Open the calendar popover
      await page.getByText("Pick a date…").click();

      // The calendar popover should render day cells
      await expect(page.locator("[role='gridcell']").first()).toBeVisible({
        timeout: 5_000,
      });

      // Click a day in the calendar
      await page
        .locator("[role='gridcell']")
        .filter({ hasNotText: "" })
        .nth(10)
        .click();

      // After selecting, the "Pick a date…" placeholder should be replaced with a formatted date
      await expect(page.getByText("Pick a date…")).not.toBeVisible({
        timeout: 5_000,
      });
      // Verify the selected date displays in "MMM d, yyyy" format
      await expect(page.getByText(/^\w{3} \d{1,2}, \d{4}$/)).toBeVisible();

      // The title should interpolate the parameter value
      await expect(
        page.getByRole("heading", {
          name: "Movies (date: [Test date])",
          exact: true,
        }),
      ).not.toBeVisible({
        timeout: 5_000,
      });
    } finally {
      await cleanup();
    }
  });
});

test.describe("Date-range parameter widget", () => {
  async function createDateRangeParamDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `DateRange Param ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-drange",
          title: "Main",
          widgets: [
            {
              id: "drange-param",
              chartType: "parameter-select",
              connectionId: "",
              query: "",
              settings: {
                title: "Date Range",
                chartOptions: {
                  parameterType: "date-range",
                  parameterName: "test_daterange",
                },
              },
            },
          ],
          gridLayout: [{ i: "drange-param", x: 0, y: 0, w: 6, h: 3 }],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("date-range picker renders and allows preset selection", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createDateRangeParamDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      // Wait for the date-range picker widget to render
      await expect(page.getByText("Pick a date range…")).toBeVisible({
        timeout: 15_000,
      });

      // Open the calendar popover
      await page.getByText("Pick a date range…").click();

      // The preset sidebar should show "Last 7 days" button
      const preset = page.getByRole("button", { name: "Last 7 days" });
      await expect(preset).toBeVisible({ timeout: 5_000 });

      // Click the "Last 7 days" preset
      await preset.click();

      // After selection, the placeholder should be replaced with a date range
      // Format: "MMM d, yyyy – MMM d, yyyy"
      await expect(page.getByText("Pick a date range…")).not.toBeVisible({
        timeout: 5_000,
      });
      await expect(
        page.getByText(/^\w{3} \d{1,2}, \d{4}\s*–\s*\w{3} \d{1,2}, \d{4}$/),
      ).toBeVisible();

      // Clear button should appear
      const clearBtn = page.getByRole("button", {
        name: "Clear Date Range",
        exact: true,
      });
      await expect(clearBtn).toBeVisible();

      // Click clear to reset
      await clearBtn.click();
      await expect(page.getByText("Pick a date range…")).toBeVisible({
        timeout: 5_000,
      });
    } finally {
      await cleanup();
    }
  });
});

test.describe("Date-relative parameter widget", () => {
  async function createDateRelativeParamDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `DateRelative Param ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-drel",
          title: "Main",
          widgets: [
            {
              id: "drel-param",
              chartType: "parameter-select",
              connectionId: "",
              query: "",
              settings: {
                title: "Relative Date",
                chartOptions: {
                  parameterType: "date-relative",
                  parameterName: "test_reldate",
                },
              },
            },
          ],
          gridLayout: [{ i: "drel-param", x: 0, y: 0, w: 12, h: 3 }],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("date-relative picker renders preset buttons and supports toggle", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createDateRelativeParamDashboard(
      page.request,
    );

    try {
      await page.goto(`/${id}`);

      // Scope to the widget card to avoid collision with parameter bar tags
      const card = page.getByTestId("widget-card");

      // Wait for the relative date presets (a segmented control) to render
      const todayBtn = card.getByRole("radio", { name: "Today", exact: true });
      await expect(todayBtn).toBeVisible({ timeout: 15_000 });

      // All presets should be visible
      await expect(
        card.getByRole("radio", { name: "Yesterday", exact: true }),
      ).toBeVisible();
      await expect(
        card.getByRole("radio", { name: "Last 7 days", exact: true }),
      ).toBeVisible();
      await expect(
        card.getByRole("radio", { name: "Last 30 days", exact: true }),
      ).toBeVisible();
      await expect(
        card.getByRole("radio", { name: "This month", exact: true }),
      ).toBeVisible();
      await expect(
        card.getByRole("radio", { name: "This year", exact: true }),
      ).toBeVisible();

      // Initially none should be active
      await expect(todayBtn).toHaveAttribute("aria-checked", "false");

      // Click "Today" — should become active
      await todayBtn.click();
      await expect(todayBtn).toHaveAttribute("aria-checked", "true");

      // Click "Today" again — a radio stays selected
      await todayBtn.click();
      await expect(todayBtn).toHaveAttribute("aria-checked", "true");

      // Click "Last 7 days" — should become active
      const last7 = card.getByRole("radio", {
        name: "Last 7 days",
        exact: true,
      });
      await last7.click();
      await expect(last7).toHaveAttribute("aria-checked", "true");
      // "Today" is no longer the selected preset
      await expect(todayBtn).toHaveAttribute("aria-checked", "false");
    } finally {
      await cleanup();
    }
  });
});

test.describe("Number-range parameter widget", () => {
  async function createNumberRangeParamDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `NumRange Param ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-numrange",
          title: "Main",
          widgets: [
            {
              id: "numrange-param",
              chartType: "parameter-select",
              connectionId: "",
              query: "",
              settings: {
                title: "Year Range",
                chartOptions: {
                  parameterType: "number-range",
                  parameterName: "test_numrange",
                  rangeMin: 1900,
                  rangeMax: 2020,
                  rangeStep: 1,
                },
              },
            },
          ],
          gridLayout: [{ i: "numrange-param", x: 0, y: 0, w: 6, h: 3 }],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("number-range slider renders inputs and supports interaction", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createNumberRangeParamDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      // Wait for the number-range widget to render — min/max inputs
      const minInput = page.getByRole("spinbutton", {
        name: "Year Range minimum",
        exact: true,
      });
      const maxInput = page.getByRole("spinbutton", {
        name: "Year Range maximum",
        exact: true,
      });
      await expect(minInput).toBeVisible({ timeout: 15_000 });
      await expect(maxInput).toBeVisible();

      // Default values should match rangeMin/rangeMax
      await expect(minInput).toHaveValue("1900");
      await expect(maxInput).toHaveValue("2020");

      // Change the min input — should trigger parameter set and show the strip.
      await minInput.fill("1950");
      await expect(
        filterStrip(page).getByRole("button", { name: "Clear all" }),
      ).toBeVisible({ timeout: 5_000 });

      // Change the max input
      await maxInput.fill("2000");
      await expect(maxInput).toHaveValue("2000");

      // Click Reset — should clear the range (the strip goes)
      await filterStrip(page)
        .getByRole("button", { name: "Clear all" })
        .click();
      await expect(
        filterStrip(page).getByRole("button", { name: "Clear all" }),
      ).not.toBeVisible({ timeout: 5_000 });
    } finally {
      await cleanup();
    }
  });
});

test.describe("Multi-select parameter widget", () => {
  async function createMultiSelectParamDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `MultiSelect Param ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-multiselect",
          title: "Main",
          widgets: [
            {
              id: "multiselect-param",
              chartType: "parameter-select",
              connectionId: "conn-neo4j-001",
              query: "",
              settings: {
                title: "Person",
                chartOptions: {
                  parameterType: "multi-select",
                  parameterName: "test_people",
                  seedQuery:
                    "MATCH (p:Person) RETURN p.name AS value, p.name AS label ORDER BY p.name LIMIT 10",
                },
              },
            },
            {
              id: "multiselect-table",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) WHERE p.name IN $param_test_people RETURN p.name AS person, m.title AS movie ORDER BY p.name LIMIT 20",
              settings: {
                title: "Filmography",
                chartOptions: {},
              },
            },
          ],
          gridLayout: [
            { i: "multiselect-param", x: 0, y: 0, w: 4, h: 3 },
            { i: "multiselect-table", x: 4, y: 0, w: 8, h: 5 },
          ],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("multi-select widget renders and allows selecting multiple values", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createMultiSelectParamDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      // Wait for the multi-select widget to load its options
      await expect(page.getByText("Select values…")).toBeVisible({
        timeout: 15_000,
      });

      // Open the multi-select dropdown
      await page.getByText("Select values…").click();

      // Options should load from the seed query
      await expect(page.getByRole("option").first()).toBeVisible({
        timeout: 10_000,
      });

      // Select the first option
      await page.getByRole("option").first().click();

      // Select the second option (dropdown stays open for multi-select)
      await page.getByRole("option").nth(1).click();

      // Close the dropdown by pressing Escape
      await page.keyboard.press("Escape");

      // "Select values…" placeholder should be gone — values are now selected
      await expect(page.getByText("Select values…")).not.toBeVisible({
        timeout: 5_000,
      });

      // The × named after the card's title appears (confirms values are selected)
      await expect(
        page.getByRole("button", { name: "Clear Person", exact: true }),
      ).toBeVisible();

      // The dependent table should re-execute without errors
      await expect(page.locator("text=Query Failed")).not.toBeVisible({
        timeout: 10_000,
      });
    } finally {
      await cleanup();
    }
  });

  // #2275: the remove button is its own button, so one value can be removed.
  test("a remove button drops one value and the widget re-queries with the rest", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createMultiSelectParamDashboard(page.request);

    try {
      await page.goto(`/${id}`);
      await page.getByText("Select values…").click({ timeout: 15_000 });
      const first = page.getByRole("option").first();
      await expect(first).toBeVisible({ timeout: 10_000 });
      await first.click();
      await page.getByRole("option").nth(1).click();
      await page.keyboard.press("Escape");

      // Two chips, each with its own named remove button.
      const removes = page
        .getByRole("combobox")
        .locator("xpath=..")
        .getByRole("button", { name: /^Remove / });
      await expect(removes).toHaveCount(2);
      const keptName = (await removes
        .nth(1)
        .getAttribute("aria-label"))!.replace("Remove ", "");
      const removedName = (await removes
        .nth(0)
        .getAttribute("aria-label"))!.replace("Remove ", "");

      const requery = page.waitForRequest((r) => {
        if (!r.url().endsWith("/api/query") || r.method() !== "POST") {
          return false;
        }
        const params = r.postDataJSON()?.params?.param_test_people;
        return JSON.stringify(params) === JSON.stringify([keptName]);
      });
      await page
        .getByRole("button", { name: `Remove ${removedName}`, exact: true })
        .click();
      await requery;

      await expect(removes).toHaveCount(1);
      await expect(
        page.getByRole("button", {
          name: `Remove ${keptName}`,
          exact: true,
        }),
      ).toBeVisible();
    } finally {
      await cleanup();
    }
  });
});

test.describe("Cascading-select parameter widget", () => {
  async function createCascadingSelectDashboard(
    request: import("@playwright/test").APIRequestContext,
    parentOptional = false,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `Cascading Param ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-cascade",
          title: "Main",
          widgets: [
            {
              id: "cascade-parent",
              chartType: "parameter-select",
              connectionId: "conn-neo4j-001",
              query: "",
              settings: {
                title: "Director",
                chartOptions: {
                  parameterType: "select",
                  parameterName: "test_director",
                  ...(parentOptional && { optional: true }),
                  seedQuery:
                    "MATCH (p:Person)-[:DIRECTED]->(m:Movie) RETURN DISTINCT p.name AS value, p.name AS label ORDER BY p.name",
                },
              },
            },
            {
              id: "cascade-child",
              chartType: "parameter-select",
              connectionId: "conn-neo4j-001",
              query: "",
              settings: {
                title: "Movie by Director",
                chartOptions: {
                  // Cascading is a select that names a parent (#1360).
                  parameterType: "select",
                  parameterName: "test_dir_movie",
                  parentParameterName: "test_director",
                  seedQuery:
                    "MATCH (p:Person)-[:DIRECTED]->(m:Movie) WHERE ($param_test_director IS NULL OR p.name = $param_test_director) RETURN m.title AS value, m.title AS label ORDER BY m.title",
                },
              },
            },
            {
              id: "cascade-table",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) WHERE m.title = $param_test_dir_movie RETURN p.name AS actor, r.roles AS roles",
              settings: {
                title: "Cast",
                chartOptions: {},
              },
            },
          ],
          gridLayout: [
            { i: "cascade-parent", x: 0, y: 0, w: 4, h: 2 },
            { i: "cascade-child", x: 4, y: 0, w: 4, h: 2 },
            { i: "cascade-table", x: 0, y: 2, w: 12, h: 4 },
          ],
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  test("cascading-select depends on parent and re-fetches options", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createCascadingSelectDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      // Wait for the parent select widget to load
      await expect(page.getByText("Pick a director…")).toBeVisible({
        timeout: 15_000,
      });

      // The cascading child should show "Select Director first…"
      await expect(page.getByText("Select Director first…")).toBeVisible();

      // The dependency hint should be visible
      await expect(
        page.getByText("Filtered by Director", { exact: true }),
      ).toBeVisible();

      // #2523: both titled cards sit in one row and their fields start at the
      // same height; the hint is under the dependent field.
      const parentField = page
        .locator('[data-widget-id="cascade-parent"]')
        .getByRole("combobox");
      const childField = page
        .locator('[data-widget-id="cascade-child"]')
        .getByRole("combobox");
      const parentBox = await parentField.boundingBox();
      const childBox = await childField.boundingBox();
      expect(childBox!.y).toBeCloseTo(parentBox!.y, 0);
      const hintBox = await page
        .getByText("Filtered by Director", { exact: true })
        .boundingBox();
      expect(hintBox!.y).toBeGreaterThan(childBox!.y + childBox!.height - 1);

      // Select a director from the parent dropdown
      await page.getByText("Pick a director…").click();
      await expect(async () => {
        await page.getByRole("option").first().click({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });

      // After selecting the parent, the child should no longer show the
      // "Select Director first…" placeholder — it should either show
      // "Pick a movie by director…" (options loaded) or be loading
      await expect(page.getByText("Select Director first…")).not.toBeVisible({
        timeout: 10_000,
      });

      // The cascading child should now show "Pick a movie by director…"
      await expect(page.getByText("Pick a movie by director…")).toBeVisible({
        timeout: 10_000,
      });

      // Select a movie from the cascading child
      await page.getByText("Pick a movie by director…").click();
      await expect(async () => {
        await page.getByRole("option").first().click({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });

      // The dependent table should execute without errors
      await expect(page.locator("text=Query Failed")).not.toBeVisible({
        timeout: 10_000,
      });
    } finally {
      await cleanup();
    }
  });

  // #1951: the child's seed query references $param_test_director. Test Seed
  // Query binds the parent's dashboard value, as the dashboard does, and
  // without one it does not run and says why.
  async function openChildEditor(page: import("@playwright/test").Page) {
    const card = page.locator("[data-widget-id='cascade-child']");
    await card.hover();
    await card.getByRole("button", { name: "Widget actions" }).click();
    await page.getByRole("menuitem", { name: "Edit Widget" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Widget" });
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    return dialog;
  }

  test("Test Seed Query waits for the cascade parent's dashboard value (#1951)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createCascadingSelectDashboard(page.request);

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible();
      await expect(page.getByText("Select Director first…")).toBeVisible({
        timeout: 15_000,
      });

      const dialog = await openChildEditor(page);
      await expect(
        dialog.getByText("Pick a test_director value on the dashboard first"),
      ).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Test Seed Query" }),
      ).toBeDisabled();
      // The preview waits for the parent too.
      await expect(
        dialog
          .getByTestId("param-preview")
          .getByText("Select Test director first…"),
      ).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  test("Test Seed Query runs while an optional cascade parent is empty (#2694)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createCascadingSelectDashboard(
      page.request,
      true,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible();
      const dialog = await openChildEditor(page);
      const testSeed = dialog.getByRole("button", {
        name: "Test Seed Query",
        exact: true,
      });
      await expect(testSeed).toBeEnabled();
      await testSeed.click();
      await expect(
        dialog.getByText(/^\d+ options? loaded — see preview$/),
      ).toBeVisible({ timeout: 15_000 });
      // The preview does not wait for the parent either.
      await expect(
        dialog
          .getByTestId("param-preview")
          .getByText("Select Test director first…", { exact: true }),
      ).toHaveCount(0);
      await expect(dialog.locator("p.text-destructive")).toHaveCount(0);
    } finally {
      await cleanup();
    }
  });

  test("Test Seed Query binds the cascade parent's dashboard value (#1951)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createCascadingSelectDashboard(page.request);

    try {
      await page.goto(`/${id}`);
      const child = page.locator("[data-widget-id='cascade-child']");
      await expect(child.getByText("Select Director first…")).toBeVisible({
        timeout: 15_000,
      });

      // Pick a director on the dashboard.
      await page.getByText("Pick a director…").click();
      await expect(async () => {
        await page.getByRole("option").first().click({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });
      // The child's options loaded: the parent's value is in the store.
      await expect(child.getByText("Pick a movie by director…")).toBeVisible({
        timeout: 15_000,
      });

      // Into edit mode in-app, so the dashboard's values stay in the store.
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });

      const dialog = await openChildEditor(page);
      const testSeed = dialog.getByRole("button", { name: "Test Seed Query" });
      await expect(testSeed).toBeEnabled();
      await testSeed.click();

      await expect(
        dialog.getByText(/^\d+ options? loaded — see preview$/),
      ).toBeVisible({ timeout: 15_000 });
      // The preview opens on the options the test loaded.
      await expect(
        dialog.getByTestId("param-preview").getByText("Select a value…"),
      ).toBeVisible();
      // Positive end state first (#1748); then no seed error beside it.
      await expect(dialog.locator("p.text-destructive")).toHaveCount(0);
    } finally {
      await cleanup();
    }
  });
});

// #2043: a searchable selector whose seed filters on $param_search gets it on
// the dashboard ("" before anything is typed); Test Seed Query sends it too.
test.describe("Test Seed Query — a seed that filters on $param_search (#2043)", () => {
  async function createSearchingSeedDashboard(
    request: import("@playwright/test").APIRequestContext,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `Search Seed ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;
    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-search",
          title: "Main",
          widgets: [
            {
              id: "search-select",
              chartType: "parameter-select",
              connectionId: "conn-neo4j-001",
              query: "",
              settings: {
                title: "Person",
                chartOptions: {
                  parameterType: "select",
                  parameterName: "test_person",
                  searchable: true,
                  seedQuery:
                    "MATCH (p:Person) WHERE $param_search = '' OR toLower(p.name) CONTAINS toLower($param_search) RETURN p.name AS value, p.name AS label ORDER BY p.name LIMIT 20",
                },
              },
            },
          ],
          gridLayout: [{ i: "search-select", x: 0, y: 0, w: 4, h: 2 }],
        },
      ],
    };
    const cleanup = async () => {
      await request.delete(`/api/dashboards/${id}`);
    };
    // Past this point the dashboard exists: a failed setup deletes it too.
    try {
      const putRes = await request.put(`/api/dashboards/${id}`, {
        data: { layoutJson: layout },
      });
      if (!putRes.ok())
        throw new Error(`Update dashboard failed: ${putRes.status()}`);
    } catch (e) {
      await cleanup();
      throw e;
    }
    return { id, cleanup };
  }

  test("Test Seed Query sends param_search, so the seed loads (#2043)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createSearchingSeedDashboard(page.request);

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible({ timeout: 15_000 });

      const card = page.locator("[data-widget-id='search-select']");
      await card.hover();
      await card.getByRole("button", { name: "Widget actions" }).click();
      await page.getByRole("menuitem", { name: "Edit Widget" }).click();
      const dialog = page.getByRole("dialog", { name: "Edit Widget" });
      await expect(dialog).toBeVisible({ timeout: 10_000 });

      await dialog.getByRole("button", { name: "Test Seed Query" }).click();
      // Positive end state first (#1748); then no seed error beside it.
      await expect(
        dialog.getByText(/^\d+ options? loaded — see preview$/),
      ).toBeVisible({ timeout: 15_000 });
      await expect(dialog.locator("p.text-destructive")).toHaveCount(0);
    } finally {
      await cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// Action rules — multi-rule editor (extended coverage)
// ---------------------------------------------------------------------------

test.describe("Action rules — multi-rule editor", () => {
  test("should add multiple action rules and configure navigate-to-page", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(60_000);
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Multi Action ${uid()}`,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible({ timeout: 15_000 });

      // Add a second page for navigate-to-page
      await page.getByRole("button", { name: "Add page" }).click();
      await expect(page.getByText("Page 2")).toBeVisible({ timeout: 5_000 });

      // Add a table widget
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

      // Wait for editor to be ready after connection selection
      await expect(
        dialog.locator("[data-testid='codemirror-container']"),
      ).toBeVisible({
        timeout: 5_000,
      });

      // Write query and run
      await typeInEditor(
        dialog,
        page,
        "MATCH (m:Movie) RETURN m.title AS title, m.released AS released LIMIT 10",
      );
      await expect(
        dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
      ).toBeEnabled({ timeout: 10_000 });
      await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();
      await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });

      // Navigate to Advanced tab and enable click action
      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await dialog.getByLabel("Click action").click();

      // Add first rule inline — change to "Open page"
      await dialog.getByRole("button", { name: "Add rule" }).click();
      const rule1 = dialog.getByRole("group", { name: "Rule 1" });
      await expect(rule1).toBeVisible();

      await rule1.getByRole("radio", { name: "Open page" }).click();

      // Should show the Page selector
      await expect(rule1.getByRole("combobox", { name: "Page" })).toBeVisible({
        timeout: 5_000,
      });

      // Add second rule
      await dialog.getByRole("button", { name: "Add rule" }).click();
      await expect(dialog.getByRole("group", { name: "Rule 2" })).toBeVisible();
      await expect(
        dialog.getByRole("group", { name: /^Rule \d+$/ }),
      ).toHaveCount(2);

      await cancelAndDiscard(page, dialog);
    } finally {
      await cleanup();
    }
  });

  test("should delete an action rule", async ({ authPage, page }) => {
    test.setTimeout(60_000);
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Delete Action ${uid()}`,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible({ timeout: 15_000 });

      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });

      await dialog
        .getByRole("combobox", { name: "Connection", exact: true })
        .click();
      await page.getByRole("option").first().click();

      // Wait for editor to be ready after connection selection
      await expect(
        dialog.locator("[data-testid='codemirror-container']"),
      ).toBeVisible({
        timeout: 5_000,
      });

      await typeInEditor(
        dialog,
        page,
        "MATCH (m:Movie) RETURN m.title AS title, m.released AS released LIMIT 5",
      );
      await expect(
        dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
      ).toBeEnabled({ timeout: 10_000 });
      await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();
      await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });

      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await dialog.getByLabel("Click action").click();

      // Add 2 rules
      await dialog.getByRole("button", { name: "Add rule" }).click();
      await expect(dialog.getByRole("group", { name: "Rule 1" })).toBeVisible();
      await dialog.getByRole("button", { name: "Add rule" }).click();
      await expect(dialog.getByRole("group", { name: "Rule 2" })).toBeVisible();

      // Delete Rule 1
      await dialog.getByRole("button", { name: "Delete rule 1" }).click();

      // Should now show only 1 rule
      await expect(
        dialog.getByRole("group", { name: /^Rule \d+$/ }),
      ).toHaveCount(1);
      await expect(dialog.getByRole("group", { name: "Rule 1" })).toBeVisible();

      await cancelAndDiscard(page, dialog);
    } finally {
      await cleanup();
    }
  });

  test("should show trigger column selector for table type", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(60_000);
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Trigger Col ${uid()}`,
    );

    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible({ timeout: 15_000 });

      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });

      // Select Data Table
      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "Data Table" }).click();
      await dialog
        .getByRole("combobox", { name: "Connection", exact: true })
        .click();
      await page.getByRole("option").first().click();

      // Wait for editor to be ready after connection selection
      await expect(
        dialog.locator("[data-testid='codemirror-container']"),
      ).toBeVisible({
        timeout: 5_000,
      });

      await typeInEditor(
        dialog,
        page,
        "MATCH (m:Movie) RETURN m.title AS title, m.released AS released LIMIT 5",
      );
      await expect(
        dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
      ).toBeEnabled({ timeout: 10_000 });
      await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();
      await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });

      await dialog.getByRole("tab", { name: "Behavior" }).click();
      await dialog.getByLabel("Click action").click();

      // Add a rule — table type should show "Column"
      await dialog.getByRole("button", { name: "Add rule" }).click();
      await expect(
        dialog.getByRole("group", { name: "Rule 1" }).getByText("Column", {
          exact: true,
        }),
      ).toBeVisible({ timeout: 5_000 });
      // A table rule has "Value from" too, and it starts on the clicked cell (#2624)
      await expect(
        dialog
          .getByRole("group", { name: "Rule 1", exact: true })
          .getByRole("combobox", { name: "Value from", exact: true }),
      ).toHaveText("Clicked cell");

      await cancelAndDiscard(page, dialog);
    } finally {
      await cleanup();
    }
  });
});

test.describe("Preview Run button", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("Run button is visible in preview column from all tabs", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Preview Run ${uid()}`,
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();

    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select connection
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    // Run button should be visible on Data tab
    const runButton = dialog.getByRole("button", { name: "Run" });
    // There may be two Run buttons (one in query editor, one in preview column)
    // The preview column one should always be visible
    await expect(runButton.first()).toBeVisible();

    // Switch to Style tab — Run button in preview column should still be visible
    await dialog.getByRole("tab", { name: "Style" }).click();
    await expect(runButton.first()).toBeVisible();

    // Switch to Advanced tab — Run button in preview column should still be visible
    await dialog.getByRole("tab", { name: "Behavior" }).click();
    await expect(runButton.first()).toBeVisible();

    await cancelAndDiscard(page, dialog);
  });
});

test.describe("Filter line appears with the first filter and leaves with the last", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("a filter shows the line, removing it hides the line", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);

    // Create a dashboard via API with a click-action table widget
    const res = await page.request.post("/api/dashboards", {
      data: { name: `FilterToggle ${uid()}` },
    });
    const { id } = (await res.json()).data;
    dashboardCleanup = async () => {
      await page.request.delete(`/api/dashboards/${id}`);
    };

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "p1",
          title: "Main",
          widgets: [
            {
              id: "w1",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (m:Movie) RETURN m.title AS title, m.released AS released ORDER BY m.title LIMIT 10",
              settings: {
                title: "Movies",
                clickAction: {
                  type: "set-parameter" as const,
                  parameterMapping: {
                    parameterName: "selected_movie",
                    sourceField: "",
                  },
                },
              },
            },
          ],
          gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 6 }],
        },
      ],
    };
    await page.request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });

    // Navigate to view mode
    await page.goto(`/${id}`);
    await expect(
      page.getByRole("heading", { name: "Movies", exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // Wait for table data to load and click a cell to set a parameter
    const firstCell = page.locator("td").first();
    await expect(firstCell).toBeVisible({ timeout: 15_000 });
    await firstCell.click();

    // The filter line appears with the first filter and has no toggle...
    const line = filterStrip(page);
    await expect(line).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByRole("button", { name: /Hide parameters|Show parameters/ }),
    ).toHaveCount(0);

    // ...and leaves with the last one.
    await line.getByRole("button", { name: /^Remove .* filter$/ }).click();
    await expect(line).toHaveCount(0);
  });
});

test.describe("Param-select searchable default", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("param-select defaults to searchable (Command popover with search input)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Searchable Default ${uid()}`,
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();

    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select "Parameter Selector" chart type
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Parameter Selector" }).click();

    // Select Neo4j connection
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    // Fill seed query
    await dialog
      .getByRole("textbox", { name: "Seed Query", exact: true })
      .fill(
        "MATCH (m:Movie) RETURN DISTINCT m.released ORDER BY m.released LIMIT 10",
      );

    // Set parameter name
    const paramInput = dialog.getByLabel("Parameter Name");
    await expect(paramInput).toBeVisible({ timeout: 5_000 });
    await paramInput.fill("year_searchable_default");

    // Add widget WITHOUT toggling the searchable option — it should be on by default
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // The widget should render a combobox button (searchable ParamSelector),
    // not a basic Radix Select trigger.
    // The combobox button is rendered by ParamSelector when searchable=true.
    const combobox = page.getByRole("combobox").last();
    await expect(combobox).toBeVisible({ timeout: 10_000 });
    await combobox.click();

    // The Command popover should show a search input with placeholder "Search…"
    await expect(page.getByPlaceholder("Search\u2026")).toBeVisible({
      timeout: 5_000,
    });
  });
});

test.describe("Parameter collision warning", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Collision ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("shows collision banner when two param-select widgets share the same parameter name", async ({
    page,
  }) => {
    // --- Widget 1: param-select with name "season" ---
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog1 = page.getByRole("dialog", { name: "Add Widget" });
    await dialog1
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Parameter Selector" }).click();
    await dialog1
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await dialog1
      .getByRole("textbox", { name: "Seed Query", exact: true })
      .fill("RETURN 1 AS x");
    const paramInput1 = dialog1.getByLabel("Parameter Name");
    await expect(paramInput1).toBeVisible({ timeout: 5_000 });
    await paramInput1.fill("season");
    await dialog1.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog1).not.toBeVisible();

    // --- Widget 2: param-select with the same name "season" ---
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog2 = page.getByRole("dialog", { name: "Add Widget" });
    await dialog2
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Parameter Selector" }).click();
    await dialog2
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await dialog2
      .getByRole("textbox", { name: "Seed Query", exact: true })
      .fill("RETURN 1 AS x");
    const paramInput2 = dialog2.getByLabel("Parameter Name");
    await expect(paramInput2).toBeVisible({ timeout: 5_000 });
    await paramInput2.fill("season");

    // The collision banner should appear
    await expect(dialog2.getByTestId("param-collision-banner")).toBeVisible({
      timeout: 5_000,
    });
  });
});

/**
 * #1597 / #1598 — a bar chart's click action resolves the RAW query column the
 * editor offered, and a column named `value` means that column, not the
 * clicked bar's number. The first case is the Movie Highlights shape
 * (name/value, Source Field `name`), which must keep setting the actor.
 */
test.describe("Bar click actions resolve raw query columns", () => {
  const cases = [
    {
      label: "the Movie Highlights name column",
      query:
        "MATCH (p:Person {name: 'Keanu Reeves'})-[:ACTED_IN]->(m:Movie) RETURN p.name AS name, count(m) AS value",
      sourceField: "name",
    },
    {
      label: "a category column named value",
      query:
        "MATCH (p:Person {name: 'Keanu Reeves'})-[:ACTED_IN]->(m:Movie) RETURN p.name AS value, count(m) AS films",
      sourceField: "value",
    },
  ];

  for (const c of cases) {
    test(`clicking the bar sets the actor from ${c.label}`, async ({
      authPage,
      page,
    }) => {
      await authPage.login(ALICE.email, ALICE.password);
      const res = await page.request.post("/api/dashboards", {
        data: { name: `Bar click ${uid()}` },
      });
      expect(res.ok()).toBe(true);
      const { id } = (await res.json()).data;

      try {
        const put = await page.request.put(`/api/dashboards/${id}`, {
          data: {
            layoutJson: {
              version: 2,
              pages: [
                {
                  id: "page-bar-click",
                  title: "Bar click",
                  widgets: [
                    {
                      id: "bar-click",
                      chartType: "bar",
                      connectionId: "conn-neo4j-001",
                      query: c.query,
                      settings: {
                        title: "Films per actor (click the bar)",
                        clickAction: {
                          type: "set-parameter",
                          rules: [
                            {
                              id: "rule-actor",
                              type: "set-parameter",
                              parameterMapping: {
                                parameterName: "actor",
                                sourceField: c.sourceField,
                              },
                            },
                          ],
                        },
                      },
                    },
                    {
                      id: "costars",
                      chartType: "table",
                      connectionId: "conn-neo4j-001",
                      query:
                        "MATCH (a:Person {name: $param_actor})-[:ACTED_IN]->(:Movie)<-[:ACTED_IN]-(c:Person) RETURN DISTINCT c.name AS costar ORDER BY costar",
                      settings: { title: "Co-stars" },
                    },
                  ],
                  gridLayout: [
                    { i: "bar-click", x: 0, y: 0, w: 6, h: 5 },
                    { i: "costars", x: 6, y: 0, w: 6, h: 5 },
                  ],
                },
              ],
            },
          },
        });
        expect(put.ok()).toBe(true);

        await page.goto(`/${id}`);
        const canvas = page
          .getByTestId("widget-card")
          .filter({ hasText: "Films per actor" })
          .locator("canvas")
          .first();
        await expect(canvas).toBeVisible({ timeout: 15_000 });

        // One category, so the bar fills the middle of the plot. Retried
        // because the first click can land while the bar is still animating in.
        await expect(async () => {
          const box = await canvas.boundingBox();
          if (!box) throw new Error("bar canvas has no bounding box");
          await canvas.click({
            position: { x: box.width / 2, y: box.height / 2 },
          });
          await expect(filterStrip(page)).toBeVisible({
            timeout: 2_000,
          });
        }).toPass({ timeout: 20_000 });

        // Only the actor's NAME finds co-stars — the film count finds nobody.
        await expect(page.getByText("Carrie-Anne Moss")).toBeVisible({
          timeout: 15_000,
        });
      } finally {
        await page.request.delete(`/api/dashboards/${id}`);
      }
    });
  }
});
