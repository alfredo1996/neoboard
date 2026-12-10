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
    const sentence = `Movies per release year ${uid()}`;
    const saved = await page.request.put("/api/model-provider", {
      data: {
        kind: "openai-compatible",
        baseUrl: stub.baseUrl,
        apiKey: "sk-e2e-never-shown",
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
      // Describe itself never touches the database: no preview had run when
      // the generated query came back. The editor's own debounced auto-preview
      // (read-only, as for any edit) runs it afterwards.
      let runsWhenGenerated = -1;
      page.on("response", (res) => {
        if (
          res.url().includes("/api/ai/generate-query") &&
          res.request().method() === "POST"
        ) {
          runsWhenGenerated = previewRuns;
        }
      });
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

      await field.fill(sentence);
      await field.press("Enter");

      const cm = dialog.locator("[data-testid='codemirror-container']");
      await expect(async () => {
        const doc = await cm.evaluate((el: HTMLElement) =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (el as any).__cmView.state.doc.toString(),
        );
        expect(doc).toBe(
          "MATCH (m:Movie) WHERE m.released >= 1990 RETURN m.released AS year, count(m) AS movies ORDER BY year",
        );
      }).toPass({ timeout: 15_000 });
      const note = dialog.getByTestId("describe-note");
      await expect(note).toContainText("From the model:");
      await expect(note).toContainText("Movie");
      await expect(note).toContainText("released");
      expect(runsWhenGenerated).toBe(0);
      // What left NeoBoard: the sentence and the model's names, no key.
      const sent = stub.lastBody();
      expect(sent).toContain(sentence);
      expect(sent).toContain("Movie");
      console.log(
        `describe request bytes: ${Buffer.byteLength(sent)}, terms: ${sent.split('\\"kind\\"').length - 1}`,
      );

      if (BUILT) {
        await page.screenshot({
          path: `${BUILT}/after-describe-${SCHEME}.png`,
        });
      }

      await expect(getPreview(dialog)).toBeVisible({ timeout: 15_000 });
      await expect(getPreview(dialog).locator("canvas").first()).toBeVisible({
        timeout: 15_000,
      });
      expect(previewRuns).toBeGreaterThan(0);

      const auditUrl = "/api/audit-logs?action=query.generate&limit=100";
      await expect
        .poll(
          async () =>
            ((await (await page.request.get(auditUrl)).json()).data ?? [])
              .length,
          { timeout: 10_000 },
        )
        .toBeGreaterThanOrEqual(1);
      const { data: rows } = await (await page.request.get(auditUrl)).json();
      expect(rows[0]).toMatchObject({
        action: "query.generate",
        resourceType: "connection",
        details: { chartType: "bar" },
      });
      // Never the sentence or the query.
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
