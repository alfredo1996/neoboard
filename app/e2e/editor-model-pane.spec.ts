import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  typeInEditor,
  uid,
  editingCrumb,
} from "./fixtures";

/**
 * #1693 — the connection's model, browsable beside the query. The Model button
 * swaps the preview pane for the model; a click inserts a key at the cursor;
 * Run brings the preview back. The query editor is never covered.
 */
test.describe("Model pane in the widget editor (#1693)", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
    dashboardCleanup = undefined;
  });

  test("open Movie, click title: the editor holds it at the cursor, and Run brings the preview back", async ({
    page,
    authPage,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Model Pane ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });

    await page
      .getByRole("button", { name: "Add Widget", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Add Widget",
      exact: true,
    });
    const model = dialog.getByRole("button", { name: "Model", exact: true });
    await expect(model).toBeDisabled();
    // A bar chart on purpose: nothing picked would follow the result (#2847).
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Bar Chart", exact: true }).click();

    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();
    await expect(model).toBeEnabled();

    await typeInEditor(dialog, page, "MATCH (m:Movie) RETURN m.");
    const cm = dialog.locator("[data-testid='codemirror-container']");

    await model.click();
    const pane = dialog.getByRole("radio", {
      name: "Model",
      exact: true,
      checked: true,
    });
    await expect(pane).toBeVisible();
    await dialog
      .getByRole("button", { name: "Open Movie", exact: true })
      .click();
    await dialog.getByRole("button", { name: /^title\b/ }).click();

    await expect(async () => {
      const doc = await cm.evaluate((el: HTMLElement) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (el as any).__cmView.state.doc.toString(),
      );
      expect(doc).toBe("MATCH (m:Movie) RETURN m.title");
    }).toPass({ timeout: 5_000 });
    // The pane stays open while inserting.
    await expect(pane).toBeVisible();

    await dialog.getByRole("button", { name: "Run", exact: true }).click();
    await expect(
      dialog.getByRole("radio", {
        name: "Preview",
        exact: true,
        checked: true,
      }),
    ).toBeVisible();
    // The query ran: the bar chart reports the one column (title) it got back.
    await expect(dialog.getByTestId("widget-preview")).toContainText(
      "returned only 1 column",
    );
  });

  test("a SQL foreign key shows the tables it joins and inserts nothing", async ({
    page,
    authPage,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Model Pane FK ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });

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
      .getByRole("option", { name: /Movies DB \(PostgreSQL\)/ })
      .click();
    await dialog.getByRole("button", { name: "Model", exact: true }).click();

    await expect(
      dialog.getByText("roles → people", { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: /person_id/ })).toHaveCount(
      0,
    );
    // A table is still a name to insert.
    await expect(
      dialog.getByTitle("Insert people", { exact: true }),
    ).toBeVisible();
  });
  test("a widget on another database is told the Model is the default's, and Describe is greyed with the reason (#2665)", async ({
    page,
    authPage,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Model Pane DB ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });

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
      .getByRole("option", { name: /Movies DB \(PostgreSQL\)/ })
      .click();
    await dialog.getByRole("button", { name: "Model", exact: true }).click();
    // On the connection's default database: no notice, Describe is there.
    await expect(
      dialog.getByRole("button", { name: "Open people", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByRole("note")).toHaveCount(0);

    await dialog
      .getByRole("combobox", { name: "Database (optional)", exact: true })
      .click();
    await page.getByRole("option", { name: "neoboard", exact: true }).click();

    await expect(
      dialog.getByText(
        "The Model describes the connection’s default database; this widget runs on “neoboard”.",
        { exact: true },
      ),
    ).toBeVisible();
    // Describe stays, greyed, with its reason linked (as Build does).
    const describe = dialog.getByRole("textbox", {
      name: "Describe the chart you want",
      exact: true,
    });
    await expect(describe).toBeDisabled();
    await expect(describe).toHaveAttribute(
      "aria-describedby",
      "describe-override-note",
    );
    await expect(dialog.locator("#describe-override-note")).toContainText(
      "this widget runs on “neoboard”. Clear Database to",
    );
  });
});
