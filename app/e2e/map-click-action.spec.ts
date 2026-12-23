import { test, expect, ALICE, createTestDashboard } from "./fixtures";

/**
 * #2783: a marker click sent only the marker's own id, label and coordinates,
 * so a click action on a query column, the editor's default, did nothing.
 */
test.describe("Map click action (#2783)", () => {
  test("a marker click sets the parameter to the clicked row's column", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id } = await createTestDashboard(page.request, "map-click-2783");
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
                    id: "w-map",
                    chartType: "map",
                    connectionId: "conn-pg-001",
                    query:
                      "SELECT 'Rome' AS name, 'Roma' AS city, 41.9::float8 AS lat, 12.5::float8 AS lng",
                    settings: {
                      title: "One city",
                      // No basemap: the test needs no tile server.
                      chartOptions: { tileLayer: "none" },
                      clickAction: {
                        type: "set-parameter",
                        parameterMapping: {
                          parameterName: "picked",
                          sourceField: "city",
                        },
                      },
                    },
                  },
                ],
                gridLayout: [{ i: "w-map", x: 0, y: 0, w: 8, h: 8 }],
              },
            ],
          },
        },
      });
      expect(put.ok()).toBeTruthy();

      await page.goto(`/${id}`);
      const marker = page.locator(".leaflet-overlay-pane path");
      await expect(marker).toHaveCount(1, { timeout: 15_000 });
      // Playwright waits for the marker to stop moving (fit to bounds).
      await marker.click();
      await expect(
        page.getByRole("button", { name: "Remove Picked filter", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("Picked: Roma", { exact: true }),
      ).toBeVisible();
    } finally {
      await page.request.delete(`/api/dashboards/${id}`);
    }
  });
});
