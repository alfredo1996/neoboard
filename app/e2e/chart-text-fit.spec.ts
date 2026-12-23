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

// A list with no letters was held on one line and cut, with room for three.
test("a list wraps and stays whole in a two-row card (#2792)", async ({
  page,
  authPage,
}) => {
  const list = "1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144";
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
              widgets: [
                {
                  ...widget,
                  query: `RETURN '${list}' AS v`,
                  settings: {},
                },
              ],
              gridLayout: [{ i: widget.id, x: 0, y: 0, w: 2, h: 2 }],
            },
          ],
        },
      },
    });
    expect(saved.ok()).toBe(true);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${id}`);
    const figure = page.getByTitle(list, { exact: true });
    await expect(figure).toBeVisible({ timeout: 20_000 });
    // How far the text reaches past the card that clips it, down or right. As
    // the component measures: the bottom padding only holds descenders.
    await expect
      .poll(() =>
        figure.evaluate((el) => {
          let card = el.parentElement!;
          while (getComputedStyle(card).overflowY === "visible") {
            card = card.parentElement!;
          }
          return Math.max(
            el.getBoundingClientRect().bottom -
              Number.parseFloat(getComputedStyle(el).paddingBottom) -
              card.getBoundingClientRect().bottom,
            el.scrollWidth - el.clientWidth,
          );
        }),
      )
      .toBeLessThanOrEqual(0.5);
  } finally {
    await cleanup();
  }
});
