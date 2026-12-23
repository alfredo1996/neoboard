import type { Page } from "@playwright/test";
import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

// Each test creates its own dashboard: the first three used to share the
// seeded "Movie Analytics" and overwrote each other's interval (#2293).
async function openOwnDashboard(page: Page) {
  const { id, cleanup } = await createTestDashboard(
    page.request,
    `Auto-refresh ${uid()}`,
  );
  try {
    const res = await page.request.put(`/api/dashboards/${id}`, {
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
                  chartType: "table",
                  connectionId: "conn-neo4j-001",
                  query: "MATCH (m:Movie) RETURN m.title AS title LIMIT 5",
                  settings: { title: "Movies" },
                },
              ],
              gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 4 }],
            },
          ],
        },
      },
    });
    if (!res.ok()) throw new Error(`PUT dashboard failed: ${res.status()}`);
    await page.goto(`/${id}`);
    // Wait for the widget's first result so later /api/query waits can't match it.
    await expect(page.locator("table")).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: "Edit", exact: true }),
    ).toBeVisible({ timeout: 15_000 });
  } catch (e) {
    await cleanup();
    throw e;
  }
  return cleanup;
}

test.describe("Auto-refresh", () => {
  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  test("should enable auto-refresh and persist setting after reload", async ({
    page,
  }) => {
    const cleanup = await openOwnDashboard(page);
    try {
      // Open auto-refresh dropdown — wait for it to be fully interactive
      const refreshButton = page.getByTestId("auto-refresh-trigger");
      await expect(refreshButton).toBeVisible({ timeout: 10_000 });
      await refreshButton.click();

      // Wait for the PUT request to complete before reloading — avoids
      // the race where reload fires before the mutation commits to the DB.
      const putResponse = page.waitForResponse(
        (resp) =>
          resp.url().includes("/api/dashboards/") &&
          resp.request().method() === "PUT",
      );
      await page.getByRole("menuitemradio", { name: "30 seconds" }).click();
      await putResponse;

      // Verify the button now shows "30s" (followed by countdown)
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "30s",
        { timeout: 5_000 },
      );

      // Reload and verify the setting persisted from the DB
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForURL(/\/[\w-]+$/, { timeout: 10_000 });
      await expect(
        page.getByRole("button", { name: "Edit", exact: true }),
      ).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "30s",
        { timeout: 10_000 },
      );
    } finally {
      await cleanup();
    }
  });

  test("should accept a custom interval and trigger a refresh", async ({
    page,
  }) => {
    const cleanup = await openOwnDashboard(page);
    try {
      // Open auto-refresh dropdown and set a 5-second custom interval.
      // The dropdown closes automatically after clicking "Set" (controlled state).
      await page.getByTestId("auto-refresh-trigger").click();
      await page.getByTestId("custom-interval-input").fill("5");
      await page.getByTestId("custom-interval-apply").click();

      // Button should show "5s" + countdown; dropdown should be closed
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "5s",
        {
          timeout: 5_000,
        },
      );

      // Wait for the auto-refresh to trigger at least one query cycle; the
      // interval's request is the scheduler's shed tier (#1795).
      const refresh = await page.waitForRequest(
        (req) => req.url().includes("/api/query") && req.method() === "POST",
        { timeout: 10_000 },
      );
      expect(refresh.headers()["x-query-priority"]).toBe("3");
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "5s",
      );
      // No widget should be stuck on a loading skeleton after the refresh
      await expect(page.locator("[data-loading='true']")).toHaveCount(0, {
        timeout: 3_000,
      });
    } finally {
      await cleanup();
    }
  });
});

// A refresh returns the same rows in a new array; a map that took that for new
// data animated back to its fitted view and rebuilt every marker (#2773).
test.describe("Auto-refresh on a map", () => {
  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  test("keeps the viewer's zoom and the drawn markers", async ({ page }) => {
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Auto-refresh map ${uid()}`,
    );
    try {
      const res = await page.request.put(`/api/dashboards/${id}`, {
        data: {
          layoutJson: {
            version: 2,
            settings: { autoRefresh: true, refreshIntervalSeconds: 5 },
            pages: [
              {
                id: "p1",
                title: "Page 1",
                widgets: [
                  {
                    id: "w1",
                    chartType: "map",
                    connectionId: "conn-neo4j-001",
                    query:
                      "UNWIND [[40.7, -74.0], [51.5, -0.1]] AS c RETURN c[0] AS lat, c[1] AS lng",
                    settings: {
                      title: "Cities",
                      chartOptions: { tileLayer: "none" },
                    },
                  },
                ],
                gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 6 }],
              },
            ],
          },
        },
      });
      if (!res.ok()) throw new Error(`PUT dashboard failed: ${res.status()}`);
      await page.goto(`/${id}`);

      const map = page.locator(
        "[data-testid='widget-card'] .leaflet-container",
      );
      const markers = map.locator(".leaflet-overlay-pane path");
      await expect(markers).toHaveCount(2, { timeout: 15_000 });
      // How far apart the two markers are drawn: it halves per zoom level.
      const spread = async () => {
        const a = await markers.first().boundingBox();
        const b = await markers.last().boundingBox();
        return Math.round(Math.abs((a?.x ?? 0) - (b?.x ?? 0)));
      };

      // The spread once it has stopped changing: no zoom is in progress.
      const settled = async () => {
        let value = 0;
        await expect(async () => {
          const before = await spread();
          await page.waitForTimeout(500);
          value = await spread();
          expect(value).toBe(before);
        }).toPass();
        return value;
      };

      const fitted = await settled();
      // Leaflet drops a click that lands while it is animating a zoom, so
      // click until one takes.
      await expect(async () => {
        await map.locator(".leaflet-control-zoom-out").click();
        await expect
          .poll(spread, { timeout: 1_000 })
          .toBeLessThan(fitted * 0.6);
      }).toPass();
      const zoomed = await settled();
      await markers
        .first()
        .evaluate((el) => el.setAttribute("data-kept", "yes"));

      // Two refreshes: by the second, the first one's rows have been drawn.
      for (let i = 0; i < 2; i++) {
        const response = await page.waitForResponse(
          (r) => r.url().includes("/api/query"),
          { timeout: 10_000 },
        );
        await response.finished();
      }
      // A refit animates for 250ms; give it time to have moved the markers.
      await page.waitForTimeout(1_000);

      expect(await spread()).toBe(zoomed);
      await expect(map.locator("path[data-kept='yes']")).toHaveCount(1);
    } finally {
      await cleanup();
    }
  });
});

test.describe("Manual refresh and disable auto-refresh", () => {
  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  test("typing a custom interval with the keyboard then Enter applies it", async ({
    page,
  }) => {
    const cleanup = await openOwnDashboard(page);
    try {
      await page.getByTestId("auto-refresh-trigger").click();
      const input = page.getByTestId("custom-interval-input");
      await input.click();
      await input.pressSequentially("10");
      await input.press("Enter");
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "10s",
        { timeout: 5_000 },
      );
    } finally {
      await cleanup();
    }
  });

  test("manual per-widget refresh button triggers re-fetch", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    // Create dashboard with a widget that has showRefreshButton enabled
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Refresh Test ${uid()}`,
    );
    try {
      // Update the dashboard with a widget + showRefreshButton
      await page.request.put(`/api/dashboards/${id}`, {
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
                    chartType: "table",
                    connectionId: "conn-neo4j-001",
                    query: "MATCH (m:Movie) RETURN m.title AS title LIMIT 5",
                    settings: {
                      title: "Movies",
                      chartOptions: { showRefreshButton: true },
                    },
                  },
                ],
                gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 4 }],
              },
            ],
          },
        },
      });

      // Navigate to the dashboard in view mode
      await page.goto(`/${id}`);
      await expect(page.locator("[data-testid='widget-card']")).toBeVisible({
        timeout: 15_000,
      });

      // Wait for initial query to finish
      await expect(page.locator("table")).toBeVisible({ timeout: 15_000 });

      // Click the per-widget refresh button and verify a query fires
      const queryRequest = page.waitForRequest(
        (req) => req.url().includes("/api/query") && req.method() === "POST",
      );
      await page
        .locator("[data-testid='widget-card']")
        .getByRole("button", { name: "Refresh" })
        .click();
      await queryRequest;

      // Table should still be visible (no crash)
      await expect(page.locator("table")).toBeVisible({ timeout: 10_000 });
    } finally {
      await cleanup();
    }
  });

  test("disabling auto-refresh stops background polling", async ({ page }) => {
    // Its own waits sum past 30 s: the dashboard's first result (≤15 s), the
    // first poll (≤10 s), the PUT (≤5 s) and the 7 s quiet window.
    test.setTimeout(45_000);

    const cleanup = await openOwnDashboard(page);
    try {
      // Enable 5s custom interval
      await page.getByTestId("auto-refresh-trigger").click();
      await page.getByTestId("custom-interval-input").fill("5");
      await page.getByTestId("custom-interval-apply").click();
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "5s",
        {
          timeout: 5_000,
        },
      );

      // Wait for at least one auto-refresh query to confirm polling is active
      await page.waitForResponse(
        (resp) =>
          resp.url().includes("/api/query") &&
          resp.request().method() === "POST",
        { timeout: 10_000 },
      );

      // Disable auto-refresh
      await page.getByTestId("auto-refresh-trigger").click();
      const putDone = page.waitForResponse(
        (resp) =>
          resp.url().includes("/api/dashboards/") &&
          resp.request().method() === "PUT",
      );
      await page.getByRole("menuitemradio", { name: "Off" }).click();
      await putDone;
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "Auto-refresh",
      );

      // Count query requests over 7 seconds — should be zero
      let queryCount = 0;
      page.on("request", (req) => {
        if (req.url().includes("/api/query") && req.method() === "POST") {
          queryCount++;
        }
      });
      await page.waitForTimeout(7_000);
      expect(queryCount).toBe(0);
    } finally {
      await cleanup();
    }
  });

  test("manual refresh works when auto-refresh is disabled", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    // Create dashboard with showRefreshButton and no auto-refresh
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Manual Only ${uid()}`,
    );
    try {
      await page.request.put(`/api/dashboards/${id}`, {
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
                    chartType: "table",
                    connectionId: "conn-neo4j-001",
                    query: "MATCH (m:Movie) RETURN m.title AS title LIMIT 5",
                    settings: {
                      title: "Movies",
                      chartOptions: { showRefreshButton: true },
                    },
                  },
                ],
                gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 4 }],
              },
            ],
          },
        },
      });

      await page.goto(`/${id}`);
      await expect(page.locator("table")).toBeVisible({ timeout: 15_000 });

      // Auto-refresh should be off (default) — button should say "Auto-refresh"
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "Auto-refresh",
      );

      // Click manual refresh and verify query fires
      const queryRequest = page.waitForRequest(
        (req) => req.url().includes("/api/query") && req.method() === "POST",
      );
      await page
        .locator("[data-testid='widget-card']")
        .getByRole("button", { name: "Refresh" })
        .click();
      // The user asked for it: the scheduler's first tier (#1795).
      expect((await queryRequest).headers()["x-query-priority"]).toBe("1");

      await expect(page.locator("table")).toBeVisible({ timeout: 10_000 });
    } finally {
      await cleanup();
    }
  });
});

test.describe("Auto-refresh leaves the viewer's view alone (#2777)", () => {
  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  test("zoom, a hidden series and the tooltip survive a refresh", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Keep view ${uid()}`,
    );
    try {
      const put = await page.request.put(`/api/dashboards/${id}`, {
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
                    chartType: "line",
                    connectionId: "conn-neo4j-001",
                    query:
                      "UNWIND range(1, 30) AS day RETURN 'd' + day AS day, day AS alpha, 60 - day AS bravo",
                    settings: {
                      title: "Trend",
                      chartOptions: { enableDataZoom: true },
                    },
                  },
                ],
                gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 5 }],
              },
            ],
          },
        },
      });
      expect(put.ok()).toBe(true);
      await page.goto(`/${id}`);
      const chart = page.getByTestId("base-chart");
      await expect(chart.locator("canvas")).toBeVisible({ timeout: 15_000 });

      await page.getByTestId("auto-refresh-trigger").click();
      await page.getByTestId("custom-interval-input").fill("5");
      await page.getByTestId("custom-interval-apply").click();
      await expect(page.getByTestId("auto-refresh-trigger")).toContainText(
        "5s",
      );

      const box = (await chart.boundingBox())!;
      const away = () => page.mouse.move(0, 0);
      // The pointer off the chart, and two equal frames in a row.
      const settled = async () => {
        await away();
        let last = await chart.screenshot();
        await expect
          .poll(async () => {
            const previous = last;
            last = await chart.screenshot();
            return last.equals(previous);
          })
          .toBe(true);
        return last;
      };
      // The second response proves the first one has been drawn.
      const twoRefreshes = async () => {
        for (let i = 0; i < 2; i++) {
          await page.waitForResponse((r) => r.url().includes("/api/query"), {
            timeout: 15_000,
          });
        }
      };

      const untouched = await settled();
      // Zoom in over the plot, then click the first legend entry, bottom left:
      // that isolates alpha. Each gesture must change the picture by itself.
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -300);
      const zoomed = await settled();
      expect(zoomed.equals(untouched)).toBe(false);
      await page.mouse.click(box.x + 25, box.y + box.height - 12);
      const viewed = await settled();
      expect(viewed.equals(zoomed)).toBe(false);

      await twoRefreshes();
      expect((await settled()).equals(viewed)).toBe(true);

      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const tooltip = chart.locator("div", { hasText: "alpha:" }).first();
      await expect(tooltip).toBeVisible();
      await twoRefreshes();
      await expect(tooltip).toBeVisible();
    } finally {
      await cleanup();
    }
  });
});
