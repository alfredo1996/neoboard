import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  putPage,
  uid,
} from "./fixtures";

/** #2794 — what only a browser can show: paint, wrapping and a live preview. */

const CLEAR = "rgba(0, 0, 0, 0)";
const LONG = `neoboard_demo_public.${"nope_table_".repeat(6)}`;

test.describe("Widget editor details (#2794)", () => {
  let cleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await page.setViewportSize({ width: 820, height: 900 });
    await authPage.login(ALICE.email, ALICE.password);
    const made = await createTestDashboard(page.request, `Details ${uid()}`);
    cleanup = made.cleanup;
    await putPage(
      page.request,
      made.id,
      [
        {
          id: "json",
          chartType: "json",
          connectionId: "conn-pg-001",
          query: "SELECT 1 AS a, 'x' AS b",
          settings: { title: "Json" },
        },
        {
          id: "broken",
          chartType: "table",
          connectionId: "conn-pg-001",
          query: `SELECT * FROM ${LONG}`,
          settings: { title: "Broken" },
        },
      ],
      [
        { i: "json", x: 0, y: 0, w: 4, h: 6 },
        { i: "broken", x: 4, y: 0, w: 4, h: 6 },
      ],
    );
    await page.goto(`/${made.id}/edit`);
  });

  test.afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  test("a long query error wraps inside its box", async ({ page }) => {
    const alert = page.getByRole("alert").filter({ hasText: "Query Failed" });
    await expect(alert).toBeVisible({ timeout: 15_000 });
    const message = alert.locator("p").first();
    await expect(message).toContainText("nope_table");
    expect(
      await message.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(0);
  });

  test("the open section is painted, and a new JSON depth applies at once", async ({
    page,
  }, testInfo) => {
    const card = page.getByTestId("json-viewer");
    await expect(card).toBeVisible({ timeout: 15_000 });
    const folded = '[aria-expanded="false"]';
    await expect(card.locator(folded)).toHaveCount(1);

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

    for (const theme of ["light", "dark"]) {
      await page.evaluate((dark) => {
        document.documentElement.classList.toggle("dark", dark);
      }, theme === "dark");
      for (const name of ["Data", "Behavior", "Style"]) {
        const tab = dialog.getByRole("tab", { name, exact: true });
        await tab.click();
        await page.mouse.move(0, 0);
        await expect(tab).toHaveAttribute("aria-selected", "true");
        await expect(tab).not.toHaveCSS("background-color", CLEAR);
        for (const other of await dialog
          .getByRole("tab", { selected: false })
          .all())
          await expect(other).toHaveCSS("background-color", CLEAR);
      }
      await testInfo.attach(`sections-${theme}`, {
        body: await dialog.screenshot({
          path: testInfo.outputPath(`sections-${theme}.png`),
        }),
        contentType: "image/png",
      });
    }

    const preview = dialog.getByTestId("json-viewer");
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator(folded)).toHaveCount(1);
    const depth = dialog.getByLabel("Initial expand depth");
    await depth.fill("4");
    await depth.press("Tab");
    await expect(preview.locator(folded)).toHaveCount(0);

    await dialog
      .getByRole("button", { name: "Save Changes", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await expect(card.locator(folded)).toHaveCount(0);
  });
});
