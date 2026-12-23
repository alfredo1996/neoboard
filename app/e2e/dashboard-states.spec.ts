import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  saveDashboard,
  typeInEditor,
  uid,
  editingCrumb,
  dashboardCrumb,
} from "./fixtures";
import type { Response } from "@playwright/test";

test.describe("Dashboard viewer — uncovered states", () => {
  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  test("should show 404 empty state for nonexistent dashboard", async ({
    page,
  }) => {
    await page.goto("/nonexistent-dashboard-id-12345");
    await expect(page.getByText("Dashboard not found")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByText("doesn't exist or you don't have access"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Back to Dashboards/ }),
    ).toBeVisible();
  });

  test("unmatched route shows the branded not-found page, not a stock 404 (#1047)", async ({
    page,
  }) => {
    // A sub-route with no match (there's no dashboards/[id] route) used to
    // fall through to Next's unstyled default page.
    await page.goto("/dashboards/00000000-0000-0000-0000-000000000000");

    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("link", { name: "Back to dashboards" }),
    ).toBeVisible();
    // Not the stock Next.js page.
    await expect(page.getByText("This page could not be found")).toHaveCount(0);
  });

  test("should show empty state when dashboard has no widgets", async ({
    page,
  }) => {
    // Its own empty dashboard, deleted by id however the test ends (#1784).
    const name = `Empty State ${uid()}`;
    const { id, cleanup } = await createTestDashboard(page.request, name);
    try {
      await page.goto(`/${id}/edit`);
      await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
      // Save the empty dashboard, and wait for it to land before leaving (#1767)
      await saveDashboard(page);
      // Go to view mode. /\/[\w-]+$/ also matched /<id>/edit, and "No widgets
      // yet" shows in edit mode too, so assert view-only chrome (#1787).
      await dashboardCrumb(page).click();
      await page.waitForURL((url) => !url.pathname.endsWith("/edit"), {
        timeout: 10_000,
      });
      await expect(
        page.getByRole("button", { name: "Edit", exact: true }),
      ).toBeVisible({ timeout: 10_000 });
      // Should show the view-mode empty state
      await expect(page.getByText("No widgets yet")).toBeVisible();
      await expect(page.getByText("This page has no widgets.")).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  test("should navigate to dashboard and display content", async ({ page }) => {
    await page.getByText("Movie Analytics", { exact: true }).click();
    await page.waitForURL(/\/[\w-]+$/, { timeout: 10_000 });
    await expect(
      page.getByRole("heading", { name: "Movie Analytics" }),
    ).toBeVisible();
  });

  test("search filters the dashboards list and shows an empty state (#1048)", async ({
    page,
  }) => {
    const search = page.getByRole("searchbox", { name: "Search dashboards" });
    // Exact: an imported copy ("Movie Analytics (imported)") must not match.
    await expect(
      page.getByText("Movie Analytics", { exact: true }),
    ).toBeVisible({
      timeout: 10_000,
    });

    // Narrowing the search keeps the matching card visible.
    await search.fill("Movie");
    await expect(
      page.getByText("Movie Analytics", { exact: true }),
    ).toBeVisible();

    // A query that matches nothing shows the empty-result message.
    await search.fill("zzz-no-such-dashboard");
    await expect(
      page.getByText("No dashboards match “zzz-no-such-dashboard”.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText("Movie Analytics")).not.toBeVisible();
  });

  test("does NOT show 'Dashboard updated by' message after a self-save + revisit (#904)", async ({
    page,
  }) => {
    // Create a fresh dashboard
    const name = `Self-Save Test ${uid()}`;
    await page
      .getByRole("button", { name: "New dashboard", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#dashboard-name").fill(name);
    const [created] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/dashboards") &&
          r.request().method() === "POST" &&
          r.status() === 201,
        { timeout: 10_000 },
      ),
      dialog.getByRole("button", { name: "Create" }).click(),
    ]);
    // The id from the create response, deleted however the test ends (#1784).
    const dashboardId = (await created.json()).data.id as string;

    try {
      await page.waitForURL(/\/edit/, { timeout: 15_000 });

      // Create lands in edit mode. Visit view mode first, so the page has seen
      // the pre-save version (#1787).
      await page.goto(`/${dashboardId}`);
      const editButton = page.getByRole("button", {
        name: "Edit",
        exact: true,
      });
      await expect(editButton).toBeVisible({ timeout: 15_000 });
      await editButton.click();
      await expect(editingCrumb(page)).toBeVisible({ timeout: 15_000 });

      // Save bumps the version server-side; our own save is not announced.
      // The refetch that carries the new version is what could announce it, and
      // only in view mode: hold it until the page is there.
      const url = `/api/dashboards/${dashboardId}`;
      const versionOf = async (r: Response) => {
        const body = await r.json();
        return (body.data ?? body).version as number;
      };
      let saved: number | undefined;
      const put = page.waitForResponse(
        (r) => r.url().endsWith(url) && r.request().method() === "PUT",
        { timeout: 10_000 },
      );
      const refetched = page.waitForResponse(
        async (r) =>
          r.url().endsWith(url) &&
          r.request().method() === "GET" &&
          (await versionOf(r)) === saved,
        { timeout: 10_000 },
      );
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(`**${url}`, async (route) => {
        if (route.request().method() === "GET") await held;
        await route.fallback();
      });
      await page.getByRole("button", { name: "Save" }).click();
      const putResponse = await put;
      expect(putResponse.status()).toBe(200);
      saved = await versionOf(putResponse);

      // Leave edit → view mode (the route where the version-bump effect runs)
      await dashboardCrumb(page).click();
      // Back goes to /<id>, not /dashboards. /\/[\w-]+$/ also matched
      // /<id>/edit, so wait for view mode and its chrome (#1787).
      await page.waitForURL((url) => !url.pathname.endsWith("/edit"), {
        timeout: 10_000,
      });
      await expect(
        page.getByRole("button", { name: "Edit", exact: true }),
      ).toBeVisible({ timeout: 10_000 });

      release();
      await (await refetched).finished();
      // Nothing on screen changes for an own save, so give the render that
      // would have raised the message time to happen.
      await page.waitForTimeout(1_000);

      // Critical assertion: NO "Dashboard updated by" message. Counted once:
      // the toast closes itself, so a retrying assertion would wait it out.
      expect(await page.getByText(/Dashboard updated by/i).count()).toBe(0);
    } finally {
      await page.request.delete(`/api/dashboards/${dashboardId}`);
    }
  });
});

test.describe("Dashboard editor — uncovered states", () => {
  // Each test's own dashboard, deleted by id afterwards (#1784).
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
    dashboardCleanup = undefined;
  });

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const name = `Editor Test ${uid()}`;
    const { id, cleanup } = await createTestDashboard(page.request, name);
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
  });

  test("should show empty state in editor with Add Widget CTA", async ({
    page,
  }) => {
    await expect(page.getByText("No widgets yet")).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      page.getByText('Click "Add Widget" to get started.'),
    ).toBeVisible();
    const emptyStateBtn = page.getByRole("button", { name: "Add Widget" });
    await expect(emptyStateBtn.first()).toBeVisible();
  });

  test("should manage pages — add page", async ({ page }) => {
    // One page has no tabs row; Add page is a header action (#2252).
    await expect(page.getByRole("tablist")).toHaveCount(0);
    await page.getByRole("button", { name: "Add page" }).click();
    await expect(page.getByText("Page 2")).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText("Page 1")).toBeVisible();
  });

  test("admin should see Sharing button in editor toolbar", async ({
    page,
  }) => {
    await expect(page.getByRole("button", { name: "Sharing" })).toBeVisible({
      timeout: 10_000,
    });
  });

  test("admin should open sharing panel via sheet", async ({ page }) => {
    await expect(page.getByRole("button", { name: "Sharing" })).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole("button", { name: "Sharing" }).click();
    await expect(page.getByText("Sharing").first()).toBeVisible({
      timeout: 10_000,
    });
  });

  test("should rename a page via inline input", async ({ page }) => {
    // Pages are renamed from the tabs row, which two pages bring.
    await page.getByRole("button", { name: "Add page" }).click();
    await expect(page.getByText("Page 2")).toBeVisible({ timeout: 5_000 });
    // The options button belongs to the active tab: make it Page 1.
    await page.getByRole("tab", { name: "Page 1" }).click();
    await page
      .getByRole("button", { name: "Page options for Page 1" })
      .click({ force: true });
    await page.getByText("Rename").click();

    // The rename field appears, named for the page it renames (#2107)
    const renameInput = page.getByRole("textbox", {
      name: "Rename page Page 1",
    });
    await renameInput.fill("Overview");
    await page.keyboard.press("Enter");

    // Tab text should change to "Overview"
    await expect(page.getByText("Overview")).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText("Page 1")).not.toBeVisible();
  });

  test("should delete a page when multiple pages exist", async ({ page }) => {
    // Add a second page
    await page.getByRole("button", { name: "Add page" }).click();
    await expect(page.getByText("Page 2")).toBeVisible({ timeout: 5_000 });

    // Open page options for Page 2 and delete
    await page
      .getByRole("button", { name: "Page options for Page 2" })
      .click({ force: true });
    await page.getByText("Delete page").click();

    // Page 2 is gone, and with one page left the tabs row goes too.
    await expect(page.getByText("Page 2")).not.toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole("tablist")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add page" })).toBeVisible();
  });

  test("should navigate between pages in view mode", async ({ page }) => {
    test.setTimeout(90_000);
    // Add a widget on Page 1
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Single Value" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(dialog, page, "RETURN 42 AS answer");
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });

    // Add a second page
    await page.getByRole("button", { name: "Add page" }).click();
    await expect(page.getByText("Page 2")).toBeVisible({ timeout: 5_000 });
    // Click on Page 2 tab
    await page.getByText("Page 2").click();

    // Add widget on Page 2
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog2 = page.getByRole("dialog", { name: "Add Widget" });
    await dialog2
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();
    await dialog2
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();
    await typeInEditor(dialog2, page, "MATCH (m:Movie) RETURN m.title LIMIT 3");
    await dialog2.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog2).not.toBeVisible({ timeout: 5_000 });

    // Save, and wait for it to land before navigating away (#1767)
    await saveDashboard(page);

    // Go to view mode — extract dashboard ID from URL and navigate directly
    const editUrl = page.url();
    const viewUrl = editUrl.replace(/\/edit$/, "");
    await page.goto(viewUrl);
    await page.waitForURL(/\/[\w-]+$/, { timeout: 15_000 });

    // Both page tabs should be visible
    await expect(page.getByText("Page 1")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Page 2")).toBeVisible();

    // Widget from Page 1 should be visible initially
    await expect(
      page.locator("[data-testid='widget-card']").first(),
    ).toBeVisible({ timeout: 15_000 });
  });
});
