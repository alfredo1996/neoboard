import fs from "node:fs";
import path from "node:path";
import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  saveDashboard,
  typeInEditor,
  uid,
  putPage,
  editingCrumb,
  dashboardCrumb,
} from "./fixtures";
import type { Locator, Page } from "@playwright/test";

/**
 * Click the dashboard crumb to leave edit mode and wait for the URL to drop the /edit
 * suffix. Call it only after `saveDashboard(page)`: the store is clean by
 * then, so the unsaved-changes guard never opens. Clicking its "Leave" would
 * reload the page and abort a save still in flight, which is how these tests
 * used to lose the widgets they had just added (#1767).
 */
async function leaveEditMode(page: Page) {
  await dashboardCrumb(page).click();
  await expect(page).not.toHaveURL(/\/edit$/, { timeout: 15_000 });
}

test.describe("Form widget", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;
  let dashboardId = "";

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Form Widget ${uid()}`,
    );
    dashboardCleanup = cleanup;
    dashboardId = id;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("Form widget shows the config-time write-permission note (#1051)", async ({
    page,
  }) => {
    // Forms are the only write-capable widget. Anyone who can open the
    // dashboard can submit one, and the submit runs its saved query (#1831),
    // so the note tells the author so at config time (#1051).
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();

    await expect(dialog.getByTestId("form-write-permission-note")).toBeVisible({
      timeout: 10_000,
    });
  });

  test("should configure form fields in editor and see preview", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select "Form" chart type
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();

    // Select Neo4j connection
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    // Write a write query
    await typeInEditor(
      dialog,
      page,
      "CREATE (n:FormTestNode {name: $param_name, email: $param_email})",
    );

    // Add first field
    await dialog.getByRole("button", { name: "Add Field" }).click();

    // Fill in label for the first field
    const labelInputs = dialog.getByPlaceholder("e.g. Movie Title");
    await labelInputs.first().fill("Author");

    // Fill in parameter name
    const paramInputs = dialog.getByPlaceholder("e.g. title");
    await paramInputs.first().fill("name");

    // Add second field
    await dialog.getByRole("button", { name: "Add Field" }).click();

    // Fill second field label — second label input
    await labelInputs.nth(1).fill("Message");
    await paramInputs.nth(1).fill("email");

    // A dropdown field offers an Options Query editor named by its label (#2513)
    await dialog
      .getByRole("combobox", { name: "Input Type", exact: true })
      .nth(1)
      .click();
    await page
      .getByRole("option", { name: "Dropdown (Select)", exact: true })
      .click();
    await expect(
      dialog.getByRole("textbox", {
        name: "Options Query (optional)",
        exact: true,
      }),
    ).toBeVisible();
    await dialog
      .getByRole("combobox", { name: "Input Type", exact: true })
      .nth(1)
      .click();
    await page.getByRole("option", { name: "Text", exact: true }).click();

    // Preview should show two labeled placeholders + Submit button
    await expect(dialog.getByText("Author", { exact: true })).toBeVisible({
      timeout: 5_000,
    });
    await expect(dialog.getByText("Message", { exact: true })).toBeVisible({
      timeout: 5_000,
    });
    await expect(dialog.getByRole("button", { name: "Submit" })).toBeVisible();

    // Add the widget (connection + query required)
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();
  });

  test("should render form widget on dashboard after save with formFields", async ({
    page,
  }) => {
    // Add a form widget with explicit fields
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      dialog,
      page,
      "CREATE (n:FormTestNode {firstName: $param_firstName, age: $param_age_min})",
    );

    // Add firstName field
    await dialog.getByRole("button", { name: "Add Field" }).click();
    const labelInputs = dialog.getByPlaceholder("e.g. Movie Title");
    const paramInputs = dialog.getByPlaceholder("e.g. title");
    await labelInputs.first().fill("First Name");
    await paramInputs.first().fill("firstName");

    // Add age field (number-range)
    await dialog.getByRole("button", { name: "Add Field" }).click();
    await labelInputs.nth(1).fill("Age");
    await paramInputs.nth(1).fill("age");

    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();

    // Save the dashboard
    await saveDashboard(page);

    // Navigate to view mode
    await leaveEditMode(page);

    // The form widget should render with the configured fields
    // Fields default to required=true, so the label includes an asterisk "*".
    // Exact text avoids matching the "Page 1" tab or param hints.
    await expect(page.getByText("First Name", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Age", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit" })).toBeVisible();
  });

  test("should submit form widget and see success message", async ({
    page,
  }) => {
    // Add a form widget that creates a temporary node
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      dialog,
      page,
      "CREATE (n:FormE2ETest {name: $param_name}) RETURN n.name AS name",
    );

    // Add a "name" field
    await dialog.getByRole("button", { name: "Add Field" }).click();
    await dialog.getByPlaceholder("e.g. Movie Title").fill("Name");
    await dialog.getByPlaceholder("e.g. title").fill("name");

    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();

    // Save and go to view mode
    await saveDashboard(page);
    await leaveEditMode(page);

    // Wait for the form to render — the label "Name" should be visible
    // (fields default to required, so the label is plain "Name")
    await expect(page.getByText("Name", { exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // Wait for all network requests to complete (dev mode StrictMode triggers
    // a second dashboard fetch; we must let it settle before form interaction
    // to avoid a tree remount that would reset component state).
    await page.waitForLoadState("networkidle");
    // Retry fill until the value survives StrictMode's double-render cycle.
    // The 1s pause inside lets any pending remount fire before we verify.
    const nameInput = page.getByRole("textbox", { name: "name" });
    await expect(async () => {
      await nameInput.fill("E2E Test Person");
      // eslint-disable-next-line playwright/no-wait-for-timeout
      await page.waitForTimeout(1_000);
      await expect(nameInput).toHaveValue("E2E Test Person");
    }).toPass({ timeout: 10_000 });

    // Submit the form
    await page.getByRole("button", { name: "Submit" }).click();

    // Wait for success message
    await expect(page.getByText("Form submitted successfully")).toBeVisible({
      timeout: 15_000,
    });

    // After success, resetOnSuccess (default true) clears the input
    await expect(nameInput).toHaveValue("", { timeout: 5_000 });

    // Type again and click Submit at once, inside the 200 ms debounce (#1771):
    // the submit sends the retyped draft, not the reset value, and resets again.
    const secondWrite = page.waitForResponse(
      (r) =>
        r.url().includes("/api/query/write") && r.request().method() === "POST",
      { timeout: 15_000 },
    );
    await nameInput.fill("E2E Second Person");
    await page.getByRole("button", { name: "Submit" }).click();
    const second = await secondWrite;
    expect(second.ok()).toBeTruthy();
    expect(second.request().postDataJSON().params).toEqual({
      param_name: "E2E Second Person",
    });
    await expect(nameInput).toHaveValue("", { timeout: 5_000 });
  });

  test("form widget shows empty state when no fields configured", async ({
    page,
  }) => {
    // Add a form widget without any fields
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(dialog, page, "CREATE (n:Test {val: $param_val})");

    // No fields added — preview shows placeholder message
    await expect(
      dialog.getByText(
        "Add fields in the Fields section below to see the form preview",
      ),
    ).toBeVisible({ timeout: 5_000 });

    // Save button is enabled (query + connection are set)
    await expect(
      dialog.getByRole("button", { name: "Add Widget" }),
    ).toBeEnabled();

    // Add the widget
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();

    // Save and navigate to view mode
    await saveDashboard(page);
    await leaveEditMode(page);

    // The form widget should show the empty-state message
    await expect(page.getByText("No fields configured")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("required field blocks submit when empty, and Enter right after filling it submits", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      dialog,
      page,
      "CREATE (n:FormReqTest {name: $param_name})",
    );

    // Add a field and mark it Required
    await dialog.getByRole("button", { name: "Add Field" }).click();
    await dialog.getByPlaceholder("e.g. Movie Title").fill("Full Name");
    await dialog.getByPlaceholder("e.g. title").fill("name");

    // Fields default to required=true, so no need to flip the switch —
    // just verify it's already on
    await expect(
      dialog.getByRole("switch", { name: "Required", exact: true }),
    ).toBeChecked();

    await expect(
      dialog.getByRole("button", { name: "Add Widget" }),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();

    // Save and go to view mode
    await saveDashboard(page);
    await leaveEditMode(page);

    // Label includes asterisk for required fields
    await expect(page.getByText("Full Name", { exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // Wait for background requests to complete (dev mode StrictMode double-fetch)
    await page.waitForLoadState("networkidle");
    // Retry submit until validation error survives StrictMode's double-render cycle.
    // The 1s pause inside lets any pending remount fire before we verify.
    await expect(async () => {
      await page.getByRole("button", { name: "Submit" }).click();
      // eslint-disable-next-line playwright/no-wait-for-timeout
      await page.waitForTimeout(1_000);
      await expect(page.getByText("Enter a value.")).toBeVisible();
    }).toPass({ timeout: 10_000 });

    // Fill the required field and press Enter at once, inside the 200 ms
    // debounce (#1771): the error still showing must not block the submit,
    // and the submit must read the typed value, not the blank one.
    const nameInput = page.getByRole("textbox", { name: "name" });
    await nameInput.fill("Alice");
    await nameInput.press("Enter");
    await expect(page.getByText("Form submitted successfully")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Enter a value.")).toHaveCount(0);
  });

  test("form widget refreshes another widget on submit when configured", async ({
    page,
  }) => {
    // This test creates TWO widgets with query execution, so it needs extra time
    test.setTimeout(60_000);
    // The target counts nodes carrying this run's own name, so it reads 0
    // until this submit and exactly 1 after it — nodes other runs leave in
    // the shared Neo4j can't make the refresh assertion pass (#1787).
    const nodeName = `Refresh ${uid()}-${test.info().workerIndex}`;
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const tableDialog = page.getByRole("dialog", { name: "Add Widget" });

    await tableDialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Single Value" }).click();
    await tableDialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      tableDialog,
      page,
      "MATCH (n:FormRefreshNode) WHERE n.name = '" +
        nodeName +
        "' RETURN count(n) AS total",
    );
    // Set title for easy identification
    await tableDialog.getByLabel("Widget Title").fill("Refresh Target");

    await expect(
      tableDialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await tableDialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();
    await expect(
      tableDialog.locator("[data-testid='single-value-chart'] .tabular-nums"),
    ).toHaveText("0", { timeout: 15_000 });

    await tableDialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(tableDialog).not.toBeVisible();

    // Add a form widget that refreshes the table widget
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const formDialog = page.getByRole("dialog", { name: "Add Widget" });

    await formDialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();
    await formDialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      formDialog,
      page,
      "CREATE (n:FormRefreshNode {name: $param_name})",
    );

    // Add a field
    await formDialog.getByRole("button", { name: "Add Field" }).click();
    await formDialog.getByPlaceholder("e.g. Movie Title").fill("Name");
    await formDialog.getByPlaceholder("e.g. title").fill("name");

    // Go to the Behavior tab and pick "Refresh Target" from the MultiSelect (#902).
    await formDialog.getByRole("tab", { name: "Behavior" }).click();
    await expect(formDialog.getByText("After Submit")).toBeVisible({
      timeout: 5_000,
    });
    // The MultiSelect renders as a <button role="combobox"> but its
    // accessible name isn't reliably the placeholder (the chevron icon
    // disrupts AT name computation). `.last()` on the Behavior tab is the
    // simplest stable selector — there's only one combobox in the After
    // Submit section today. If another combobox is added to the Behavior
    // tab below this one, switch to a data-testid on the section.
    await formDialog.getByRole("combobox").last().click();
    await page.getByRole("option", { name: /Refresh Target/ }).click();
    // Close the popover by clicking the dialog title area.
    await formDialog.getByRole("tab", { name: "Behavior" }).click();

    await formDialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(formDialog).not.toBeVisible();

    // Save and go to view mode
    await saveDashboard(page);
    await leaveEditMode(page);

    // Wait for form to render (label includes asterisk for required fields)
    await expect(page.getByText("Name", { exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // The target has loaded its pre-submit count.
    const targetValue = page
      .getByTestId("widget-card")
      .filter({ hasText: "Refresh Target" })
      .locator("[data-testid='single-value-chart'] .tabular-nums");
    await expect(targetValue).toHaveText("0", { timeout: 15_000 });

    // Wait for background requests to complete (dev mode StrictMode double-fetch)
    await page.waitForLoadState("networkidle");
    // Retry fill until the value survives StrictMode's double-render cycle.
    // The 1s pause inside lets any pending remount fire before we verify.
    const nameInput = page.getByRole("textbox", { name: "name" });
    await expect(async () => {
      await nameInput.fill(nodeName);
      // eslint-disable-next-line playwright/no-wait-for-timeout
      await page.waitForTimeout(1_000);
      await expect(nameInput).toHaveValue(nodeName);
    }).toPass({ timeout: 10_000 });

    // Listen for the write query API response (tighten matcher to this form's POST)
    const writeResponsePromise = page.waitForResponse(
      (r) =>
        r.url().includes("/api/query/write") && r.request().method() === "POST",
      { timeout: 15_000 },
    );

    await page.getByRole("button", { name: "Submit" }).click();

    // Verify the API call completes
    const writeResponse = await writeResponsePromise;
    expect(writeResponse.status()).toBe(200);

    // Form should succeed
    await expect(page.getByText("Form submitted successfully")).toBeVisible({
      timeout: 15_000,
    });

    // And the target refetched without a reload: it now counts this submit.
    await expect(targetValue).toHaveText("1", { timeout: 15_000 });
  });

  test("form field should be pre-populated from a parameter-select widget", async ({
    page,
  }) => {
    test.setTimeout(90_000);

    // --- Widget 1: Parameter-select that sets $param_movie_title ---
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    let dialog = page.getByRole("dialog", { name: "Add Widget" });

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
      .fill("MATCH (m:Movie) RETURN DISTINCT m.title ORDER BY m.title LIMIT 5");
    await dialog.getByLabel("Parameter Name").fill("movie_title");

    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();

    // --- Widget 2: Form with a text field named "movie_title" (same as param) ---
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      dialog,
      page,
      "CREATE (n:TestNode {title: $param_movie_title})",
    );

    // Add a text field whose parameterName matches the selector's parameter
    await dialog.getByRole("button", { name: "Add Field" }).click();
    await dialog.getByPlaceholder("e.g. Movie Title").fill("Movie Title");
    await dialog.getByPlaceholder("e.g. title").fill("movie_title");

    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible();

    // Save and go to view mode
    await saveDashboard(page);
    await leaveEditMode(page);

    // Wait for the parameter-select dropdown to render
    const paramTrigger = page.getByText("Select a value…");
    await expect(paramTrigger).toBeVisible({ timeout: 15_000 });

    // Select a movie from the dropdown
    await paramTrigger.click();
    await expect(async () => {
      await page.getByRole("option").first().click({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });

    // The form's "Movie Title" text field should be pre-populated with the selected value.
    // Its accessible name is the author's label, not the parameter name (#1410).
    const formInput = page.getByRole("textbox", { name: "Movie Title" });
    await expect(formInput).not.toHaveValue("", { timeout: 10_000 });
  });

  // #2103: a range is an object, and the form's re-seed key read every one as
  // "[object Object]", so the field kept the first range the dashboard picked.
  test("an untouched form date-range field follows each range the dashboard selector picks (#2103)", async ({
    page,
  }) => {
    const res = await page.request.put(`/api/dashboards/${dashboardId}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "page-1",
              title: "Page 1",
              widgets: [
                {
                  id: "w-period",
                  chartType: "parameter-select",
                  connectionId: "",
                  query: "",
                  settings: {
                    title: "Period selector",
                    chartOptions: {
                      parameterType: "date-range",
                      parameterName: "period",
                    },
                  },
                },
                {
                  id: "w-range-form",
                  chartType: "form",
                  connectionId: "conn-neo4j-001",
                  query:
                    "CREATE (n:FormRangeE2E {from: $param_period_from}) RETURN n.from AS from",
                  settings: {
                    title: "Range form",
                    formFields: [
                      {
                        id: "f-period",
                        label: "Form range",
                        parameterName: "period",
                        parameterType: "date-range",
                      },
                    ],
                  },
                },
              ],
              gridLayout: [
                { i: "w-period", x: 0, y: 0, w: 6, h: 3 },
                { i: "w-range-form", x: 6, y: 0, w: 6, h: 6 },
              ],
            },
          ],
        },
      },
    });
    expect(res.ok()).toBeTruthy();
    await page.goto(`/${dashboardId}`);

    // The selector's button is named by its parameter, the form's by the
    // author's label (#1410).
    const selector = page.getByRole("button", {
      name: "Period selector",
      exact: true,
    });
    const formRange = page.getByRole("button", {
      name: "Form range (optional)",
      exact: true,
    });
    await expect(formRange).toHaveText("Pick a date range…", {
      timeout: 15_000,
    });

    // Each pick must change the selector, and the form must show that range.
    let shown = "Pick a date range…";
    for (const preset of ["Last 7 days", "Last 30 days"]) {
      await selector.click();
      await page.getByRole("button", { name: preset, exact: true }).click();
      await expect(selector).not.toHaveText(shown);
      shown = (await selector.textContent()) ?? "";
      await expect(formRange).toHaveText(shown, { timeout: 10_000 });
    }
  });

  test("form widget requires connection and query to save", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Form" }).click();

    // Without connection and query, the Add Widget button should be disabled
    await expect(
      dialog.getByRole("button", { name: "Add Widget" }),
    ).toBeDisabled();

    // Select connection but no query — still disabled
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await expect(
      dialog.getByRole("button", { name: "Add Widget" }),
    ).toBeDisabled();

    // Add query — now enabled
    await typeInEditor(dialog, page, "CREATE (n:Test {val: $param_val})");
    await expect(
      dialog.getByRole("button", { name: "Add Widget" }),
    ).toBeEnabled();
  });
});

// ---------------------------------------------------------------------------
// Write permission does not gate a form (#1831)
// ---------------------------------------------------------------------------
// These tests create a creator user, disable their can_write via the Users
// page (as admin), then log in as that user, and as a reader, and check the
// form on a public dashboard offers them Submit. Nothing is submitted, so the
// seeded graph is left alone; form-submit-dashboard-access.spec.ts submits.

test.describe("Write permission does not gate a form (#1831)", () => {
  let creatorEmail: string;
  let creatorUserId: string;
  let dashboardId: string;

  test.beforeAll(async ({ browser }) => {
    // Create a new browser context (clean cookies) for the admin setup
    const context = await browser.newContext();
    const page = await context.newPage();

    // Log in as Alice (admin)
    await page.goto("/login");
    await page.getByLabel("Email").waitFor({ state: "visible" });
    await page.getByLabel("Email").fill(ALICE.email);
    await page.getByLabel("Password", { exact: true }).fill(ALICE.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("/", { timeout: 15_000 });

    // Create a creator user (can_write defaults to true)
    creatorEmail = `no-write-${uid()}@example.com`;
    await page.goto("/users");
    await expect(page.getByText(ALICE.email)).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "Create user" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#user-name").fill("No Write Creator");
    await dialog.locator("#user-email").fill(creatorEmail);
    await dialog.locator("#user-password").fill("password123");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(page.getByText(creatorEmail)).toBeVisible({ timeout: 10_000 });

    // Grab the user ID from the Users API so we can disable can_write later
    const usersRes = await page.request.get("/api/users");
    const users = (await usersRes.json()).data;
    const creator = users.find(
      (u: { email: string }) => u.email === creatorEmail,
    );
    creatorUserId = creator?.id;

    // Create a dashboard (admin-owned) then update to add layout + make public
    const dashRes = await page.request.post("/api/dashboards", {
      data: { name: `Write-Permission-Test-${uid()}` },
    });
    const dash = (await dashRes.json()).data;
    dashboardId = dash.id;

    // Update the dashboard with the form widget layout and make it public
    await page.request.put(`/api/dashboards/${dashboardId}`, {
      data: {
        isPublic: true,
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "page-1",
              title: "Page 1",
              widgets: [
                {
                  id: "w-form",
                  chartType: "form",
                  connectionId: "conn-neo4j-001",
                  query: "CREATE (n:PermTest {v: $param_v}) RETURN n.v AS v",
                  settings: {
                    title: "Form",
                    formFields: [
                      {
                        id: "f1",
                        label: "Value",
                        parameterName: "v",
                        parameterType: "text",
                        required: true,
                      },
                    ],
                  },
                },
              ],
              gridLayout: [{ i: "w-form", x: 0, y: 0, w: 12, h: 4 }],
            },
          ],
        },
      },
    });

    // Disable can_write for the creator
    const patchRes = await page.request.patch(`/api/users/${creatorUserId}`, {
      data: { canWrite: false },
    });
    expect(patchRes.ok()).toBeTruthy();

    // Verify the patch committed before closing the context — avoids the
    // race where context.close() fires before the DB write completes,
    // causing the next login session to carry stale canWrite=true.
    const verifyRes = await page.request.get("/api/users");
    expect(verifyRes.ok()).toBeTruthy();
    const updatedUsers = (await verifyRes.json()).data;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const patched = updatedUsers.find((u: any) => u.id === creatorUserId);
    expect(patched?.canWrite).toBe(false);

    await context.close();
  });

  test.afterAll(async ({ browser }) => {
    if (!dashboardId) return;
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").waitFor({ state: "visible" });
    await page.getByLabel("Email").fill(ALICE.email);
    await page.getByLabel("Password", { exact: true }).fill(ALICE.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("/", { timeout: 15_000 });
    await page.request.delete(`/api/dashboards/${dashboardId}`);
    await context.close();
  });

  test("a creator with can_write false can submit the form: Submit is enabled and no read-only banner shows", async ({
    authPage,
    page,
  }) => {
    // Anyone who can open a dashboard can submit its forms, whatever their
    // write permission; the server runs only the form's saved query (#1831).
    await authPage.login(creatorEmail, "password123");
    // The form used to lock once the session said the user could not write,
    // so wait for the session before judging it.
    const session = page.waitForResponse((r) =>
      r.url().includes("/api/auth/session"),
    );
    await page.goto(`/${dashboardId}`);
    await session;

    await expect(page.getByText("Value", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("button", { name: "Submit" })).toBeEnabled();
    await expect(page.getByTestId("form-readonly-banner")).toHaveCount(0);
  });

  test("a reader can submit the form too: Submit is enabled and no read-only banner shows", async ({
    authPage,
    page,
    browser,
  }) => {
    // Readers have canWrite hard-coded to false in lib/auth/session.ts, and
    // a form does not ask for it (#1831).

    // Use an isolated context so we don't step on the shared describe-level
    // session that the other tests in this block assume.
    const readerContext = await browser.newContext();
    const readerPage = await readerContext.newPage();
    const readerAuth = new (await import("./pages/auth")).AuthPage(readerPage);

    // Create a fresh reader via the admin user API.
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    const adminAuth = new (await import("./pages/auth")).AuthPage(adminPage);
    await adminAuth.login(ALICE.email, ALICE.password);

    const readerEmail = `form-reader-${uid()}@example.com`;
    const createRes = await adminPage.request.post("/api/users", {
      data: {
        name: "Form Reader",
        email: readerEmail,
        password: "password123",
        role: "reader",
      },
    });
    if (!createRes.ok()) {
      throw new Error(`Failed to create reader: ${createRes.status()}`);
    }
    const readerId = (await createRes.json()).data.id as string;

    try {
      await readerAuth.login(readerEmail, "password123");
      const session = readerPage.waitForResponse((r) =>
        r.url().includes("/api/auth/session"),
      );
      await readerPage.goto(`/${dashboardId}`);
      await session;

      await expect(readerPage.getByText("Value", { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        readerPage.getByRole("button", { name: "Submit" }),
      ).toBeEnabled();
      await expect(readerPage.getByTestId("form-readonly-banner")).toHaveCount(
        0,
      );
    } finally {
      await adminPage.request
        .delete(`/api/users/${readerId}`)
        .catch(() => undefined);
      await readerContext.close();
      await adminContext.close();
    }
  });
});

/**
 * #1410, #1409 and #1771 on a real render: jsdom can check how labels are
 * wired, but only a browser computes the accessible names that wiring
 * produces and moves the layout between a mousedown and its mouseup, and only
 * a real database reports the NOT NULL column.
 */
test.describe("Form field labels, database errors and text drafts (#1409, #1410, #1771)", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  /** Put `widget` on a fresh dashboard and open it in view mode. */
  async function openForm(page: Page, widget: Record<string, unknown>) {
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Form Labels ${uid()}`,
    );
    dashboardCleanup = cleanup;
    const res = await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "page-1",
              title: "Page 1",
              widgets: [widget],
              gridLayout: [{ i: widget.id, x: 0, y: 0, w: 12, h: 10 }],
            },
          ],
        },
      },
    });
    expect(res.ok()).toBeTruthy();
    await page.goto(`/${id}`);
    const form = page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Submit" }) });
    await expect(form).toBeVisible({ timeout: 15_000 });
    // Let the dev-mode StrictMode double fetch settle before interacting.
    await page.waitForLoadState("networkidle");
    return form;
  }

  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("an untouched slider takes a new maximum from the editor (#2858)", async ({
    page,
  }) => {
    await openForm(page, {
      id: "w-bounds",
      chartType: "form",
      connectionId: "conn-neo4j-001",
      query: "RETURN $param_score_min, $param_score_max",
      settings: {
        title: "Bounds",
        formFields: [
          {
            id: "f-score",
            label: "Score",
            parameterName: "score",
            parameterType: "number-range",
            rangeMin: 0,
            rangeMax: 100,
          },
        ],
      },
    });
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const card = page.locator("[data-widget-id='w-bounds']");
    const shownMax = card.getByRole("spinbutton", {
      name: "Score maximum",
      exact: true,
    });
    await expect(shownMax).toHaveValue("100");

    await card.hover();
    await card
      .getByRole("button", { name: "Widget actions", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Edit Widget", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Edit Widget",
      exact: true,
    });
    await dialog
      .getByRole("spinbutton", { name: "Max", exact: true })
      .fill("5");
    await dialog
      .getByRole("button", { name: "Save Changes", exact: true })
      .click();
    await expect(dialog).toBeHidden();

    await expect(shownMax).toHaveValue("5");
  });

  test("each field shows one label, the author's, attached to its control", async ({
    page,
  }) => {
    const form = await openForm(page, {
      id: "w-labels",
      chartType: "form",
      connectionId: "conn-neo4j-001",
      query:
        "CREATE (n:FormLabelE2E {name: $param_full_name, prio: $param_prio}) RETURN n.name AS name",
      settings: {
        title: "Labels",
        formFields: [
          {
            id: "f-name",
            label: "Full Name",
            parameterName: "full_name",
            parameterType: "text",
            required: true,
          },
          {
            id: "f-prio",
            label: "Priority",
            parameterName: "prio",
            parameterType: "select",
            staticOptions: "low,high",
          },
          {
            id: "f-score",
            label: "Score",
            parameterName: "score",
            parameterType: "number-range",
            rangeMin: 1,
            rangeMax: 5,
          },
          {
            id: "f-due",
            label: "Due",
            parameterName: "due",
            parameterType: "date",
          },
        ],
      },
    });

    // One label per field, and no parameter name rendered as a second one.
    await expect(form.locator("label")).toHaveCount(4);
    for (const name of ["full_name", "prio", "score", "due"]) {
      await expect(form.getByText(name, { exact: true })).toHaveCount(0);
    }

    // Each control is named by the author's label, plus "(optional)" on a
    // field that is not required; names composed from the label stay plain.
    const fullName = form.getByRole("textbox", {
      name: "Full Name",
      exact: true,
    });
    await expect(fullName).toBeVisible();
    await expect(fullName).toHaveAttribute("aria-required", "true");
    const priority = form.getByRole("combobox", {
      name: "Priority (optional)",
      exact: true,
    });
    await expect(priority).toBeVisible();
    await expect(priority).not.toHaveAttribute("aria-required");
    await expect(
      form.getByRole("slider", {
        name: "Score minimum",
        exact: true,
      }),
    ).toBeVisible();
    // The range's typed inputs and its Reset button too — aria-label text is
    // invisible to getByText, so check the names themselves.
    for (const name of ["Score minimum", "Score maximum"]) {
      await expect(
        form.getByRole("spinbutton", { name, exact: true }),
      ).toBeVisible();
    }
    await expect(
      form.getByRole("button", { name: "Clear Score", exact: true }),
    ).toBeVisible();
    const due = form.getByRole("button", {
      name: "Due (optional)",
      exact: true,
    });
    await expect(due).toBeVisible();

    // htmlFor resolves: clicking a label reaches the named control. The fields
    // below Full Name go first. Full Name is required and empty, so leaving it
    // shows "Enter a value.", which pushes every later field down
    // between the mousedown and mouseup of the next label click; the click
    // then lands on Full Name's field and the label never forwards it.
    // A trigger may open on the label's click instead of only taking focus;
    // either proves the label reaches the control. An open Select aria-hides
    // the rest of the page, so pin the label by `for` before clicking and read
    // the control through `label.control`.
    for (const [text, trigger] of [
      ["Priority", priority],
      ["Due", due],
    ] as const) {
      const labelFor = await form
        .locator("label", { hasText: text })
        .getAttribute("for");
      const label = page.locator(`label[for="${labelFor}"]`);
      await expect(trigger).toHaveAttribute(
        "id",
        (await label.getAttribute("for")) ?? "",
      );
      await label.click();
      await expect
        .poll(() =>
          label.evaluate((l) => {
            const control = (l as HTMLLabelElement).control;
            return (
              !!control &&
              (control === document.activeElement ||
                control.getAttribute("aria-expanded") === "true")
            );
          }),
        )
        .toBe(true);
      await page.keyboard.press("Escape");
    }

    await form.locator("label", { hasText: "Full Name" }).click();
    await expect(fullName).toBeFocused();
  });

  test("a second submit writes the range and dates the form shows, after a success message under a cascading field (#2779)", async ({
    page,
  }) => {
    const run = `resubmit-${uid()}`;
    const form = await openForm(page, {
      id: "w-resubmit",
      chartType: "form",
      connectionId: "conn-neo4j-001",
      query: `CREATE (n:FormResubmitE2E {run: '${run}', town: $param_town, lo: $param_score_min, hi: $param_score_max, from: $param_when_from, to: $param_when_to}) RETURN n.town AS town`,
      settings: {
        title: "Resubmit",
        formFields: [
          {
            id: "f-country",
            label: "Country",
            parameterName: "cs_country",
            parameterType: "select",
            staticOptions: "IT,FR",
          },
          {
            id: "f-town",
            label: "Town",
            parameterName: "town",
            parameterType: "cascading-select",
            parentParameterName: "cs_country",
            seedQuery:
              "UNWIND [$param_cs_country + '-town'] AS v RETURN v AS value, v AS label",
            required: true,
          },
          {
            id: "f-score",
            label: "Score",
            parameterName: "score",
            parameterType: "number-range",
            rangeMin: 1,
            rangeMax: 5,
            required: true,
          },
          {
            id: "f-when",
            label: "When",
            parameterName: "when",
            parameterType: "date-relative",
            required: true,
          },
        ],
      },
    });
    const yesterday = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return d.toLocaleDateString("en-CA");
    });

    async function fillAndSubmit() {
      await form
        .getByRole("combobox", { name: "Country (optional)", exact: true })
        .click();
      await page.getByRole("option", { name: "IT", exact: true }).click();
      await form.getByRole("combobox", { name: "Town", exact: true }).click();
      await page.getByRole("option", { name: "IT-town", exact: true }).click();
      await form.getByRole("radio", { name: "Yesterday", exact: true }).click();
      await form.getByRole("button", { name: "Submit", exact: true }).click();
      await expect(
        form.getByText("Form submitted successfully", { exact: true }),
      ).toBeVisible({
        timeout: 15_000,
      });
    }

    try {
      await expect(
        form.getByText("Select Country first…", { exact: true }),
      ).toBeVisible();
      await fillAndSubmit();
      // The slider is never touched: the second submit sends what it shows.
      await fillAndSubmit();

      const res = await page.request.post("/api/query", {
        data: {
          connectionId: "conn-neo4j-001",
          query:
            "MATCH (n:FormResubmitE2E {run: $run}) RETURN n.town AS town, n.lo AS lo, n.hi AS hi, n.from AS from, n.to AS to",
          params: { run },
        },
      });
      const row = {
        town: "IT-town",
        lo: 1,
        hi: 5,
        from: yesterday,
        to: yesterday,
      };
      expect((await res.json()).data.data).toEqual([row, row]);
    } finally {
      await page.request.post("/api/query/write", {
        data: {
          connectionId: "conn-neo4j-001",
          query: "MATCH (n:FormResubmitE2E {run: $run}) DELETE n",
          params: { run },
        },
      });
    }
  });

  test("a blank field the database requires is a 400 shown on that field", async ({
    page,
  }) => {
    // people.name is NOT NULL. The field is optional in the form, so the form
    // sends NULL and only the database knows it is required.
    const form = await openForm(page, {
      id: "w-people",
      chartType: "form",
      connectionId: "conn-pg-001",
      query:
        "INSERT INTO people (name) VALUES ($param_person_name) RETURNING id",
      settings: {
        title: "People",
        formFields: [
          {
            id: "f-person",
            label: "Name",
            parameterName: "person_name",
            parameterType: "text",
          },
        ],
      },
    });

    const writeResponse = page.waitForResponse(
      (r) =>
        r.url().includes("/api/query/write") && r.request().method() === "POST",
      { timeout: 15_000 },
    );
    await form.getByRole("button", { name: "Submit" }).click();
    const response = await writeResponse;
    expect(response.status()).toBe(400);
    const body = await response.json();
    expect(body.error.details).toEqual({ column: "name" });

    // The error sits in the Name field, not at the bottom of the form.
    const field = form
      .locator("label", { hasText: /^Name \(optional\)$/ })
      .locator("..");
    await expect(field.getByText("Enter a value.")).toBeVisible();
    await expect(form.getByText('The field "name" is required.')).toHaveCount(
      0,
    );
  });

  /** A form with one required text field, `Name`, feeding a Neo4j CREATE. */
  const draftForm = (
    id: string,
    extraFields: Record<string, unknown>[] = [],
  ) => ({
    id,
    chartType: "form",
    connectionId: "conn-neo4j-001",
    query: "CREATE (n:FormDraftE2E {name: $param_name}) RETURN n.name AS name",
    settings: {
      title: "Drafts",
      formFields: [
        {
          id: "f-name",
          label: "Name",
          parameterName: "name",
          parameterType: "text",
          required: true,
        },
        ...extraFields,
      ],
    },
  });

  test("a filled required field shows no error when it loses focus right after typing", async ({
    page,
  }) => {
    const form = await openForm(
      page,
      draftForm("w-draft-blur", [
        {
          id: "f-note",
          label: "Note",
          parameterName: "note",
          parameterType: "text",
        },
      ]),
    );
    // Record whether the error renders at all, however briefly (#1771).
    await form.evaluate((el) => {
      const w = window as unknown as { sawRequired?: boolean };
      w.sawRequired = false;
      new MutationObserver(() => {
        if (el.textContent?.includes("Enter a value.")) {
          w.sawRequired = true;
        }
      }).observe(el, { childList: true, subtree: true, characterData: true });
    });

    await form.getByRole("textbox", { name: "Name", exact: true }).fill("Ada");
    // Leave the field inside the 200 ms debounce by clicking the next label. A
    // label forwards focus on click, so the click only lands if nothing moved
    // under the pointer between mousedown and mouseup.
    await form.locator("label", { hasText: /^Note \(optional\)$/ }).click();
    await expect(
      form.getByRole("textbox", { name: "Note (optional)", exact: true }),
    ).toBeFocused();
    expect(
      await page.evaluate(
        () => (window as unknown as { sawRequired?: boolean }).sawRequired,
      ),
    ).toBe(false);
  });

  /**
   * Point at `target`, run `type`, press at once and hold past the 200 ms
   * debounce before releasing, so the draft always commits mid-press. Whatever
   * that commit clears above `target` (an error line is about 22 px, more than
   * half of Submit's height) moves `target` off the pointer before the mouseup,
   * and the click is lost (#1771).
   */
  async function clickHeldAcrossDebounce(
    page: Page,
    target: Locator,
    type: () => Promise<void>,
  ) {
    const box = await target.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await type();
    await page.mouse.down();
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(400);
    await page.mouse.up();
  }

  test("a click on Submit held across the debounce right after typing submits, even while the required error shows", async ({
    page,
  }) => {
    const form = await openForm(page, draftForm("w-draft-click"));
    const submit = form.getByRole("button", { name: "Submit" });
    await submit.click();
    await expect(form.getByText("Enter a value.")).toBeVisible();

    await clickHeldAcrossDebounce(page, submit, () =>
      form.getByRole("textbox", { name: "Name", exact: true }).fill("Ada"),
    );

    await expect(form.getByText("Form submitted successfully")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("a click on the next label held across the debounce right after typing focuses that field, even while the required error shows", async ({
    page,
  }) => {
    const form = await openForm(
      page,
      draftForm("w-draft-label", [
        {
          id: "f-note",
          label: "Note",
          parameterName: "note",
          parameterType: "text",
        },
      ]),
    );
    await form.getByRole("button", { name: "Submit" }).click();
    await expect(form.getByText("Enter a value.")).toBeVisible();

    // The press blurs Name, whose flushed draft clears the error above Note.
    await clickHeldAcrossDebounce(
      page,
      form.locator("label", { hasText: /^Note \(optional\)$/ }),
      () =>
        form.getByRole("textbox", { name: "Name", exact: true }).fill("Ada"),
    );

    await expect(
      form.getByRole("textbox", { name: "Note (optional)", exact: true }),
    ).toBeFocused();
  });

  test("a click on Submit held across the debounce right after retyping submits again after a success", async ({
    page,
  }) => {
    const form = await openForm(page, draftForm("w-draft-again"));
    const name = form.getByRole("textbox", {
      name: "Name",
      exact: true,
    });
    const submit = form.getByRole("button", { name: "Submit" });
    await name.fill("First");
    await submit.click();
    await expect(form.getByText("Form submitted successfully")).toBeVisible({
      timeout: 15_000,
    });
    await expect(name).toHaveValue("");

    // The draft's commit clears the success message above Submit mid-press.
    const secondWrite = page.waitForResponse(
      (r) =>
        r.url().includes("/api/query/write") && r.request().method() === "POST",
      { timeout: 15_000 },
    );
    await clickHeldAcrossDebounce(page, submit, () => name.fill("Second"));

    const second = await secondWrite;
    expect(second.ok()).toBeTruthy();
    expect(second.request().postDataJSON().params).toEqual({
      param_name: "Second",
    });
    await expect(name).toHaveValue("");
  });

  test("a click on Submit held across the debounce right after fixing a database field error submits", async ({
    page,
  }) => {
    // people.name is NOT NULL but optional in the form (#1409).
    const form = await openForm(page, {
      id: "w-people-retry",
      chartType: "form",
      connectionId: "conn-pg-001",
      query:
        "INSERT INTO people (name) VALUES ($param_person_name) RETURNING id",
      settings: {
        title: "People",
        formFields: [
          {
            id: "f-person",
            label: "Name",
            parameterName: "person_name",
            parameterType: "text",
          },
        ],
      },
    });
    const submit = form.getByRole("button", { name: "Submit" });
    await submit.click();
    await expect(form.getByText("Enter a value.")).toBeVisible({
      timeout: 15_000,
    });

    await clickHeldAcrossDebounce(page, submit, () =>
      form
        .getByRole("textbox", { name: "Name (optional)", exact: true })
        .fill(`Held Click ${uid()}`),
    );

    await expect(form.getByText("Form submitted successfully")).toBeVisible({
      timeout: 15_000,
    });
  });
});

test.describe("Required form field (#2335)", () => {
  test("UX-11: the Category field of the gallery form is required, and empty submit says so on it", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(120_000);
    await authPage.login(ALICE.email, ALICE.password);
    const payload = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../../scripts/demo/chart-gallery.json"),
        "utf-8",
      ),
    );
    const res = await page.request.post("/api/dashboards/import", {
      data: { payload, skippedConnections: Object.keys(payload.connections) },
    });
    expect(res.status()).toBe(201);
    const id = (await res.json()).data.id as string;
    try {
      await page.goto(`/${id}`);
      await page
        .getByRole("tab", { name: "11. Form (write)", exact: true })
        .click();
      const category = page.getByLabel("Category", { exact: true });
      await expect(category).toBeVisible({ timeout: 15_000 });
      // The label is the field's name alone: the server rejects it empty.
      await expect(
        page.getByText("Category (optional)", { exact: true }),
      ).toHaveCount(0);
      await page
        .getByRole("button", { name: "Submit feedback", exact: true })
        .click();
      await expect(category).toHaveAttribute("aria-invalid", "true");
    } finally {
      await page.request.delete(`/api/dashboards/${id}`);
    }
  });
});

test.describe("Dropdown list inside the widget editor (#2774)", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("Refresh widgets scrolls by wheel and touch, the page stays put, Escape and an outside click close only the list", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Popover Scroll ${uid()}`,
    );
    dashboardCleanup = cleanup;
    // Enough other widgets to overflow the 300px list.
    const targets = Array.from({ length: 20 }, (_, i) => ({
      id: `md-${i}`,
      chartType: "markdown",
      connectionId: "conn-neo4j-001",
      query: "",
      settings: { title: `Target ${i}`, chartOptions: { content: "x" } },
    }));
    const form = {
      id: "form",
      chartType: "form",
      connectionId: "conn-neo4j-001",
      query: "CREATE (n:PopoverScrollE2E {name: $param_name}) RETURN n",
      settings: {
        title: "Scroll Form",
        formFields: [
          {
            id: "f-name",
            label: "Name",
            parameterName: "name",
            parameterType: "text",
          },
        ],
      },
    };
    await putPage(
      page.request,
      id,
      [form, ...targets],
      [form, ...targets].map((w, i) => ({
        i: w.id,
        x: 0,
        y: i * 6,
        w: 12,
        h: 6,
      })),
    );
    await page.goto(`/${id}/edit`);
    await page
      .getByRole("button", { name: "Widget actions", exact: true })
      .first()
      .click();
    await page
      .getByRole("menuitem", { name: "Edit Widget", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Edit Widget",
      exact: true,
    });
    await dialog.getByRole("tab", { name: "Behavior", exact: true }).click();

    const trigger = dialog.getByRole("combobox", {
      name: "Refresh widgets",
      exact: true,
    });
    const list = page.getByRole("listbox").filter({ hasText: "Target 19" });
    const scrollTop = () => list.evaluate((el) => el.scrollTop);
    await trigger.click();
    await expect(list).toBeVisible();

    await list.hover();
    await page.mouse.wheel(0, 200);
    await expect.poll(scrollTop).toBeGreaterThan(0);

    // A finger drag, which the dialog's scroll lock cancels on its own path.
    // Sent as an event: Chrome's synthetic touch gesture scrolls nothing on
    // CI's Linux. dispatchEvent returns false once a listener cancels it.
    const touchMoveKept = await list.evaluate((el) =>
      el.dispatchEvent(
        new Event("touchmove", { bubbles: true, cancelable: true }),
      ),
    );
    expect(touchMoveKept).toBe(true);

    // The dialog's scroll lock is still on while the list is open.
    await expect(page.locator("body")).toHaveCSS("overflow", "hidden");

    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(trigger).toBeFocused();

    await trigger.click();
    await expect(list).toBeVisible();
    // A bare corner of the dialog: the open list covers part of it.
    await dialog.click({ position: { x: 8, y: 8 } });
    await expect(list).toBeHidden();
    await expect(dialog).toBeVisible();
  });
});
