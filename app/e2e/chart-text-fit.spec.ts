import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

/**
 * #2792 — a figure wider than its card was cut mid-digit with no mark. This is
 * the wiring check in a real layout engine; the canvas charts' text is asserted
 * on ECharts' own SVG in component/src/charts/__tests__/chart-text-fit.test.tsx.
 */
const widget = (
  id: string,
  chartType: string,
  query: string,
  chartOptions: Record<string, unknown> = {},
) => ({
  id,
  chartType,
  connectionId: "conn-neo4j-001",
  query,
  settings: { title: id, chartOptions },
});

const radarRows = `UNWIND ['Average delivery time','On-time delivery percentage','Monthly newsletter signups','Warehouse stock turnover','Returns'] AS indicator RETURN indicator, 60 AS value, 100 AS max`;
const slices = `UNWIND [['A',40],['D',38]] AS s RETURN s[0] AS name, s[1] AS value`;

const widgets = [
  widget("figure", "single-value", "RETURN 1234567.891 AS v", {
    prefix: "$",
    suffix: " USD",
  }),
  widget(
    "gauge",
    "gauge",
    "RETURN 'Revenue' AS category, 1234567.891 AS value",
    { max: 2000000, prefix: "$", suffix: " USD", colorPalette: "warm" },
  ),
  widget("caption", "pie", slices, {
    donut: true,
    donutCenterText: "Total items across every category we sell",
  }),
  widget("centred", "pie", slices, { donut: true, labelPosition: "center" }),
  widget("radar", "radar", radarRows),
];

test("long figures and names stay inside their cards (#2792)", async ({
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
              widgets,
              gridLayout: widgets.map((w, i) => ({
                i: w.id,
                x: (i % 3) * 4,
                y: Math.floor(i / 3) * 5,
                w: 4,
                h: 5,
              })),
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
      await expect(page.locator("canvas")).toHaveCount(4, { timeout: 20_000 });
    }
  } finally {
    await cleanup();
  }
});
