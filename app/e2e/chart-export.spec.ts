import { readFile } from "node:fs/promises";
import { test, expect, uid, ALICE } from "./fixtures";

test.describe("Chart export actions (issue #872)", () => {
  test("ECharts widget exposes Export PNG + Export SVG and PNG downloads", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(60_000);
    await authPage.login(ALICE.email, ALICE.password);

    // Movie Analytics seeded dashboard — two chart widgets (ECharts)
    const res = await page.request.get("/api/dashboards");
    const dashboards = (await res.json()).data as {
      id: string;
      name: string;
    }[];
    const movieAnalytics = dashboards.find((d) => d.name === "Movie Analytics");
    expect(movieAnalytics).toBeTruthy();
    await page.goto(`/${movieAnalytics!.id}`);

    // Wait for both charts: otherwise .first() picks whichever renders first,
    // and under load that is the right-hand card (#1470).
    await expect(page.locator("[data-testid='base-chart']")).toHaveCount(2, {
      timeout: 15_000,
    });
    // First ECharts widget in DOM order — the left-hand one
    const echartsCard = page
      .locator("[data-testid='widget-card']")
      .filter({ has: page.locator("[data-testid='base-chart']") })
      .first();
    await expect(echartsCard).toBeVisible({ timeout: 15_000 });
    await echartsCard.hover();
    await echartsCard.getByRole("button", { name: "Widget actions" }).click();

    // #912: Export formats now live inside an "Export ▸" submenu.
    // Open it from the keyboard (#1470). Radix flips the submenu to the left
    // on a card at the viewport's right edge, but its pointer direction starts
    // as "right"; Playwright's jump from "..." to Export never corrects it, so
    // leaving the trigger for PNG moves focus to the root menu and closes the
    // submenu. A real, continuous mouse path does not hit this.
    const exportTrigger = page.getByRole("menuitem", { name: "Export" });
    await expect(exportTrigger).toBeVisible();
    await exportTrigger.focus();
    await page.keyboard.press("ArrowRight");

    // Both formats render as children of the submenu
    await expect(page.getByRole("menuitem", { name: "PNG" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "SVG" })).toBeVisible();

    // Clicking PNG triggers a .png download
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "PNG" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.png$/);
  });
});

test.describe("Chart export (#2798)", () => {
  test("in dark theme a Single Value offers CSV alone and a donut's SVG has a ground", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(60_000);
    await page.addInitScript(() =>
      localStorage.setItem("neoboard-theme", "dark"),
    );
    await authPage.login(ALICE.email, ALICE.password);

    const widget = (id: string, chartType: string, query: string) => ({
      id,
      chartType,
      connectionId: "conn-neo4j-001",
      query,
      settings: { title: id },
    });
    const created = await page.request.post("/api/dashboards", {
      data: { name: `Image export ${uid()}` },
    });
    const { id } = (await created.json()).data;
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
                  widget("Total", "single-value", "RETURN 38 AS value"),
                  widget(
                    "Donut",
                    "pie",
                    "UNWIND ['a', 'b'] AS name RETURN name, 1 AS value",
                  ),
                ],
                gridLayout: [
                  { i: "Total", x: 0, y: 0, w: 6, h: 4 },
                  { i: "Donut", x: 6, y: 0, w: 6, h: 4 },
                ],
              },
            ],
          },
        },
      });
      await page.goto(`/${id}`);

      const card = (testId: "single-value-chart" | "base-chart") =>
        page
          .locator("[data-testid='widget-card']")
          .filter({ has: page.locator(`[data-testid='${testId}']`) });
      const actions = { name: "Widget actions", exact: true };

      // Both cards drawn before the first click.
      await expect(card("base-chart")).toBeVisible({ timeout: 15_000 });
      await expect(card("single-value-chart")).toBeVisible();

      await card("single-value-chart").hover();
      await card("single-value-chart").getByRole("button", actions).click();
      await expect(
        page.getByRole("menuitem", { name: "Export CSV", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);

      await card("base-chart").hover();
      await card("base-chart").getByRole("button", actions).click();
      // Keyboard into the submenu, as above (#1470).
      await page.getByRole("menuitem", { name: "Export", exact: true }).focus();
      await page.keyboard.press("ArrowRight");
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: "SVG", exact: true }).click();
      const svg = await readFile(await (await downloadPromise).path(), "utf8");
      expect(svg).toContain('fill="#0a0f1e"');
    } finally {
      await page.request.delete(`/api/dashboards/${id}`);
    }
  });
});
