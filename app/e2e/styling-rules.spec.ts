import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  typeInEditor,
  getPreview,
  saveDashboard,
  uid,
  editingCrumb,
  dashboardCrumb,
} from "./fixtures";

// ---------------------------------------------------------------------------
// Styling rules editor — table widget
// ---------------------------------------------------------------------------

test.describe("Styling rules — table widget", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Styling Rules ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  /**
   * Helper: add a table widget, run a query, and navigate to the Advanced tab.
   * Returns the scoped dialog locator.
   */
  async function addTableAndGoToAdvanced(
    page: import("@playwright/test").Page,
  ) {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select Data Table + Neo4j connection
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    // Wait for editor to be ready (connection selection may cause re-render)
    await expect(
      dialog.locator("[data-testid='codemirror-container']"),
    ).toBeVisible({
      timeout: 5_000,
    });

    // Query and run
    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN m.title AS title, m.released AS released LIMIT 10",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({
      timeout: 10_000,
    });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();
    await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });

    // Navigate to Advanced tab
    await dialog.getByRole("tab", { name: "Style" }).click();

    return dialog;
  }

  test("should enable styling, add a rule, and see rule count", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const dialog = await addTableAndGoToAdvanced(page);

    // Enable styling
    await dialog.getByLabel("Rule-based styling").click();
    await expect(
      dialog.getByText("No styling rules configured."),
    ).toBeVisible();

    // Open Styling Rules editor
    await dialog.getByRole("button", { name: "Manage Styling Rules" }).click();

    // Should now show the Styling Rules heading
    await expect(
      page.getByRole("heading", { name: "Styling Rules" }),
    ).toBeVisible();
    await expect(page.getByText("No styling rules yet")).toBeVisible();

    // Add a rule
    await page.getByRole("button", { name: "Add Rule" }).click();
    await expect(page.getByText("Rule 1")).toBeVisible();

    // Verify default operator is <= and fill value
    await expect(page.getByText("<= (less or equal)")).toBeVisible();

    // Fill value for the rule — find the value input inside the rule content
    const valueInput = page.locator("input[type='number']").first();
    await valueInput.fill("2000");

    // Set color via the text input (not color picker)
    const colorInput = page.locator("input[placeholder='#3b82f6']").first();
    await colorInput.fill("#ef4444");

    // Click Done to return to main dialog
    await page.getByRole("button", { name: "Done" }).click();

    // Should return to the main dialog and show rule count
    // Navigate back to Advanced tab
    await dialog.getByRole("tab", { name: "Style" }).click();
    await expect(
      dialog.getByText("1 styling rule(s) configured."),
    ).toBeVisible();
  });

  test("should show between operator with two bound inputs", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const dialog = await addTableAndGoToAdvanced(page);

    // Enable styling and open editor
    await dialog.getByLabel("Rule-based styling").click();
    await dialog.getByRole("button", { name: "Manage Styling Rules" }).click();

    // Add a rule
    await page.getByRole("button", { name: "Add Rule" }).click();
    await expect(page.getByText("Rule 1")).toBeVisible();

    // Change operator to "between"
    await page.getByLabel("Operator").click();
    await page.getByRole("option", { name: "between" }).click();

    // Should show two bound inputs
    await expect(page.getByText("From (min)")).toBeVisible();
    await expect(page.getByText("To (max)")).toBeVisible();

    await page.getByRole("button", { name: "Done" }).click();
  });

  test("should show per-rule column selector for table type", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const dialog = await addTableAndGoToAdvanced(page);

    // Enable styling and open editor
    await dialog.getByLabel("Rule-based styling").click();
    await dialog.getByRole("button", { name: "Manage Styling Rules" }).click();

    // Add a rule so we can see the per-rule column selector
    await page.getByRole("button", { name: "Add Rule" }).click();
    // Each rule should have a "Column" field with per-rule column picker
    await expect(page.getByText("Column")).toBeVisible();
    await expect(page.getByText("Auto (first numeric)")).toBeVisible();

    await page.getByRole("button", { name: "Done" }).click();
  });

  test("should delete a rule", async ({ page }) => {
    test.setTimeout(60_000);
    const dialog = await addTableAndGoToAdvanced(page);

    // Enable styling and open editor
    await dialog.getByLabel("Rule-based styling").click();
    await dialog.getByRole("button", { name: "Manage Styling Rules" }).click();

    // Add 2 rules
    await page.getByRole("button", { name: "Add Rule" }).click();
    await expect(page.getByText("Rule 1")).toBeVisible();
    await page.getByRole("button", { name: "Add Rule" }).click();
    await expect(page.getByText("Rule 2")).toBeVisible();

    // Delete Rule 1
    await page.getByRole("button", { name: "Delete rule 1" }).click();

    // Should now show only 1 rule
    await expect(page.getByText("Rule 2")).not.toBeVisible();
    await expect(page.getByText("Rule 1")).toBeVisible(); // Remaining rule re-indexed

    // Click Done
    await page.getByRole("button", { name: "Done" }).click();

    // Verify rule count
    await dialog.getByRole("tab", { name: "Style" }).click();
    await expect(
      dialog.getByText("1 styling rule(s) configured."),
    ).toBeVisible();
  });

  test("should save widget with styling and verify colored rows", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const dialog = await addTableAndGoToAdvanced(page);

    // Enable styling and open editor
    await dialog.getByLabel("Rule-based styling").click();
    await dialog.getByRole("button", { name: "Manage Styling Rules" }).click();

    // Add a rule: <= 1999 -> red
    await page.getByRole("button", { name: "Add Rule" }).click();
    const valueInput = page.locator("input[type='number']").first();
    await valueInput.fill("1999");
    const colorInput = page.locator("input[placeholder='#3b82f6']").first();
    await colorInput.fill("#ef4444");

    // Done
    await page.getByRole("button", { name: "Done" }).click();

    // Add Widget
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });

    // Save dashboard
    await saveDashboard(page);

    // Navigate to view mode
    await dashboardCrumb(page).click();
    await page.waitForURL(/\/[\w-]+$/, { timeout: 10_000 });

    // The rule is `released <= 1999 -> #ef4444`. Asserting that SOME row has
    // SOME background passed whatever the rule said — wrong colour, wrong
    // rows, inverted condition (#1635). Check the rows the rule names, and
    // the ones it does not.
    const rows = page.locator("[data-testid='widget-card'] tbody tr");
    await expect(rows.first()).toBeVisible({ timeout: 30_000 });

    await expect(async () => {
      const painted = await rows.evaluateAll((trs) =>
        trs.map((tr) => ({
          released: Number(
            (tr.querySelectorAll("td")[1]?.textContent ?? "").replaceAll(
              ",",
              "",
            ),
          ),
          background: getComputedStyle(tr).backgroundColor,
        })),
      );
      expect(painted.length).toBeGreaterThan(1);
      // The fixture has to contain rows on both sides of the boundary, or
      // "every matching row is red" is satisfied by there being none.
      expect(painted.some((r) => r.released <= 1999)).toBe(true);
      expect(painted.some((r) => r.released > 1999)).toBe(true);

      for (const { released, background } of painted) {
        if (released <= 1999) {
          expect(background, `released ${released} should be red`).toBe(
            "rgb(239, 68, 68)",
          );
        } else {
          expect(background, `released ${released} should not be red`).not.toBe(
            "rgb(239, 68, 68)",
          );
        }
      }
    }).toPass({ timeout: 30_000 });
  });
});

// ---------------------------------------------------------------------------
// Styling rules — bar chart
// ---------------------------------------------------------------------------

test.describe("Styling rules — bar chart", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Styling Bar ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("should enable styling for bar chart", async ({ page }) => {
    test.setTimeout(60_000);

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
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    // Query and run
    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN m.title AS label, m.released AS value LIMIT 5",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({
      timeout: 10_000,
    });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();
    await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });

    // Navigate to Advanced tab
    await dialog.getByRole("tab", { name: "Style" }).click();

    // Enable styling
    await dialog.getByLabel("Rule-based styling").click();
    await expect(
      dialog.getByText("No styling rules configured."),
    ).toBeVisible();

    // Open Styling Rules editor
    await dialog.getByRole("button", { name: "Manage Styling Rules" }).click();

    // Add a rule
    await page.getByRole("button", { name: "Add Rule" }).click();
    await expect(page.getByText("Rule 1")).toBeVisible();

    // Per-rule "Column" selector should NOT be visible for bar charts (only tables)
    await expect(page.locator("text=Column").first()).not.toBeVisible();

    // Click Done
    await page.getByRole("button", { name: "Done" }).click();

    // Verify rule count
    await dialog.getByRole("tab", { name: "Style" }).click();
    await expect(
      dialog.getByText("1 styling rule(s) configured."),
    ).toBeVisible();

    // Save without errors
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });
  });
});
