import type { Locator, Page } from "@playwright/test";
import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  editingCrumb,
  getPreview,
  typeInEditor,
  uid,
} from "./fixtures";

/**
 * #2847 — after a query runs, the editor offers the chart types its result can
 * feed, and a new widget nobody picked a type for draws the best one.
 */

const COUNT = "MATCH (m:Movie) RETURN count(m) AS movies";
const BY_YEAR =
  "MATCH (m:Movie) RETURN m.released AS year, count(*) AS movies ORDER BY year";

test.describe("Fits this result (#2847)", () => {
  let cleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const made = await createTestDashboard(page.request, `Fits ${uid()}`);
    cleanup = made.cleanup;
    await page.goto(`/${made.id}/edit`);
    await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
  });

  test.afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  async function addOnGraph(page: Page) {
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
    await page.getByRole("option", { name: /Movies Graph/ }).click();
    return dialog;
  }

  async function run(page: Page, dialog: Locator, query: string) {
    await typeInEditor(dialog, page, query);
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();
  }

  const typeBox = (dialog: Locator) =>
    dialog.getByRole("combobox", { name: "Chart Type", exact: true });
  const row = (dialog: Locator) =>
    dialog.getByRole("radiogroup", { name: "Fits this result", exact: true });

  test("one number offers Single Value first, and picking Gauge keeps the query", async ({
    page,
  }) => {
    const dialog = await addOnGraph(page);
    await expect(typeBox(dialog)).toHaveText("Any chart type");

    await run(page, dialog, COUNT);

    await expect(row(dialog).getByRole("radio")).toHaveText(
      ["Single Value", "Gauge", "Data Table"],
      { timeout: 15_000 },
    );
    await expect(
      row(dialog).getByRole("radio", { name: "Single Value", exact: true }),
    ).toBeChecked();
    const preview = getPreview(dialog);
    await expect(preview.getByTestId("single-value-chart")).toBeVisible();

    await row(dialog)
      .getByRole("radio", { name: "Gauge", exact: true })
      .click();

    await expect(
      preview.getByRole("img", { name: /^Gauge showing/ }),
    ).toBeVisible();
    await expect(typeBox(dialog)).toContainText("Gauge");
    await expect(dialog.locator(".cm-content")).toHaveText(COUNT);
  });

  test("a widget with no type picked follows the result from a line to a single value", async ({
    page,
  }) => {
    const dialog = await addOnGraph(page);
    const preview = getPreview(dialog);

    await run(page, dialog, BY_YEAR);
    await expect(preview.getByRole("img", { name: /^Line chart/ })).toBeVisible(
      {
        timeout: 15_000,
      },
    );
    await expect(typeBox(dialog)).toContainText("Line Chart");

    await run(page, dialog, COUNT);
    await expect(preview.getByTestId("single-value-chart")).toBeVisible({
      timeout: 15_000,
    });
    await expect(typeBox(dialog)).toContainText("Single Value");

    // What is saved is what is drawn, run-and-save included.
    await dialog.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(
      page.getByTestId("widget-card").getByTestId("single-value-chart"),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("run-and-save before any preview saves the type the result fits", async ({
    page,
  }) => {
    const dialog = await addOnGraph(page);
    await typeInEditor(dialog, page, COUNT);
    // Inside the 800 ms before the query runs by itself.
    await dialog.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+Shift+Enter");

    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(
      page.getByTestId("widget-card").getByTestId("single-value-chart"),
    ).toBeVisible({ timeout: 15_000 });
  });
});
