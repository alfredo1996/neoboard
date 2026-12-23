import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

/**
 * #2792 — a figure wider than its card was cut mid-digit with no mark. This is
 * the wiring check in a real layout engine; the canvas charts' text is asserted
 * on ECharts' own SVG in component/src/charts/__tests__/chart-text-fit.test.tsx.
 */
const widget = {
  id: "figure",
  chartType: "single-value",
  connectionId: "conn-neo4j-001",
  query: "RETURN 1234567.891 AS v",
  settings: {
    title: "figure",
    chartOptions: { prefix: "$", suffix: " USD" },
  },
};

test("a long figure stays inside its card (#2792)", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await createTestDashboard(
    page.request,
    `Text fit ${uid()}`,
  );
  try {
    const saved = await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "One",
              widgets: [widget],
              gridLayout: [{ i: widget.id, x: 0, y: 0, w: 4, h: 5 }],
            },
          ],
        },
      },
    });
    expect(saved.ok()).toBe(true);

    const figure = page.getByTitle("$1234567.891 USD", { exact: true });
    for (const [width, colorScheme] of [
      [768, "light"],
      [1280, "dark"],
      [820, "dark"],
      [1440, "light"],
    ] as const) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/${id}`);
      await expect(figure).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(() => figure.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(0);
    }
  } finally {
    await cleanup();
  }
});
