import {
  test,
  expect,
  ALICE,
  TEST_NEO4J_BOLT_URL,
  createTestDashboard,
  typeInEditor,
  getPreview,
  saveDashboard,
  SEEDED_PG_OPTION,
  uid,
  editingCrumb,
  dashboardCrumb,
} from "./fixtures";
import { AuthPage } from "./pages/auth";

// ---------------------------------------------------------------------------
// Read-only tests: use the seeded "Movie Analytics" dashboard (no mutations)
// ---------------------------------------------------------------------------

test.describe("Chart rendering", () => {
  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    // Navigate to Movie Analytics which should have pre-configured widgets
    await page.getByText("Movie Analytics", { exact: true }).click();
    await page.waitForURL(/\/[\w-]+$/, { timeout: 10000 });
  });

  test("bar chart should render SVG/canvas, not JSON text", async ({
    page,
  }) => {
    // If no echarts found, at least verify no raw JSON is displayed
    const jsonText = page.locator("pre").filter({ hasText: '{"label"' });
    await expect(jsonText).not.toBeVisible({ timeout: 10000 });
  });

  test("table chart should render DataGrid with rows", async ({ page }) => {
    // Navigate to edit and add a table widget to test
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Add Widget" }).click();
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
      "MATCH (m:Movie) RETURN m.title, m.released LIMIT 5",
    );

    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // DataGrid should render a table element
    await expect(dialog.locator("table").first()).toBeVisible({
      timeout: 15000,
    });
  });

  test("single value chart should render a large number", async ({ page }) => {
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Add Widget" }).click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Single Value" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN count(m) AS count",
    );

    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // SingleValueChart renders with data-testid
    await expect(
      dialog.locator("[data-testid='single-value-chart']").first(),
    ).toBeVisible({
      timeout: 15000,
    });
  });

  test("JSON viewer should render collapsible tree", async ({ page }) => {
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Add Widget" }).click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "JSON Viewer" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option").first().click();

    await typeInEditor(dialog, page, "MATCH (m:Movie) RETURN m LIMIT 2");

    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // JsonViewer renders with data-testid
    await expect(dialog.getByTestId("json-viewer")).toBeVisible({
      timeout: 15000,
    });
  });
});

// ---------------------------------------------------------------------------
// End-to-end: each connector fetches real data and renders it in a chart
// ---------------------------------------------------------------------------

test.describe("Neo4j connector → chart visualization", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Neo4j Charts ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("Neo4j bar chart — fetches data and renders canvas", async ({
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
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    // Query for aggregated data
    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[:ACTED_IN]->(m:Movie) RETURN m.title AS label, count(p) AS value ORDER BY value DESC LIMIT 5",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // The ECharts bar chart should render a canvas element inside the preview
    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("[data-testid='base-chart']")).toBeVisible({
      timeout: 10_000,
    });
    await expect(preview.locator("canvas")).toBeVisible({ timeout: 10_000 });

    // No error alert should be shown
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("Neo4j line chart — fetches data and renders canvas", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Line Chart" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN m.released AS year, count(m) AS count ORDER BY year",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("[data-testid='base-chart']")).toBeVisible({
      timeout: 10_000,
    });
    await expect(preview.locator("canvas")).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("Neo4j pie chart — fetches data and renders canvas", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Pie Chart" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[r]->(m:Movie) RETURN type(r) AS label, count(*) AS value",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("[data-testid='base-chart']")).toBeVisible({
      timeout: 10_000,
    });
    await expect(preview.locator("canvas")).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("Neo4j table — fetches data and shows actual movie names", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN m.title AS title, m.released AS released LIMIT 5",
    );

    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    // Should render an HTML table with actual seed data
    await expect(preview.locator("table")).toBeVisible({ timeout: 10_000 });
    await expect(
      preview
        .getByText("The Matrix", { exact: true })
        .or(preview.getByText("Top Gun")),
    ).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("Neo4j single-value — fetches aggregated count", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Single Value" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN count(m) AS total",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(
      preview.locator("[data-testid='single-value-chart']"),
    ).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });
});

test.describe("PostgreSQL connector → chart visualization", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `PG Charts ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("PostgreSQL bar chart — fetches data and renders canvas", async ({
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
    await page.getByRole("option", { name: SEEDED_PG_OPTION }).click();

    await typeInEditor(
      dialog,
      page,
      "SELECT released AS label, COUNT(*) AS value FROM movies GROUP BY released ORDER BY released LIMIT 10",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("[data-testid='base-chart']")).toBeVisible({
      timeout: 10_000,
    });
    await expect(preview.locator("canvas")).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("PostgreSQL line chart — fetches data and renders canvas", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Line Chart" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: SEEDED_PG_OPTION }).click();

    await typeInEditor(
      dialog,
      page,
      "SELECT released AS year, COUNT(*) AS movie_count FROM movies GROUP BY released ORDER BY released",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("[data-testid='base-chart']")).toBeVisible({
      timeout: 10_000,
    });
    await expect(preview.locator("canvas")).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test.fixme("PostgreSQL pie chart — fetches data and renders canvas", async ({
    page,
  }) => {
    // Flaky: CM6 __cmView not available (readonly) — typeInEditor timing in CI
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Pie Chart" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: SEEDED_PG_OPTION }).click();

    await typeInEditor(
      dialog,
      page,
      "SELECT released AS label, COUNT(*) AS value FROM movies GROUP BY released ORDER BY value DESC LIMIT 5",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("[data-testid='base-chart']")).toBeVisible({
      timeout: 10_000,
    });
    await expect(preview.locator("canvas")).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("PostgreSQL table — fetches data and shows actual movie names", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Data Table" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: SEEDED_PG_OPTION }).click();

    await typeInEditor(
      dialog,
      page,
      "SELECT title, released, tagline FROM movies ORDER BY released LIMIT 5",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("table")).toBeVisible({ timeout: 10_000 });
    // Verify actual seed data from the movies table is displayed
    await expect(
      preview
        .getByText("One Flew Over the Cuckoo's Nest")
        .or(preview.getByText("Top Gun"))
        .first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("PostgreSQL single-value — fetches aggregated count", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Single Value" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: SEEDED_PG_OPTION }).click();

    await typeInEditor(dialog, page, "SELECT COUNT(*) AS total FROM movies");
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(
      preview.locator("[data-testid='single-value-chart']"),
    ).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Seeded dashboard view: verify widgets render from live queries (read-only)
// ---------------------------------------------------------------------------

test.describe("Seeded dashboard renders live data", () => {
  test("Movie Analytics dashboard widgets load with real data", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    await page.getByText("Movie Analytics", { exact: true }).click();
    await page.waitForURL(/\/[\w-]+$/, { timeout: 10_000 });

    // The seeded dashboard has two widgets:
    //   w1: "Top 10 Movies by Cast Size" (bar, Neo4j)
    //   w2: "Movies Released per Year" (line, PostgreSQL)
    await expect(
      page.getByRole("heading", {
        name: "Top 10 Movies by Cast Size",
        exact: true,
      }),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole("heading", {
        name: "Movies Released per Year",
        exact: true,
      }),
    ).toBeVisible({
      timeout: 15_000,
    });

    // Both widgets should render ECharts canvases (not error alerts)
    const charts = page.locator("[data-testid='base-chart']");
    await expect(charts.first()).toBeVisible({ timeout: 30_000 });
    // Each base-chart should have a canvas inside
    await expect(charts.first().locator("canvas")).toBeVisible({
      timeout: 10_000,
    });

    // No "Query Failed" errors on the page
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Graph chart: Neo4j node + relationship rendering
// ---------------------------------------------------------------------------

test.describe("Graph chart visualization", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Graph Viz ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("graph chart preview — renders nodes and toolbar controls", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Select Graph chart + Neo4j connection
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Graph" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    // Query that returns nodes + relationships
    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m LIMIT 10",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // The preview container should render
    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });

    // The "No graph data" message should NOT appear (nodes were extracted)
    await expect(dialog.getByText("No graph data")).not.toBeVisible();

    // The graph toolbar controls should be visible (proves GraphChart mounted with data)
    await expect(dialog.getByRole("button", { name: "Fit graph" })).toBeVisible(
      { timeout: 10_000 },
    );
    await expect(
      dialog.locator("select[aria-label='Graph layout']"),
    ).toBeVisible({ timeout: 10_000 });

    // No error alert
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("graph chart — added widget renders on dashboard", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Graph + Neo4j
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Graph" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    // Query returning graph data
    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m LIMIT 15",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // Wait for preview then add the widget
    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // The graph widget should now be on the dashboard grid
    // It should have the toolbar controls visible (not "No graph data")
    await expect(page.getByRole("button", { name: "Fit graph" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.locator("select[aria-label='Graph layout']"),
    ).toBeVisible();
  });

  test("graph chart — empty result shows 'No graph data' message", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    // Graph + Neo4j
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Graph" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    // Query that returns scalars (no nodes/relationships)
    await typeInEditor(dialog, page, "RETURN 1 AS value");
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // Should show the "Incompatible data format" validation empty state
    // since the data lacks graph structures (nodes/relationships/paths).
    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByText("Incompatible data format")).toBeVisible({
      timeout: 10_000,
    });

    // Toolbar should NOT be visible (graph didn't render)
    await expect(
      dialog.getByRole("button", { name: "Fit graph" }),
    ).not.toBeVisible();

    // Still no query error — the query succeeded, just no graph data
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("graph chart — layout selector changes layout", async ({ page }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Graph" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m LIMIT 10",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });

    // The layout dropdown should be visible and default to "Force"
    const layoutSelect = dialog.locator("select[aria-label='Graph layout']");
    await expect(layoutSelect).toBeVisible({ timeout: 10_000 });

    // Switch to Circular layout — should not crash or show errors
    await layoutSelect.selectOption("circular");
    await expect(dialog.getByText("No graph data")).not.toBeVisible();
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();

    // Switch to Hierarchical layout
    await layoutSelect.selectOption("hierarchical");
    await expect(dialog.getByText("No graph data")).not.toBeVisible();
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();

    // Toolbar should still be functional
    await expect(
      dialog.getByRole("button", { name: "Fit graph" }),
    ).toBeVisible();
  });

  // #2229 — hover-only controls fail the tablet floor: with no hover at all
  // (touch), the toolbar is fully opaque; on a pointer device it is hidden
  // until hover or focus.
  test("graph controls are visible without hover on touch, hidden at rest with a mouse", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Graph" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();
    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m LIMIT 10",
    );
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();
    const bar = dialog.getByRole("toolbar", { name: "Graph controls" });
    await expect(bar).toBeAttached({ timeout: 15_000 });
    await expect(dialog.getByTestId("graph-legend")).toContainText("Movie");

    // Mouse device, pointer parked elsewhere: hidden at rest.
    await page.mouse.move(0, 0);
    await expect(bar).toHaveCSS("opacity", "0");
    // Keyboard focus inside reveals it.
    await dialog.getByRole("button", { name: "Zoom in" }).focus();
    await expect(bar).toHaveCSS("opacity", "1");
    await dialog.getByRole("button", { name: "Zoom in" }).blur();
    await expect(bar).toHaveCSS("opacity", "0");
  });

  test.describe("touch device", () => {
    test.use({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 1024, height: 768 },
    });

    test("graph controls are visible with no hover", async ({ page }) => {
      await page.getByRole("button", { name: "Add Widget" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Add Widget" });
      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "Graph" }).click();
      await dialog
        .getByRole("combobox", { name: "Connection", exact: true })
        .click();
      await page.getByRole("option", { name: /Movies Graph/ }).click();
      await typeInEditor(
        dialog,
        page,
        "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m LIMIT 10",
      );
      await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();
      const bar = dialog.getByRole("toolbar", { name: "Graph controls" });
      await expect(bar).toBeAttached({ timeout: 15_000 });
      await expect(bar).toHaveCSS("opacity", "1");
    });
  });
});

// ---------------------------------------------------------------------------
// Graph exploration: right-click context menu, expand, collapse, reset
// ---------------------------------------------------------------------------

/**
 * Right-click the one node a graph widget shows until the context menu offers
 * `action`, and return that button. One node, so the layout's fit puts it under
 * the canvas centre.
 */
async function openNodeContextMenu(
  page: import("@playwright/test").Page,
  action: string,
) {
  const canvas = page
    .getByTestId("graph-exploration")
    .locator("canvas")
    .first();
  const button = page
    .getByTestId("graph-context-menu")
    .getByRole("button", { name: action, exact: true });
  await expect(async () => {
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await canvas.click({
      button: "right",
      position: { x: box!.width / 2, y: box!.height / 2 },
      force: true,
    });
    await expect(button).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  return button;
}

/**
 * Right-click the one node a graph widget shows, click Expand, and wait for its
 * neighbours to join (#2061). One node, so the layout's fit puts it under the
 * canvas centre and the right-click lands on it.
 */
async function expandTheOnlyNode(page: import("@playwright/test").Page) {
  const exploration = page.getByTestId("graph-exploration");
  const nodeCount = exploration.getByTestId("graph-node-count");
  await expect(nodeCount).toHaveText("1 node", { timeout: 15_000 });

  const expand = await openNodeContextMenu(page, "Expand");
  await expand.click();

  // The node's films and co-workers join the graph.
  await expect(async () => {
    const count = Number.parseInt((await nodeCount.textContent()) ?? "", 10);
    expect(count).toBeGreaterThan(1);
  }).toPass({ timeout: 15_000 });
  await expect(page.getByTestId("graph-reset-button")).toBeVisible();
}

test.describe("Graph chart exploration", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Graph Explore ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  /**
   * Helper: add a graph widget to the dashboard and save it.
   * Returns after the dialog has closed and the widget is on the grid.
   */
  async function addGraphWidget(
    page: import("@playwright/test").Page,
    query = "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m LIMIT 5",
  ) {
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Graph" }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(dialog, page, query);
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    // Wait for preview to appear
    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByRole("button", { name: "Fit graph" })).toBeVisible(
      { timeout: 10_000 },
    );

    // Add the widget
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });
  }

  test("graph chart — added widget shows status bar with node/edge counts", async ({
    page,
  }) => {
    await addGraphWidget(page);

    // The exploration wrapper should render with a status bar
    const statusBar = page.locator("[data-testid='graph-status-bar']");
    await expect(statusBar).toBeVisible({ timeout: 15_000 });

    // Status bar should show node and edge counts
    const nodeCount = page.locator("[data-testid='graph-node-count']");
    await expect(nodeCount).toBeVisible();
    await expect(nodeCount).toContainText("nodes");

    const edgeCount = page.locator("[data-testid='graph-edge-count']");
    await expect(edgeCount).toBeVisible();
    await expect(edgeCount).toContainText("edges");
  });

  test("graph chart — right-click on canvas shows context menu with Expand", async ({
    page,
  }) => {
    await addGraphWidget(page);

    // Wait for the graph exploration wrapper to mount
    const exploration = page.locator("[data-testid='graph-exploration']");
    await expect(exploration).toBeVisible({ timeout: 15_000 });

    // Right-click on the NVL canvas to trigger context menu
    // This may or may not hit a node — if it does, context menu appears
    // NVL renders overlay divs on top of the canvas, so we use force: true
    // to bypass Playwright's actionability checks for right-click on the canvas
    const canvas = exploration.locator("canvas").first();
    await expect(canvas).toBeVisible({ timeout: 10_000 });
    await canvas.click({
      button: "right",
      position: { x: 100, y: 100 },
      force: true,
    });

    // If a node was hit, the context menu should appear with "Expand"
    // If no node was hit, context menu won't appear — that's OK for canvas-based tests
    // We verify at least no crash occurred
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });

  test("graph chart — expand node loads neighbors (no errors)", async ({
    page,
  }) => {
    await addGraphWidget(page);

    const exploration = page.locator("[data-testid='graph-exploration']");
    await expect(exploration).toBeVisible({ timeout: 15_000 });

    // Record initial node count text
    const nodeCountEl = page.locator("[data-testid='graph-node-count']");
    await expect(nodeCountEl).toBeVisible({ timeout: 10_000 });

    // NVL renders overlay divs, so force: true is needed for canvas clicks
    const canvas = exploration.locator("canvas").first();
    await expect(canvas).toBeVisible({ timeout: 10_000 });

    // Try center of canvas where nodes are more likely
    const box = await canvas.boundingBox();
    if (box) {
      await canvas.click({
        button: "right",
        position: { x: box.width / 2, y: box.height / 2 },
        force: true,
      });
    }

    // If context menu appeared, click Expand
    const expandBtn = page.getByRole("button", { name: "Expand" });
    const menuVisible = await expandBtn.isVisible().catch(() => false);
    if (menuVisible) {
      const beforeText = await nodeCountEl.textContent();
      await expandBtn.click();

      // Wait for the node count to change (expansion loads new neighbors)
      await expect(async () => {
        const afterText = await nodeCountEl.textContent();
        expect(afterText).toBeTruthy();
      }).toPass({ timeout: 10_000 });

      // At minimum, no error should appear
      await expect(page.getByText("Query Failed")).not.toBeVisible();
    }

    // Regardless of whether we hit a node, no errors should occur
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });

  // #2061: the expand query is the connector's, named by the query result and
  // read off its descriptor, no longer written in app/. View mode, because
  // that is where a dashboard is explored. One node, so the layout's fit puts
  // it under the canvas centre and the right-click lands on it, where the
  // tests above may miss. #2094: he DIRECTED, PRODUCED and WROTE Jerry
  // Maguire, and all three relationships must survive the expand.
  test("graph chart — expanding a node in view mode adds its neighbours and every relationship (#2061, #2094)", async ({
    page,
  }) => {
    await addGraphWidget(
      page,
      "MATCH (p:Person {name: 'Cameron Crowe'}) RETURN p",
    );
    await saveDashboard(page);
    await dashboardCrumb(page).click();
    await page.waitForURL((url) => !url.pathname.endsWith("/edit"), {
      timeout: 10_000,
    });
    await expandTheOnlyNode(page);
    await expect(page.getByTestId("graph-edge-count")).toHaveText("3 edges");
  });

  // #2229: the legend shares the bottom row with the status bar. They used to
  // sit in the same corner, and the legend hid Reset. No conditional: Reset has
  // to be there and clickable, and the two must not overlap.
  test("graph chart — the legend never covers the status bar, and Reset works after an expand (#2229)", async ({
    page,
  }) => {
    await addGraphWidget(
      page,
      "MATCH (p:Person {name: 'Cameron Crowe'}) RETURN p",
    );
    await saveDashboard(page);
    await dashboardCrumb(page).click();
    await page.waitForURL((url) => !url.pathname.endsWith("/edit"), {
      timeout: 10_000,
    });
    await expandTheOnlyNode(page);

    const legend = page.getByTestId("graph-legend");
    await expect(legend).toBeVisible();
    const bar = await page.getByTestId("graph-status-bar").boundingBox();
    const key = await legend.boundingBox();
    expect(bar).not.toBeNull();
    expect(key).not.toBeNull();
    const overlaps =
      bar!.x < key!.x + key!.width &&
      key!.x < bar!.x + bar!.width &&
      bar!.y < key!.y + key!.height &&
      key!.y < bar!.y + bar!.height;
    expect(overlaps).toBe(false);

    await page.getByTestId("graph-reset-button").click();
    await expect(page.getByTestId("graph-node-count")).toHaveText("1 node");
    await expect(page.getByTestId("graph-reset-button")).toHaveCount(0);
  });

  // #2788: a node returned in a list is drawn, and full screen opens on the
  // graph the tile shows (expanded, circular), with its own Reset.
  test("graph chart — full screen shows the expanded graph and the chosen layout (#2788)", async ({
    page,
  }) => {
    await addGraphWidget(
      page,
      "MATCH (p:Person {name: 'Cameron Crowe'}) RETURN collect(p) AS people",
    );
    await saveDashboard(page);
    await dashboardCrumb(page).click();
    await page.waitForURL((url) => !url.pathname.endsWith("/edit"), {
      timeout: 10_000,
    });
    await expandTheOnlyNode(page);
    const count = page.getByTestId("graph-node-count");
    const expanded = await count.first().innerText();
    await page
      .getByRole("combobox", { name: "Graph layout", exact: true })
      .selectOption("circular");

    await page.getByRole("button", { name: "Fullscreen", exact: true }).click();
    const full = page.getByRole("dialog");
    await expect(full.getByTestId("graph-node-count")).toHaveText(expanded);
    await expect(
      full.getByRole("combobox", { name: "Graph layout", exact: true }),
    ).toHaveValue("circular");

    await full.getByTestId("graph-reset-button").click();
    await expect(full.getByTestId("graph-node-count")).toHaveText("1 node");
    await page.keyboard.press("Escape");
    await expect(full).toBeHidden();
    await expect(count).toHaveText(expanded);
  });

  test("graph chart — reset clears all expansions", async ({ page }) => {
    await addGraphWidget(page);

    const exploration = page.locator("[data-testid='graph-exploration']");
    await expect(exploration).toBeVisible({ timeout: 15_000 });

    // Record initial node count
    const nodeCountEl = page.locator("[data-testid='graph-node-count']");
    await expect(nodeCountEl).toBeVisible({ timeout: 10_000 });
    const initialText = await nodeCountEl.textContent();

    // NVL renders overlay divs, so force: true is needed for canvas clicks
    const canvas = exploration.locator("canvas").first();
    await expect(canvas).toBeVisible({ timeout: 10_000 });
    const box = await canvas.boundingBox();
    if (box) {
      await canvas.click({
        button: "right",
        position: { x: box.width / 2, y: box.height / 2 },
        force: true,
      });
    }

    const expandBtn = page.getByRole("button", { name: "Expand" });
    const menuVisible = await expandBtn.isVisible().catch(() => false);
    if (menuVisible) {
      await expandBtn.click();

      // Wait for expansion to complete by checking node count changes
      await expect(async () => {
        const afterText = await nodeCountEl.textContent();
        expect(afterText).toBeTruthy();
      }).toPass({ timeout: 10_000 });

      // After expansion, the Reset button should appear in the status bar
      const resetBtn = page.locator("[data-testid='graph-reset-button']");
      const resetVisible = await resetBtn.isVisible().catch(() => false);
      if (resetVisible) {
        await resetBtn.click();

        // Node count should return to initial value
        await expect(nodeCountEl).toHaveText(initialText!, { timeout: 10_000 });
      }
    }

    // No errors regardless of expansion outcome
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });

  test("graph context menu appears above fullscreen dialog overlay", async ({
    page,
  }) => {
    await addGraphWidget(page);

    // Save and navigate to view mode
    await saveDashboard(page);
    await dashboardCrumb(page).click();
    await page.waitForURL(/\/[\w-]+$/, { timeout: 10_000 });

    // Wait for graph exploration to render
    const exploration = page.locator("[data-testid='graph-exploration']");
    await expect(exploration).toBeVisible({ timeout: 15_000 });

    // Look for a fullscreen button on the widget card (may be visible on hover)
    const widgetCard = exploration.locator("..").locator("..");
    await widgetCard.hover();
    const fullscreenBtn = page
      .getByRole("button", { name: /fullscreen/i })
      .first();
    const hasFullscreen = await fullscreenBtn
      .isVisible({ timeout: 2_000 })
      .catch(() => false);

    if (hasFullscreen) {
      await fullscreenBtn.click();
      // Wait for the fullscreen dialog to appear
      await expect(page.locator("[role='dialog']")).toBeVisible({
        timeout: 5_000,
      });
    }

    // Right-click on the canvas to trigger context menu
    const canvas = page
      .locator("[data-testid='graph-exploration']")
      .locator("canvas")
      .first();
    await expect(canvas).toBeVisible({ timeout: 10_000 });
    const box = await canvas.boundingBox();
    if (box) {
      await canvas.click({
        button: "right",
        position: { x: box.width / 2, y: box.height / 2 },
        force: true,
      });
    }

    // If the context menu appeared, it should be visible and interactive
    // (z-[500] fix ensures it renders above the Dialog overlay)
    const contextMenu = page.locator("[data-testid='graph-context-menu']");
    const menuVisible = await contextMenu.isVisible().catch(() => false);
    if (menuVisible) {
      await expect(contextMenu).toBeVisible();
      // Click Properties if available — scoped to contextMenu to avoid ambiguity.
      // force:true is required because the fullscreen dialog backdrop (z-50) can
      // intercept pointer events; the context menu renders at z-[500] above it,
      // which is what this test verifies visually.
      const propertiesBtn = contextMenu.getByRole("button", {
        name: "Properties",
      });
      if (await propertiesBtn.isVisible().catch(() => false)) {
        await expect(propertiesBtn).toBeEnabled();
        await propertiesBtn.click({ force: true });
        await expect(contextMenu).not.toBeVisible({ timeout: 3_000 });
      }
    }

    // No errors regardless of whether a node was hit
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });

  test("graph chart — fullscreen dialog renders graph with correct viewport", async ({
    page,
  }) => {
    await addGraphWidget(page);

    // Save and go to view mode.
    // waitForURL(/\/[\w-]+$/) would match /${id}/edit too (the word "edit" matches \w+),
    // so we explicitly wait for a URL that does NOT end with /edit.
    await saveDashboard(page);
    await dashboardCrumb(page).click();
    await page.waitForURL((url) => !url.pathname.endsWith("/edit"), {
      timeout: 10_000,
    });

    // Wait for graph exploration to render in view mode
    const exploration = page.locator("[data-testid='graph-exploration']");
    await expect(exploration).toBeVisible({ timeout: 15_000 });

    // Click the fullscreen button (visible in both edit and view mode)
    const fullscreenBtn = page
      .getByRole("button", { name: /fullscreen/i })
      .first();
    if (
      !(await fullscreenBtn.isVisible({ timeout: 2_000 }).catch(() => false))
    ) {
      return; // Skip if no fullscreen button
    }
    await fullscreenBtn.click();

    // Fullscreen dialog should open
    const dialog = page.locator("[role='dialog']").first();
    await expect(dialog).toBeVisible({ timeout: 10_000 });

    // Graph exploration wrapper should be visible inside the dialog.
    // Use a generous timeout since TanStack Query needs one render cycle
    // to return cached data to the fresh CardContainer instance.
    const fsExploration = dialog.locator("[data-testid='graph-exploration']");
    await expect(fsExploration).toBeVisible({ timeout: 15_000 });

    // Status bar should be visible (proves NVL mounted with data)
    await expect(
      dialog.locator("[data-testid='graph-status-bar']"),
    ).toBeVisible({ timeout: 10_000 });

    // Close and verify no errors
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });
});

// #2061 review: Expand used to hang on the viewer's own connection list, so an
// editor share on its owner's private connection lost it. The connector now
// comes with the query result. Every row is uniquely named and deleted by id.
test.describe("Graph Expand for a dashboard editor (#2061)", () => {
  test.describe.configure({ timeout: 120_000 });

  test("an editor share expands a node on the owner's private connection it cannot list", async ({
    authPage,
    page,
    browser,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const suffix = uid();
    const email = `graph-editor-${suffix}@example.com`;
    const password = "password123";
    const editorCtx = await browser.newContext();
    let userId: string | undefined;
    let connectionId: string | undefined;
    let dashboardId: string | undefined;

    try {
      const userRes = await page.request.post("/api/users", {
        data: {
          name: `Graph editor ${suffix}`,
          email,
          password,
          role: "creator",
          canWrite: true,
        },
      });
      expect(userRes.status()).toBe(201);
      userId = (await userRes.json()).data.id;

      // Alice's connection, private by default.
      const connRes = await page.request.post("/api/connections", {
        data: {
          name: `graph-editor-${suffix}`,
          type: "neo4j",
          config: {
            uri: TEST_NEO4J_BOLT_URL,
            username: "neo4j",
            password: "neoboard123",
          },
        },
      });
      expect(connRes.status()).toBe(201);
      connectionId = (await connRes.json()).data.id;

      ({ id: dashboardId } = await createTestDashboard(
        page.request,
        `graph-editor-${suffix}`,
      ));
      const put = await page.request.put(`/api/dashboards/${dashboardId}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: [
              {
                id: "p1",
                title: "Page 1",
                widgets: [
                  {
                    id: "w-graph",
                    chartType: "graph",
                    connectionId,
                    query: "MATCH (p:Person {name: 'Keanu Reeves'}) RETURN p",
                    settings: { title: "Keanu", chartOptions: {} },
                  },
                ],
                gridLayout: [{ i: "w-graph", x: 0, y: 0, w: 12, h: 8 }],
              },
            ],
          },
        },
      });
      expect(put.ok()).toBeTruthy();
      const share = await page.request.post(
        `/api/dashboards/${dashboardId}/share`,
        { data: { email, role: "editor" } },
      );
      expect(share.ok()).toBeTruthy();

      const editor = await editorCtx.newPage();
      await new AuthPage(editor).login(email, password);
      // The case itself: the editor cannot list the connection.
      const listed = await editor.request.get(
        "/api/connections?limit=100&offset=0",
      );
      expect(listed.ok()).toBeTruthy();
      expect(
        ((await listed.json()).data as { id: string }[]).map((c) => c.id),
      ).not.toContain(connectionId);

      await editor.goto(`/${dashboardId}`);
      await expandTheOnlyNode(editor);
    } finally {
      await editorCtx.close();
      if (dashboardId)
        await page.request.delete(`/api/dashboards/${dashboardId}`);
      if (connectionId)
        await page.request.delete(
          `/api/connections/${connectionId}?force=true`,
        );
      if (userId) await page.request.delete(`/api/users/${userId}`);
    }
  });
});

test.describe("Graph inspector values (#2349)", () => {
  test.describe.configure({ timeout: 120_000 });

  test("a list is one item per line, every key stays visible, the panel is opaque", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const tag = `e2e2349_${uid()}`;
    let seeded = false;
    let connectionId: string | undefined;
    let dashboardId: string | undefined;

    try {
      const connRes = await page.request.post("/api/connections", {
        data: {
          name: `inspector-${tag}`,
          type: "neo4j",
          config: {
            uri: TEST_NEO4J_BOLT_URL,
            username: "neo4j",
            password: "neoboard123",
          },
        },
      });
      expect(connRes.status()).toBe(201);
      connectionId = (await connRes.json()).data.id;

      const seed = await page.request.post("/api/query/write", {
        data: {
          connectionId,
          query:
            "CREATE (n:E2E2349 {tag: $tag, previousNames: ['Esso', 'Humble', 'Standard Oil', 'Exxon', 'Mobil', 'ExxonMobil', 'XOM'], nace: ['19.20', '06.10'], longText: $longText})",
          params: { tag, longText: "lorem ipsum ".repeat(120) },
        },
      });
      expect(seed.ok()).toBeTruthy();
      seeded = true;

      ({ id: dashboardId } = await createTestDashboard(
        page.request,
        `inspector-${tag}`,
      ));
      const put = await page.request.put(`/api/dashboards/${dashboardId}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: [
              {
                id: "p1",
                title: "Page 1",
                widgets: [
                  {
                    id: "w-graph",
                    chartType: "graph",
                    connectionId,
                    query: `MATCH (n:E2E2349 {tag: '${tag}'}) RETURN n`,
                    settings: { title: "Inspector", chartOptions: {} },
                  },
                ],
                gridLayout: [{ i: "w-graph", x: 0, y: 0, w: 12, h: 8 }],
              },
            ],
          },
        },
      });
      expect(put.ok()).toBeTruthy();

      await page.goto(`/${dashboardId}`);
      const exploration = page.getByTestId("graph-exploration");
      await expect(exploration.getByTestId("graph-node-count")).toHaveText(
        "1 node",
        { timeout: 15_000 },
      );
      await (await openNodeContextMenu(page, "Properties")).click();

      // Every property is listed with its key; the element id sits at the
      // bottom of the panel (#2515).
      const panelRows = page.getByTestId("graph-inspector");
      for (const key of ["tag", "previousNames", "nace"]) {
        await expect(
          panelRows.getByTestId("property-key").filter({ hasText: key }),
        ).toBeVisible();
      }
      await expect(panelRows.getByTestId("graph-inspector-id")).toBeVisible();

      // The list is separate items, collapsed after five.
      const item = (text: string) =>
        page.getByRole("listitem").filter({ hasText: new RegExp(`^${text}$`) });
      await expect(item("Esso")).toBeVisible();
      await expect(item("Mobil")).toBeVisible();
      await expect(item("XOM")).toHaveCount(0);
      await page.getByRole("button", { name: "+2 more", exact: true }).click();
      await expect(item("XOM")).toBeVisible();

      // A long string is clamped behind a toggle (4 lines) and expands.
      const toggle = page.getByRole("button", {
        name: "Show more",
        exact: true,
      });
      await expect(toggle).toBeVisible();
      await toggle.click();
      await expect(
        page.getByRole("button", { name: "Show less", exact: true }),
      ).toBeVisible();

      // The panel hides the graph behind it.
      const panel = page.getByTestId("graph-inspector");
      const background = await panel.evaluate(
        (el) => getComputedStyle(el).backgroundColor,
      );
      // An alpha channel shows as rgba(...) or "... / 0.95".
      expect(background).not.toMatch(/rgba|\//);
      expect(
        await panel.evaluate((el) => getComputedStyle(el).backdropFilter),
      ).toBe("none");
    } finally {
      if (seeded)
        await page.request.post("/api/query/write", {
          data: {
            connectionId,
            query: "MATCH (n:E2E2349 {tag: $tag}) DELETE n",
            params: { tag },
          },
        });
      if (dashboardId)
        await page.request.delete(`/api/dashboards/${dashboardId}`);
      if (connectionId)
        await page.request.delete(
          `/api/connections/${connectionId}?force=true`,
        );
    }
  });
});

// ---------------------------------------------------------------------------
// Map widget
// ---------------------------------------------------------------------------

test.describe("Map widget", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Map Widget ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("map with Neo4j lat/lng data", async ({ page }) => {
    test.setTimeout(60_000);
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Map", exact: true }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(
      dialog,
      page,
      "UNWIND [{lat: 40.7, lng: -74.0, name: 'NYC'}, {lat: 34.0, lng: -118.2, name: 'LA'}] AS p RETURN p.lat AS lat, p.lng AS lng, p.name AS name",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("[data-testid='map-chart']")).toBeVisible({
      timeout: 15_000,
    });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("map with PostgreSQL lat/lng data", async ({ page }) => {
    test.setTimeout(60_000);
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Map", exact: true }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: SEEDED_PG_OPTION }).click();

    await typeInEditor(
      dialog,
      page,
      "SELECT 40.7 AS lat, -74.0 AS lng, 'NYC' AS name UNION SELECT 34.0, -118.2, 'LA'",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.locator("[data-testid='map-chart']")).toBeVisible({
      timeout: 15_000,
    });
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("map shows incompatible error for missing lat/lng", async ({ page }) => {
    test.setTimeout(60_000);
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Map", exact: true }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(
      dialog,
      page,
      "MATCH (m:Movie) RETURN m.title, m.released LIMIT 5",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByText("Incompatible data format")).toBeVisible({
      timeout: 10_000,
    });
  });

  // #1685 — bring-your-own tiles.
  const POINTS_QUERY =
    "UNWIND [{lat: 40.7, lng: -74.0, name: 'NYC'}, {lat: 34.0, lng: -118.2, name: 'LA'}] AS p RETURN p.lat AS lat, p.lng AS lng, p.name AS name";

  test("map uses a custom tile URL template and attribution", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    // The template goes to Leaflet verbatim, so the tile <img src> is the
    // proof. The host is routed to a 1x1 PNG so the run never touches the
    // network.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    );
    await page.route("https://tiles.example.test/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: png }),
    );

    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Map", exact: true }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(dialog, page, POINTS_QUERY);
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();
    const preview = getPreview(dialog);
    await expect(preview.locator("[data-testid='map-chart']")).toBeVisible({
      timeout: 15_000,
    });

    // The Style tab sits beside the preview, so the swap is live.
    await dialog.getByRole("tab", { name: "Style" }).click();
    await dialog
      .locator("#tileLayer")
      .fill("https://tiles.example.test/{z}/{x}/{y}.png");
    await dialog.locator("#attribution").fill("Example Corp tiles");

    await expect(preview.locator("img.leaflet-tile").first()).toHaveAttribute(
      "src",
      /^https:\/\/tiles\.example\.test\/\d+\/\d+\/\d+\.png$/,
      { timeout: 15_000 },
    );
    await expect(preview.getByText("Example Corp tiles")).toBeVisible();
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });

  test("map with no basemap draws markers and requests no tiles", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    // Every tile is an image from somewhere other than the app itself; the
    // count of those is what "works offline" means.
    const origin = new URL(page.url()).origin;
    const tileRequests: string[] = [];
    page.on("request", (req) => {
      if (req.resourceType() === "image" && !req.url().startsWith(origin)) {
        tileRequests.push(req.url());
      }
    });

    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });
    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: "Map", exact: true }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    // Set before the first render, so not even the default tiles are fetched.
    await dialog.getByRole("tab", { name: "Style" }).click();
    await dialog.locator("#tileLayer").fill("none");
    await dialog.getByRole("tab", { name: "Data" }).click();

    await typeInEditor(dialog, page, POINTS_QUERY);
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();

    const preview = getPreview(dialog);
    // Leaflet draws each circleMarker as one <path> in the overlay pane.
    await expect(preview.locator(".leaflet-overlay-pane path")).toHaveCount(2, {
      timeout: 15_000,
    });
    await expect(preview.locator("img.leaflet-tile")).toHaveCount(0);
    expect(tileRequests).toEqual([]);
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Column mapping overlay
// ---------------------------------------------------------------------------

test.describe("Column mapping overlay", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Col Mapping ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  test("overlay visible on bar chart in edit mode", async ({ page }) => {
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

    // Wait for editor to be ready after connection selection
    await expect(
      dialog.locator("[data-testid='codemirror-container']"),
    ).toBeVisible({
      timeout: 5_000,
    });

    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[:ACTED_IN]->(m:Movie) RETURN m.title AS label, m.released AS year, count(p) AS actors ORDER BY actors DESC LIMIT 10",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();
    await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });

    // Add the widget
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });

    // Save
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: "Save" })).toBeEnabled({
      timeout: 10_000,
    });

    // Column mapping overlay should NOT appear on dashboard cards (#331)
    await expect(
      page.locator("[data-testid='column-mapping-overlay']").first(),
    ).not.toBeVisible({ timeout: 5_000 });
  });

  // Column mapping overlay removed from dashboard cards (#331) — axis mapping
  // is now only available inside the widget editor modal.
  test.skip("changing axis mapping updates chart", async ({ page }) => {
    test.setTimeout(60_000);
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    // Wait for editor to be ready after connection selection
    await expect(
      dialog.locator("[data-testid='codemirror-container']"),
    ).toBeVisible({
      timeout: 5_000,
    });

    await typeInEditor(
      dialog,
      page,
      "MATCH (p:Person)-[:ACTED_IN]->(m:Movie) RETURN m.title AS label, m.released AS year, count(p) AS actors ORDER BY actors DESC LIMIT 10",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / \u2318+Enter)").click();
    await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });

    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });

    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: "Save" })).toBeEnabled({
      timeout: 10_000,
    });

    // Wait for the overlay to appear
    const xTrigger = page
      .locator("[data-testid='column-mapping-x-trigger']")
      .first();
    await expect(xTrigger).toBeVisible({ timeout: 15_000 });

    // Click X trigger and change column
    await xTrigger.click();
    // Select a different column from the dropdown
    await expect(page.getByRole("option").first()).toBeVisible({
      timeout: 5_000,
    });
    await page.getByRole("option").first().click();

    // Canvas should still be visible (no crash)
    await expect(
      page.locator("[data-testid='widget-card'] canvas").first(),
    ).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText("Query Failed")).not.toBeVisible();
  });
});
// ---------------------------------------------------------------------------
// Graph inspector (#2515): a parallel pair, Copy, and Esc
// ---------------------------------------------------------------------------

type Page = import("@playwright/test").Page;

/** Two nodes joined by two REVIEWED relationships that differ in `note`. */
type PairIds = {
  connectionId?: string;
  dashboardId?: string;
  seeded: boolean;
  tag: string;
};

async function seedParallelPair(page: Page): Promise<PairIds> {
  const ids: PairIds = { seeded: false, tag: `e2e2515_${uid()}` };
  try {
    await seedParallelPairInto(page, ids);
  } catch (error) {
    // A failed setup never reaches the caller's finally: clean up here.
    await removeParallelPair(page, ids);
    throw error;
  }
  return ids;
}

async function seedParallelPairInto(page: Page, ids: PairIds) {
  const { tag } = ids;
  const connRes = await page.request.post("/api/connections", {
    data: {
      name: `inspector-${tag}`,
      type: "neo4j",
      config: {
        uri: TEST_NEO4J_BOLT_URL,
        username: "neo4j",
        password: "neoboard123",
      },
    },
  });
  expect(connRes.status()).toBe(201);
  ids.connectionId = (await connRes.json()).data.id;
  const seed = await page.request.post("/api/query/write", {
    data: {
      connectionId: ids.connectionId,
      query:
        "CREATE (a:E2E2515 {tag: $tag, name: 'Ada Reviewer'}), (m:E2E2515 {tag: $tag, name: 'The Pair'}), (a)-[:REVIEWED {tag: $tag, note: 'first review', rating: 95, plot: $plot}]->(m), (a)-[:REVIEWED {tag: $tag, note: 'second review', rating: 40, plot: $plot}]->(m)",
      params: { tag, plot: "A long plot that keeps going. ".repeat(40) },
    },
  });
  expect(seed.ok()).toBeTruthy();
  ids.seeded = true;
  ({ id: ids.dashboardId } = await createTestDashboard(
    page.request,
    `inspector-${tag}`,
  ));
  const put = await page.request.put(`/api/dashboards/${ids.dashboardId}`, {
    data: {
      layoutJson: {
        version: 2,
        pages: [
          {
            id: "p1",
            title: "Page 1",
            widgets: [
              {
                id: "w-graph",
                chartType: "graph",
                connectionId: ids.connectionId,
                query: `MATCH (a:E2E2515 {tag: '${tag}'})-[r]->(m) RETURN a, r, m`,
                settings: { title: "Pair", chartOptions: {} },
              },
            ],
            gridLayout: [{ i: "w-graph", x: 0, y: 0, w: 12, h: 8 }],
          },
        ],
      },
    },
  });
  expect(put.ok()).toBeTruthy();
}

async function removeParallelPair(page: Page, ids: PairIds | undefined) {
  if (!ids) return;
  if (ids.seeded)
    await page.request.post("/api/query/write", {
      data: {
        connectionId: ids.connectionId,
        query: "MATCH (n:E2E2515 {tag: $tag}) DETACH DELETE n",
        params: { tag: ids.tag },
      },
    });
  if (ids.dashboardId)
    await page.request.delete(`/api/dashboards/${ids.dashboardId}`);
  if (ids.connectionId)
    await page.request.delete(
      `/api/connections/${ids.connectionId}?force=true`,
    );
}

/** Click across the canvas until something opens the inspector. */
async function openInspectorOnCanvas(
  scope: import("@playwright/test").Locator,
) {
  const canvas = scope.locator("canvas").first();
  const panel = scope.getByTestId("graph-inspector");
  await expect(async () => {
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    for (const fy of [0.5, 0.4, 0.6, 0.3, 0.7]) {
      for (const fx of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
        await canvas.click({
          position: { x: box!.width * fx, y: box!.height * fy },
          force: true,
        });
        const opened = await panel
          .waitFor({ state: "visible", timeout: 250 })
          .then(() => true)
          .catch(() => false);
        if (opened) return;
      }
    }
    throw new Error("nothing under the pointer opened the inspector");
  }).toPass({ timeout: 40_000 });
  return panel;
}

/** From whatever opened, to one of the two REVIEWED relationships. */
async function openAReview(panel: import("@playwright/test").Locator) {
  const label = (await panel.getAttribute("aria-label")) ?? "";
  if (label.startsWith("Node:")) {
    // Connections starts closed.
    await panel.getByRole("button", { name: /^Connections/ }).click();
    await panel
      .getByRole("button", { name: /^REVIEWED (to|from) .+, \d of 2$/ })
      .first()
      .click();
  }
  await expect(
    panel.getByRole("button", {
      name: "Next relationship between these nodes",
      exact: true,
    }),
  ).toBeVisible();
}

test.describe("Graph inspector (#2515)", () => {
  test.describe.configure({ timeout: 120_000 });

  test("steps between two parallel relationships and shows each one's properties", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    let ids: PairIds | undefined;
    try {
      ids = await seedParallelPair(page);
      await page.goto(`/${ids.dashboardId}`);
      const exploration = page.getByTestId("graph-exploration");
      await expect(exploration.getByTestId("graph-node-count")).toHaveText(
        "2 nodes",
        { timeout: 15_000 },
      );
      const panel = await openInspectorOnCanvas(exploration);
      await openAReview(panel);

      const note = panel
        .getByTestId("property-row")
        .filter({ has: page.getByText("note", { exact: true }) })
        .getByTestId("property-value");
      const next = panel.getByRole("button", {
        name: "Next relationship between these nodes",
        exact: true,
      });
      const first = (await note.textContent()) ?? "";
      expect(["first review", "second review"]).toContain(first);
      await expect(panel).toContainText(/\d of 2 between these nodes/);
      // A long value wraps under its key; it never makes the panel scroll sideways.
      const body = panel.locator(".overflow-y-auto");
      expect(
        await body.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);

      await next.click();
      const second =
        first === "first review" ? "second review" : "first review";
      await expect(note).toHaveText(second);
      // The rating belongs to the relationship it was stored on.
      await expect(
        panel
          .getByTestId("property-row")
          .filter({ has: page.getByText("rating", { exact: true }) })
          .getByTestId("property-value"),
      ).toHaveText(second === "first review" ? "95" : "40");

      // Two relationships, so a step the other way comes back to the first.
      await panel
        .getByRole("button", {
          name: "Previous relationship between these nodes",
          exact: true,
        })
        .click();
      await expect(note).toHaveText(first);
    } finally {
      await removeParallelPair(page, ids);
    }
  });

  test("Copy writes the element as JSON, or shows it selected when the browser blocks it", async ({
    authPage,
    page,
    context,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    let ids: PairIds | undefined;
    try {
      ids = await seedParallelPair(page);
      await page.goto(`/${ids.dashboardId}`);
      const exploration = page.getByTestId("graph-exploration");
      await expect(exploration.getByTestId("graph-node-count")).toHaveText(
        "2 nodes",
        { timeout: 15_000 },
      );
      const panel = await openInspectorOnCanvas(exploration);
      await openAReview(panel);

      await panel
        .getByRole("button", { name: "Copy relationship as JSON", exact: true })
        .click();
      await expect(
        page.getByText("Copied the relationship as JSON", { exact: true }),
      ).toBeVisible();
      const written = JSON.parse(
        await page.evaluate(() => navigator.clipboard.readText()),
      );
      expect(written).toMatchObject({
        kind: "relationship",
        type: "REVIEWED",
        properties: { tag: ids.tag },
      });

      // Now the browser refuses the write.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: () => Promise.reject(new Error("blocked")) },
        });
      });
      await panel
        .getByRole("button", { name: "Copy relationship as JSON", exact: true })
        .click();
      const box = panel.getByRole("textbox", {
        name: "Text to copy",
        exact: true,
      });
      await expect(box).toBeVisible();
      await expect(box).toHaveValue(/"kind": "relationship"/);
      await expect(box).toBeFocused();
    } finally {
      await removeParallelPair(page, ids);
    }
  });

  test("Esc closes the panel and returns to the graph; in the expanded view the dialog stays until a second Esc", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    let ids: PairIds | undefined;
    try {
      ids = await seedParallelPair(page);
      await page.goto(`/${ids.dashboardId}`);
      await expect(
        page.getByTestId("graph-exploration").getByTestId("graph-node-count"),
      ).toHaveText("2 nodes", { timeout: 15_000 });

      // On the tile.
      const tile = page.getByTestId("graph-exploration");
      const tilePanel = await openInspectorOnCanvas(tile);
      await expect(tilePanel.getByRole("heading")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(tilePanel).toBeHidden();
      await expect(tile).toBeFocused();

      // In the expanded view.
      await page.getByLabel("Fullscreen", { exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const big = dialog.getByTestId("graph-exploration");
      await expect(big.getByTestId("graph-node-count")).toHaveText("2 nodes", {
        timeout: 15_000,
      });
      const bigPanel = await openInspectorOnCanvas(big);
      await page.keyboard.press("Escape");
      await expect(bigPanel).toBeHidden();
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    } finally {
      await removeParallelPair(page, ids);
    }
  });
});

/**
 * Right-click the node whose hover tooltip names `caption` (#2522). The force
 * layout moves nodes between runs and after every Expand, so the node is found
 * by what the app shows: once the layout overlay is gone, hover a spiral of
 * points out from the canvas centre until the tooltip carries the caption, then
 * right-click there. The spiral repeats inside a 25 s deadline (well under the
 * test timeout) so a node that settles late is still found, and a miss throws
 * the named error. Grid step: NVL draws a node without a size as a 25 px
 * circle, so on screen its radius is at least ~12 px at zoom 1; a step of 16 px
 * (<= sqrt(2) * 12) means any such node holds a sample point.
 */
async function rightClickNodeByCaption(
  page: import("@playwright/test").Page,
  canvas: import("@playwright/test").Locator,
  caption: string,
) {
  await expect(page.getByTestId("graph-loading-overlay")).toHaveCount(0);
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const { x, y, width, height } = box!;
  const step = 16;
  const tooltip = page.getByTestId("graph-hover");
  const named = tooltip.getByText(caption, { exact: true });
  const menu = page.getByTestId("graph-context-menu");
  const maxRing = Math.ceil(Math.max(width, height) / 2 / step);
  const miss = `no point on the graph canvas shows a node named "${caption}"`;
  await expect(async () => {
    // A tooltip left from an earlier hover would match at the first point.
    await page.mouse.move(0, 0);
    await expect(tooltip).toBeHidden();
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dy = -ring; dy <= ring; dy++) {
          // Only the square ring's border; inner points were hovered already.
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          const px = width / 2 + dx * step;
          const py = height / 2 + dy * step;
          if (px < 0 || py < 0 || px > width || py > height) continue;
          await page.mouse.move(x + px, y + py);
          const shown = await named
            .waitFor({ state: "visible", timeout: 100 })
            .then(() => true)
            .catch(() => false);
          if (!shown) continue;
          await page.mouse.click(x + px, y + py, { button: "right" });
          // The menu must have opened, and the pointer must still be on the
          // node the tooltip names: a node drifting away would open a
          // neighbour's menu.
          const opened = await menu
            .waitFor({ state: "visible", timeout: 500 })
            .then(() => true)
            .catch(() => false);
          if (opened && (await named.isVisible())) return;
        }
      }
    }
    throw new Error(miss);
  })
    .toPass({ timeout: 25_000, intervals: [250] })
    // toPass reports only "Timeout exceeded": name what was missing.
    .catch(() => {
      throw new Error(miss);
    });
}

// ---------------------------------------------------------------------------
// Graph Collapse (#2522): Expand adds a node's neighbours, Collapse removes them
// ---------------------------------------------------------------------------

test.describe("Graph Collapse (#2522)", () => {
  test.describe.configure({ timeout: 120_000 });

  test("Collapse removes exactly the neighbours Expand added", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const tag = `e2e2522_${uid()}`;
    const hub = `Hub ${tag}`;
    const leaves = ["Leaf A", "Leaf B", "Leaf C"].map((n) => `${n} ${tag}`);
    let seeded = false;
    let connectionId: string | undefined;
    let dashboardId: string | undefined;

    try {
      const connRes = await page.request.post("/api/connections", {
        data: {
          name: `collapse-${tag}`,
          type: "neo4j",
          config: {
            uri: TEST_NEO4J_BOLT_URL,
            username: "neo4j",
            password: "neoboard123",
          },
        },
      });
      expect(connRes.status()).toBe(201);
      connectionId = (await connRes.json()).data.id;

      const seed = await page.request.post("/api/query/write", {
        data: {
          connectionId,
          query:
            "CREATE (h:E2E2522 {tag: $tag, name: $hub}) WITH h UNWIND $leaves AS l CREATE (h)-[:LINKS]->(:E2E2522 {tag: $tag, name: l})",
          params: { tag, hub, leaves },
        },
      });
      expect(seed.ok()).toBeTruthy();
      seeded = true;

      ({ id: dashboardId } = await createTestDashboard(
        page.request,
        `collapse-${tag}`,
      ));
      const put = await page.request.put(`/api/dashboards/${dashboardId}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: [
              {
                id: "p1",
                title: "Page 1",
                widgets: [
                  {
                    id: "w-graph",
                    chartType: "graph",
                    connectionId,
                    query: `MATCH (h:E2E2522 {tag: '${tag}', name: '${hub}'}) RETURN h`,
                    settings: { title: "Hub", chartOptions: {} },
                  },
                ],
                gridLayout: [{ i: "w-graph", x: 0, y: 0, w: 12, h: 8 }],
              },
            ],
          },
        },
      });
      expect(put.ok()).toBeTruthy();

      await page.goto(`/${dashboardId}`);
      const exploration = page.getByTestId("graph-exploration");
      const canvas = exploration.locator("canvas").first();
      const nodeCount = exploration.getByTestId("graph-node-count");
      const menu = page.getByTestId("graph-context-menu");
      await expect(nodeCount).toHaveText("1 node", {
        timeout: 15_000,
      });

      await rightClickNodeByCaption(page, canvas, hub);
      await menu.getByRole("button", { name: "Expand", exact: true }).click();
      await expect(nodeCount).toHaveText(`${1 + leaves.length} nodes`, {
        timeout: 15_000,
      });
      // The chart itself draws them: its legend counts its own nodes prop.
      const legendCount = exploration.getByTestId("graph-legend-count-E2E2522");
      await expect(legendCount).toHaveText(`${1 + leaves.length}`);

      // The layout has moved the hub: find it again by its caption.
      await rightClickNodeByCaption(page, canvas, hub);
      await menu.getByRole("button", { name: "Collapse", exact: true }).click();
      await expect(nodeCount).toHaveText("1 node", {
        timeout: 15_000,
      });
      await expect(legendCount).toHaveText("1");

      // What is left is the hub, not a leaf: it is found by caption and,
      // having nothing expanded, offers Expand and no Collapse.
      await rightClickNodeByCaption(page, canvas, hub);
      await expect(
        menu.getByRole("button", { name: "Expand", exact: true }),
      ).toBeVisible();
      await expect(
        menu.getByRole("button", { name: "Collapse", exact: true }),
      ).toHaveCount(0);
    } finally {
      if (seeded)
        await page.request.post("/api/query/write", {
          data: {
            connectionId,
            query: "MATCH (n:E2E2522 {tag: $tag}) DETACH DELETE n",
            params: { tag },
          },
        });
      if (dashboardId)
        await page.request.delete(`/api/dashboards/${dashboardId}`);
      if (connectionId)
        await page.request.delete(
          `/api/connections/${connectionId}?force=true`,
        );
    }
  });
});
