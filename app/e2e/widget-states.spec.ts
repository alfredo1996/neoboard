import fs from "node:fs";
import path from "node:path";
import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  putPage,
  typeInEditor,
  uid,
  editingCrumb,
} from "./fixtures";

function readSeed(file: string) {
  return JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, "../../scripts/demo", file),
      "utf-8",
    ),
  );
}

const HEALTHY_PG = "conn-pg-001";

test.describe("Widget editor", () => {
  // Each test's own dashboard, deleted by id afterwards (#1784).
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
    dashboardCleanup = undefined;
  });

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const name = `Widget States ${uid()}`;
    const { id, cleanup } = await createTestDashboard(page.request, name);
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
  });

  test.describe("uncovered states", () => {
    test("should show preview error for invalid query", async ({ page }) => {
      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });

      // Select a connection; no chart type is picked
      await dialog
        .getByRole("combobox", { name: "Connection", exact: true })
        .click();
      await page.getByRole("option").first().click();

      // Enter an invalid query into the CodeMirror editor
      await typeInEditor(dialog, page, "THIS IS NOT VALID CYPHER !!!");

      // Run the query
      await expect(
        dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
      ).toBeEnabled({ timeout: 10_000 });
      await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

      // Should show error indicator (icon button with aria-label describing the error)
      await expect(
        dialog.getByRole("button", { name: /query failed/i }),
      ).toBeVisible({ timeout: 15_000 });
    });

    test("chart type selector shows all chart types", async ({ page }) => {
      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });

      // The modal should show Connection and Chart Type selectors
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

      // Open the chart type dropdown (2nd combobox)
      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();

      // All standard chart types should be in the dropdown options
      await expect(
        page.getByRole("option", { name: "Bar Chart" }),
      ).toBeVisible();
      await expect(
        page.getByRole("option", { name: "Line Chart" }),
      ).toBeVisible();
      await expect(
        page.getByRole("option", { name: "Pie Chart" }),
      ).toBeVisible();
      await expect(
        page.getByRole("option", { name: "Data Table" }),
      ).toBeVisible();
      await expect(page.getByRole("option", { name: "Graph" })).toBeVisible();
      await expect(
        page.getByRole("option", { name: "Map", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("option", { name: "Single Value" }),
      ).toBeVisible();
      await expect(
        page.getByRole("option", { name: "JSON Viewer" }),
      ).toBeVisible();
      await expect(page.getByRole("option", { name: "Form" })).toBeVisible();

      // v0.8 chart types
      await expect(page.getByRole("option", { name: "Gauge" })).toBeVisible();
      await expect(page.getByRole("option", { name: "Sankey" })).toBeVisible();
      await expect(
        page.getByRole("option", { name: "Sunburst" }),
      ).toBeVisible();
      // Radar is registered but disabled in the picker (#1158); choropleth is
      // back (#2230);
      // treemap and circle packing are unregistered from the app (#1687).
      await expect(page.getByRole("option", { name: /^radar$/i })).toHaveCount(
        0,
      );
      await expect(page.getByRole("option", { name: /treemap/i })).toHaveCount(
        0,
      );
      await expect(
        page.getByRole("option", { name: /choropleth/i }),
      ).toBeVisible();
      await expect(
        page.getByRole("option", { name: /circle pack/i }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("option", { name: "Markdown" }),
      ).toBeVisible();
      await expect(page.getByRole("option", { name: "iFrame" })).toBeVisible();

      // Close by pressing Escape
      await page.keyboard.press("Escape");
    });
  });

  test.describe("actions menu", () => {
    test("widget card should show actions menu with edit and remove", async ({
      page,
    }) => {
      // Add a widget first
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
        "MATCH (m:Movie) RETURN m.title LIMIT 3",
      );

      await expect(
        dialog.getByRole("button", { name: "Add Widget" }),
      ).toBeEnabled({ timeout: 10_000 });
      await dialog.getByRole("button", { name: "Add Widget" }).click();
      await expect(dialog).not.toBeVisible({ timeout: 10_000 });

      // Open widget actions menu
      const actionsBtn = page
        .getByRole("button", { name: "Widget actions" })
        .last();
      await expect(actionsBtn).toBeVisible({ timeout: 10_000 });
      await actionsBtn.click();

      // Should show Edit and Remove menu items
      await expect(
        page.getByRole("menuitem", { name: "Edit Widget" }),
      ).toBeVisible();
      await expect(
        page.getByRole("menuitem", { name: "Remove" }),
      ).toBeVisible();
    });
  });
});

test.describe("Widget without connection", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("widget without connection shows 'No connection configured'", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);

    // Create a test dashboard via API
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `No Connection ${uid()}`,
    );
    dashboardCleanup = cleanup;

    // Add a widget with empty connectionId via the API
    await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "Main",
              widgets: [
                {
                  id: "w1",
                  chartType: "table",
                  connectionId: "",
                  query: "MATCH (m:Movie) RETURN m.title LIMIT 5",
                  settings: { title: "Broken Widget" },
                },
              ],
              gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 5 }],
            },
          ],
        },
      },
    });

    // Navigate to the dashboard (view mode)
    await page.goto(`/${id}`);

    // Assert "No connection configured" is visible on the widget
    await expect(page.getByText("No connection configured")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("view-mode query error shows a generic message, not the raw driver error (#1050)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);

    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Broken Query ${uid()}`,
    );
    dashboardCleanup = cleanup;

    // A real PG connection + a deliberately invalid query → the driver returns
    // a raw syntax error that must NOT reach a viewer.
    await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "Main",
              widgets: [
                {
                  id: "w1",
                  chartType: "table",
                  connectionId: "conn-pg-001",
                  query:
                    "SELECT zzz_no_such_column FROM definitely_not_a_table",
                  settings: { title: "Broken Widget" },
                },
              ],
              gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 5 }],
            },
          ],
        },
      },
    });

    // View mode (not /edit).
    await page.goto(`/${id}`);

    await expect(page.getByText("Query Failed")).toBeVisible({
      timeout: 15_000,
    });
    // Generic, sanitized copy — no raw driver/relation details.
    await expect(
      page.getByText("This widget couldn't load its data. Try again.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByText(/definitely_not_a_table|does not exist|syntax error/i),
    ).toHaveCount(0);
  });

  test("a form or graph on a connection that can't feed it shows as incompatible in view mode (#2137)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Incompatible ${uid()}`,
    );
    dashboardCleanup = cleanup;
    const put = await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "Main",
              widgets: ["graph", "form"].map((chartType) => ({
                id: `w-${chartType}`,
                chartType,
                connectionId: "conn-pg-001",
                query: "SELECT 1 AS n",
                settings: { title: chartType },
              })),
              gridLayout: [
                { i: "w-graph", x: 0, y: 0, w: 6, h: 4 },
                { i: "w-form", x: 6, y: 0, w: 6, h: 4 },
              ],
            },
          ],
        },
      },
    });
    expect(put.ok(), await put.text()).toBe(true);
    // The seeded connector can write; stub the flag the server hands viewers.
    await page.route(`**/api/dashboards/${id}`, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.connectorCapabilities["conn-pg-001"].supportsWrite = false;
      await route.fulfill({ response, json });
    });

    await page.goto(`/${id}`);

    // The graph's flag is the server's own answer; the form's is the stub.
    for (const [widget, missing, label] of [
      ["w-graph", "return graph data", "Graph"],
      ["w-form", "accept writes", "Form"],
    ]) {
      const card = page.locator(`[data-widget-id="${widget}"]`);
      await expect(card.getByText("Incompatible connection")).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        card.getByText(
          `This connection can't ${missing}, which ${label} widgets need.`,
          { exact: true },
        ),
      ).toBeVisible();
    }
  });
});

test.describe("Refresh button", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("widget with showRefreshButton shows refresh button and click re-fetches", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const res = await page.request.post("/api/dashboards", {
      data: { name: `Refresh ${uid()}` },
    });
    const { id } = (await res.json()).data;
    dashboardCleanup = async () => {
      await page.request.delete(`/api/dashboards/${id}`);
    };

    await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "Main",
              widgets: [
                {
                  id: "w1",
                  chartType: "table",
                  connectionId: "conn-neo4j-001",
                  query: "MATCH (m:Movie) RETURN m.title AS title LIMIT 5",
                  settings: {
                    title: "Movies",
                    chartOptions: { showRefreshButton: true },
                  },
                },
              ],
              gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 5 }],
            },
          ],
        },
      },
    });

    await page.goto(`/${id}`);
    // The heading, not a substring: "Movies Graph …" in the source line would match too.
    await expect(
      page.getByRole("heading", { name: "Movies", exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // Refresh button should be visible in the widget card header
    const widgetCard = page.getByTestId("widget-card").first();
    const refreshBtn = widgetCard.getByRole("button", { name: "Refresh" });
    await expect(refreshBtn).toBeVisible({ timeout: 10_000 });

    // Wait for data to load first
    await expect(page.locator("td").first()).toBeVisible({ timeout: 15_000 });

    // Click refresh — should trigger a new /api/query request
    const queryPromise = page.waitForResponse(
      (resp) => resp.url().includes("/api/query") && resp.status() === 200,
      { timeout: 15_000 },
    );
    await refreshBtn.click();
    await queryPromise;
    await expect(page.locator("td").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });
});

test.describe("Empty result set — No data UX", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  async function createWidgetDashboard(
    request: import("@playwright/test").APIRequestContext,
    chartType: string,
    query: string,
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `Empty ${chartType} ${uid()}` },
    });
    const { id } = (await res.json()).data;
    await request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "Page 1",
              widgets: [
                {
                  id: "w1",
                  chartType,
                  connectionId: "conn-neo4j-001",
                  query,
                  settings: { title: `Empty ${chartType}` },
                },
              ],
              gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 4 }],
            },
          ],
        },
      },
    });
    return {
      id,
      cleanup: async () => {
        await request.delete(`/api/dashboards/${id}`);
      },
    };
  }

  const EMPTY_QUERY = "MATCH (n:NonExistentLabel__E2E) RETURN n.name LIMIT 1";

  test("a loading widget's skeleton pulses, and stands still for a reduced-motion user (#2224)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createWidgetDashboard(
      page.request,
      "bar",
      EMPTY_QUERY,
    );
    dashboardCleanup = cleanup;

    // Hold the widget's query open so it stays on its loading card.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/query", async (route) => {
      await gate;
      await route.continue();
    });
    try {
      await page.goto(`/${id}`);
      const skeleton = page
        .locator("[data-loading='true'] .bg-skeleton")
        .first();
      await expect(skeleton).toBeVisible({ timeout: 15_000 });
      const animationName = () =>
        skeleton.evaluate((el) => getComputedStyle(el).animationName);
      // The suite runs as a reduced-motion user (playwright.config.ts).
      await expect.poll(animationName).toBe("none");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await expect.poll(animationName).toBe("skeleton-pulse");
    } finally {
      release();
    }
  });

  test("bar chart with empty result renders without error", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createWidgetDashboard(
      page.request,
      "bar",
      EMPTY_QUERY,
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}`);
    const widget = page.locator("[data-testid='widget-card']");
    await expect(widget).toBeVisible({ timeout: 15_000 });
    // The host stops a zero-row result before it reaches the plugin, so every
    // query-backed widget shows the same DOM "No data" status (#1584). The
    // chart's own empty state (`bar-chart-empty`, #1053) is now only reachable
    // from Storybook.
    await expect(
      widget.getByRole("status").filter({ hasText: "No data" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      widget.getByRole("heading", { name: "No data" }),
    ).toBeVisible();
    await expect(widget.getByTestId("bar-chart-empty")).not.toBeVisible();
    await expect(page.getByText("Query Failed")).not.toBeVisible();
    await expect(page.getByText("Incompatible data format")).not.toBeVisible();
  });

  test("table with empty result shows the host 'No data' state", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createWidgetDashboard(
      page.request,
      "table",
      EMPTY_QUERY,
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}`);
    // DataGrid's own "No results" is unreachable from the app now that the
    // host guards zero rows (#1584).
    await expect(page.getByRole("heading", { name: "No data" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("No results")).not.toBeVisible();
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });

  test("single-value with empty result says so instead of showing 0", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createWidgetDashboard(
      page.request,
      "single-value",
      EMPTY_QUERY,
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}`);
    const widget = page.locator("[data-testid='widget-card']");
    await expect(widget).toBeVisible({ timeout: 15_000 });
    // Printing 0 for "no rows" states a number that is not in the data (#1584).
    await expect(widget.getByRole("heading", { name: "No data" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(widget.getByText("0", { exact: true })).not.toBeVisible();
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });

  test("single-value with a null metric shows a dash, not 0 or the label", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createWidgetDashboard(
      page.request,
      "single-value",
      "RETURN '2026-09' AS label, null AS value",
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}`);
    const widget = page.locator("[data-testid='widget-card']");
    // A LEFT JOIN KPI with no row for this period is no data (#1671).
    await expect(widget.getByText("\u2014", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(widget.getByText("2026-09")).not.toBeVisible();
    await expect(widget.getByText("0", { exact: true })).not.toBeVisible();
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });

  test("pie chart with empty result renders without error", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createWidgetDashboard(
      page.request,
      "pie",
      EMPTY_QUERY,
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}`);
    const widget = page.locator("[data-testid='widget-card']");
    await expect(widget).toBeVisible({ timeout: 15_000 });
    // Was a canvas-only "No data" title, invisible to assistive tech (#1584).
    await expect(
      widget.getByRole("status").filter({ hasText: "No data" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      widget.getByRole("heading", { name: "No data" }),
    ).toBeVisible();
    await expect(widget.locator("canvas")).not.toBeVisible();
    await expect(page.getByText("Query Failed")).not.toBeVisible();
    await expect(page.getByText("Incompatible data format")).not.toBeVisible();
  });

  test("graph widget with empty result shows the host 'No data' state", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createWidgetDashboard(
      page.request,
      "graph",
      EMPTY_QUERY,
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}`);
    await expect(page.getByRole("heading", { name: "No data" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("No graph data")).not.toBeVisible();
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });

  test("empty state is distinct from error state", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createWidgetDashboard(
      page.request,
      "table",
      EMPTY_QUERY,
    );
    dashboardCleanup = cleanup;

    await page.goto(`/${id}`);
    // "No data" is DOM-visible text in a live region — verifiable, and clearly
    // not an error.
    await expect(page.getByRole("heading", { name: "No data" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Query Failed")).not.toBeVisible();
    await expect(page.getByText("Incompatible data format")).not.toBeVisible();
  });
});

test.describe("Manual run mode", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("widget with manualRun shows overlay and executes on click", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const res = await page.request.post("/api/dashboards", {
      data: { name: `ManualRun ${uid()}` },
    });
    const { id } = (await res.json()).data;
    dashboardCleanup = async () => {
      await page.request.delete(`/api/dashboards/${id}`);
    };

    await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "Main",
              widgets: [
                {
                  id: "w1",
                  chartType: "table",
                  connectionId: "conn-neo4j-001",
                  query: "MATCH (m:Movie) RETURN m.title AS title LIMIT 5",
                  settings: {
                    title: "Manual Table",
                    chartOptions: { manualRun: true },
                  },
                },
              ],
              gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 5 }],
            },
          ],
        },
      },
    });

    await page.goto(`/${id}`);
    await expect(
      page.getByRole("heading", { name: "Manual Table", exact: true }),
    ).toBeVisible({
      timeout: 15_000,
    });

    // Manual-run overlay should be visible
    const overlay = page.getByTestId("manual-run-overlay");
    await expect(overlay).toBeVisible({ timeout: 10_000 });
    await expect(overlay.getByText("Query execution is paused.")).toBeVisible();

    // Click "Run Query"
    await overlay.getByRole("button", { name: "Run Query" }).click();

    // Overlay should disappear and data should load
    await expect(overlay).not.toBeVisible({ timeout: 10_000 });
    await expect(page.locator("td").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });
});

test.describe("Cache forever mode", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("widget with cacheMode 'forever' shows refresh button even when showRefreshButton is false", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const res = await page.request.post("/api/dashboards", {
      data: { name: `CacheForever ${uid()}` },
    });
    const { id } = (await res.json()).data;
    dashboardCleanup = async () => {
      await page.request.delete(`/api/dashboards/${id}`);
    };

    await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "Main",
              widgets: [
                {
                  id: "w1",
                  chartType: "table",
                  connectionId: "conn-neo4j-001",
                  query: "MATCH (m:Movie) RETURN m.title AS title LIMIT 5",
                  settings: {
                    title: "Forever Cache",
                    chartOptions: {
                      cacheMode: "forever",
                      showRefreshButton: false,
                    },
                  },
                },
              ],
              gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 5 }],
            },
          ],
        },
      },
    });

    await page.goto(`/${id}`);
    await expect(
      page.getByRole("heading", { name: "Forever Cache", exact: true }),
    ).toBeVisible({
      timeout: 15_000,
    });

    // Data should load
    await expect(page.locator("td").first()).toBeVisible({ timeout: 15_000 });

    // Refresh button should be visible even though showRefreshButton is false
    const widgetCard = page.getByTestId("widget-card").first();
    const refreshBtn = widgetCard.getByRole("button", { name: "Refresh" });
    await expect(refreshBtn).toBeVisible({ timeout: 10_000 });

    // Click refresh — should trigger a new /api/query request
    const queryPromise = page.waitForResponse(
      (resp) => resp.url().includes("/api/query") && resp.status() === 200,
      { timeout: 15_000 },
    );
    await refreshBtn.click();
    await queryPromise;
    await expect(page.locator("td").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });
});

test.describe("Empty Message (#2335)", () => {
  test("UX-6: a table with no rows shows the Empty Message it was configured with", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    // The seeded Chart Reference widget, moved onto the test database.
    const reference = readSeed("chart-reference.json");
    const seeded = reference.layout.pages
      .flatMap((p: { widgets: { id: string }[] }) => p.widgets)
      .find((w: { id: string }) => w.id === "page-table-v-67");
    expect(seeded.settings.chartOptions.emptyMessage).toBe(
      "Nothing to show here yet.",
    );
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Empty message ${uid()}`,
    );
    try {
      await putPage(
        page.request,
        id,
        [{ ...seeded, connectionId: HEALTHY_PG }],
        [{ i: seeded.id, x: 0, y: 0, w: 6, h: 4 }],
      );
      await page.goto(`/${id}`);
      await expect(
        page.getByText("Nothing to show here yet.", { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        page.getByText("No data returned from the query.", { exact: true }),
      ).toHaveCount(0);
    } finally {
      await cleanup();
    }
  });
});
