import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  getPreview,
  uid,
  editingCrumb,
} from "./fixtures";
import {
  startStubModelServer,
  type StubModelServer,
} from "./stub-model-server";

/**
 * Describe a chart (#2418). The provider is tenant-wide, so this spec is
 * `.serial` (it runs alone) and removes what it saved in a `finally`. The
 * model is a stub server on a free port: no real model is called.
 */
// The provider is workspace-wide: the first test saves one and the second
// needs none, so they run one after the other even with two workers.
test.describe.configure({ mode: "serial" });

let stub: StubModelServer;
test.beforeAll(async () => {
  stub = await startStubModelServer();
});
test.afterAll(async () => {
  await stub.close();
});

const BUILT = process.env.DESCRIBE_SHOTS_DIR;
const SCHEME = process.env.DESCRIBE_SCHEME === "dark" ? "dark" : "light";
test.use({ colorScheme: SCHEME });

test.describe("Describe in the widget editor (#2418)", () => {
  test("a sentence writes a query, nothing runs until Run, then the chart renders and the audit log shows it", async ({
    page,
    authPage,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const sentence = "Movies per release year";
    const KEY = "sk-e2e-never-shown";
    const auditUrl = "/api/audit-logs?action=query.generate&limit=100";
    const auditRows = async () =>
      (await (await page.request.get(auditUrl)).json()).data ?? [];
    const before = (await auditRows()).length;
    // The provider is workspace-wide: removed in its own finally, even if the
    // setup below or the dashboard's cleanup throws.
    try {
      const saved = await page.request.put("/api/model-provider", {
        data: {
          kind: "openai-compatible",
          baseUrl: stub.baseUrl,
          apiKey: KEY,
          model: "stub-model",
        },
      });
      expect(saved.ok()).toBe(true);
      const { id, cleanup } = await createTestDashboard(
        page.request,
        `Describe ${uid()}`,
      );
      try {
        let previewRuns = 0;
        await page.route("**/api/query", (route) => {
          previewRuns++;
          return route.continue();
        });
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
        const field = dialog.getByRole("textbox", {
          name: "Describe the chart you want",
          exact: true,
        });
        await expect(field).toBeDisabled();
        await expect(
          dialog.getByText("Choose a connection first.", { exact: true }),
        ).toBeVisible();

        await dialog
          .getByRole("combobox", { name: "Connection", exact: true })
          .click();
        await page.getByRole("option", { name: /Movies Graph/ }).click();
        await expect(field).toBeEnabled();

        const cm = dialog.locator("[data-testid='codemirror-container']");
        const doc = () =>
          cm.evaluate((el: HTMLElement) =>
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (el as any).__cmView.state.doc.toString(),
          );
        const BY_YEAR =
          "MATCH (m:Movie) WHERE m.released >= 1990 RETURN m.released AS year, count(m) AS movies ORDER BY year";
        const BY_DECADE =
          "MATCH (m:Movie) RETURN m.released / 10 * 10 AS decade, count(m) AS movies ORDER BY decade";
        const placeholder = dialog.getByText("Run a query to see the preview", {
          exact: true,
        });

        await field.fill(sentence);
        await field.press("Enter");
        await expect(async () => expect(await doc()).toBe(BY_YEAR)).toPass({
          timeout: 15_000,
        });
        const note = dialog.getByTestId("describe-note");
        await expect(note).toContainText("From the model:");
        await expect(note).toContainText("Movie");
        await expect(note).toContainText("released");
        // AC1: the query never runs by itself. The editor's debounce is
        // 800 ms (and 300 ms for the first run): wait well past both.
        await page.waitForTimeout(2_000);
        expect(previewRuns).toBe(0);
        await expect(placeholder).toBeVisible();

        // What left NeoBoard: the sentence and the model's names; the key only
        // in the Authorization header; no connection address.
        const sent = stub.lastBody();
        expect(sent).toContain(sentence);
        expect(sent).toContain("Movie");
        expect(sent).not.toContain(KEY);
        expect(sent).not.toMatch(/(bolt|neo4j)(\+\w+)?:\/\/|:7687/);
        expect(stub.last().auth).toBe(`Bearer ${KEY}`);
        if (BUILT) {
          await page.screenshot({
            path: `${BUILT}/after-describe-${SCHEME}.png`,
          });
        }

        // A second Describe over the first, still unrun: Restore is offered,
        // and the restored text is still not run by itself.
        await field.fill("Movies per decade");
        await field.press("Enter");
        await expect(async () => expect(await doc()).toBe(BY_DECADE)).toPass({
          timeout: 15_000,
        });
        const restore = note.getByRole("button", {
          name: "Restore previous query",
          exact: true,
        });
        await expect(restore).toBeVisible();
        if (BUILT) {
          await page.screenshot({
            path: `${BUILT}/restore-visible-${SCHEME}.png`,
          });
        }
        await restore.click();
        await expect(async () => expect(await doc()).toBe(BY_YEAR)).toPass({
          timeout: 5_000,
        });
        await page.waitForTimeout(2_000);
        expect(previewRuns).toBe(0);

        // The user's click is what runs it.
        await dialog.getByRole("button", { name: "Run", exact: true }).click();
        await expect(getPreview(dialog).locator("canvas").first()).toBeVisible({
          timeout: 15_000,
        });
        expect(previewRuns).toBeGreaterThan(0);

        // One audit row per generation (two), the newest scoped to this
        // connection and chart type; never the sentence or the query.
        await expect
          .poll(async () => (await auditRows()).length, { timeout: 10_000 })
          .toBe(before + 2);
        const rows = await auditRows();
        expect(rows[0]).toMatchObject({
          action: "query.generate",
          resourceType: "connection",
          details: { chartType: "bar" },
        });
        expect(JSON.stringify(rows)).not.toContain(sentence);
        expect(JSON.stringify(rows)).not.toContain("MATCH");

        // An answer that is not a query is refused and says so.
        await field.fill("write prose please");
        await field.press("Enter");
        await expect(
          dialog.getByText(
            "The model did not return a query. Try describing the chart in other words.",
            { exact: true },
          ),
        ).toBeVisible();
        if (BUILT) {
          await page.screenshot({ path: `${BUILT}/not-a-query-${SCHEME}.png` });
        }
      } finally {
        await cleanup();
      }
    } finally {
      await page.request.delete("/api/model-provider");
    }
  });

  test("no provider saved: the row is disabled with its message; a Form widget has no row", async ({
    page,
    authPage,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Describe off ${uid()}`,
    );
    try {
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
      await page.getByRole("option", { name: /Movies Graph/ }).click();
      await expect(
        dialog.getByText(
          "No model provider is set for this workspace. An admin sets one in Settings → Model provider.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        dialog.getByRole("textbox", {
          name: "Describe the chart you want",
          exact: true,
        }),
      ).toBeDisabled();
      // The editor has rendered, not only the row: the query editor and the
      // database list are in.
      await expect(
        dialog.locator("[data-testid='codemirror-container']"),
      ).toBeVisible();
      await expect(
        dialog.getByText("Connection default", { exact: true }),
      ).toBeVisible();
      if (BUILT)
        await page.screenshot({ path: `${BUILT}/no-provider-${SCHEME}.png` });

      await dialog
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "Form", exact: true }).click();
      await expect(
        dialog.getByRole("textbox", {
          name: "Describe the chart you want",
          exact: true,
        }),
      ).toHaveCount(0);
      if (BUILT)
        await page.screenshot({ path: `${BUILT}/form-no-row-${SCHEME}.png` });
    } finally {
      await cleanup();
    }
  });
});
