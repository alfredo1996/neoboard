import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  typeInEditor,
  getPreview,
  uid,
  editingCrumb,
} from "./fixtures";

test.describe("Heavy widget rendering", () => {
  let dashboardCleanup: (() => Promise<void>) | undefined;

  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Heavy Widgets ${uid()}`,
    );
    dashboardCleanup = cleanup;
    await page.goto(`/${id}/edit`);
    await expect(editingCrumb(page)).toBeVisible();
  });

  test.afterEach(async () => {
    await dashboardCleanup?.();
  });

  // ── Pie ─────────────────────────────────────────────────────────────

  test("pie chart — renders canvas and adds to dashboard", async ({ page }) => {
    test.setTimeout(60_000);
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
      "MATCH ()-[r]->() RETURN type(r) AS name, count(*) AS value",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview.locator("canvas")).toBeVisible({ timeout: 15_000 });

    // Add to dashboard and verify it renders on the grid
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
    await expect(
      page.locator("[data-testid='widget-card'] canvas"),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("pie chart — scalar query shows incompatible data format", async ({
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

    await typeInEditor(dialog, page, "RETURN 42 AS scalar");
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    await expect(dialog.getByText("Incompatible data format")).toBeVisible({
      timeout: 10_000,
    });
  });

  // ── Map ─────────────────────────────────────────────────────────────

  test("map chart — renders Leaflet container with markers", async ({
    page,
  }) => {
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
      "UNWIND range(1,5) AS i RETURN 40.0+i AS lat, -73.0+i AS lng, 'Point ' + i AS name",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview.locator(".leaflet-container")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      preview.locator(".leaflet-overlay-pane svg").first(),
    ).toBeVisible({ timeout: 10_000 });

    // #2230: the basemap is greyscale, so the data is the only colour.
    await expect
      .poll(() =>
        preview
          .locator(".leaflet-tile-pane")
          .evaluate((el) => getComputedStyle(el).filter),
      )
      .toContain("grayscale(1)");

    // Add to dashboard and verify Leaflet renders on the grid
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
    await expect(
      page.locator("[data-testid='widget-card'] .leaflet-container"),
    ).toBeVisible({ timeout: 15_000 });

    // #2336: the zoom buttons and attribution follow the tokens, both themes.
    const zoomIn = page.locator(".leaflet-control-zoom-in").first();
    const attribution = page.locator(".leaflet-control-attribution a").first();
    await expect(attribution).toBeVisible({ timeout: 10_000 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(
        (t) => document.documentElement.classList.toggle("dark", t === "dark"),
        theme,
      );
      const zoom = await zoomIn.evaluate((el) => {
        const s = getComputedStyle(el);
        return { family: s.fontFamily, bg: s.backgroundColor };
      });
      expect(
        await zoomIn.evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
      ).toBe("6px");
      expect(zoom.family).toContain("IBM Plex Sans");
      // The zoom fill is the --card token (the secondary Button's), resolved
      // through a probe element; the attribution ink is --ring.
      const expected = await page.evaluate(() => {
        const p = document.createElement("i");
        p.style.cssText =
          "background-color:hsl(var(--card));color:hsl(var(--ring))";
        document.body.append(p);
        const s = getComputedStyle(p);
        const r = { bg: s.backgroundColor, ink: s.color };
        p.remove();
        return r;
      });
      expect(zoom.bg).toBe(expected.bg);
      expect(
        await attribution.evaluate((el) => getComputedStyle(el).color),
      ).toBe(expected.ink);
    }
  });

  // ── Choropleth (#2230) ──────────────────────────────────────────────

  test("choropleth — draws countries and names the rows it could not place", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.getByRole("button", { name: "Add Widget" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Add Widget" });

    await dialog
      .getByRole("combobox", { name: "Chart Type", exact: true })
      .click();
    await page.getByRole("option", { name: /choropleth/i }).click();
    await dialog
      .getByRole("combobox", { name: "Connection", exact: true })
      .click();
    await page.getByRole("option", { name: /Movies Graph/ }).click();

    await typeInEditor(
      dialog,
      page,
      "UNWIND [['US',5],['France',3],['Narnia',1]] AS r RETURN r[0] AS name, r[1] AS value",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    await expect(preview.locator("canvas").first()).toBeVisible({
      timeout: 15_000,
    });
    // US (ISO code) and France (name) are placed; Narnia is named, not dropped.
    const note = preview.getByRole("status");
    await expect(note).toContainText("1 row not matched to a country", {
      timeout: 15_000,
    });
    await expect(note).toContainText("Narnia");
  });

  test("map chart — survives a dashboard page round-trip", async ({ page }) => {
    test.setTimeout(90_000);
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
      "UNWIND range(1,5) AS i RETURN 40.0+i AS lat, -73.0+i AS lng, 'Point ' + i AS name",
    );
    await expect(
      dialog.getByRole("button", { name: "Add Widget" }),
    ).toBeEnabled({ timeout: 15_000 });
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    const map = page.locator("[data-testid='widget-card'] .leaflet-container");
    await expect(map).toBeVisible({ timeout: 15_000 });

    // Away and back. The map's container measures 0x0 while page 2 is on
    // screen, which is where the auto-fit used to resolve to maxZoom and
    // leave a white rectangle behind (#1398).
    await page.getByRole("button", { name: "Add page" }).click();
    await expect(page.getByText("Page 2")).toBeVisible({ timeout: 10_000 });
    await page.locator('[data-testid="page-tab"]').first().click();

    await expect(map).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".leaflet-tile-pane img").first()).toBeVisible({
      timeout: 15_000,
    });
    // Clamped at maxZoom is what "blank" looked like from the outside.
    await expect(
      page.locator(".leaflet-control-zoom-in").first(),
    ).not.toHaveClass(/leaflet-disabled/);
  });

  test("map chart — pan/zoom interaction does not crash", async ({ page }) => {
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
      "UNWIND range(1,5) AS i RETURN 40.0+i AS lat, -73.0+i AS lng, 'Point ' + i AS name",
    );
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    const preview = getPreview(dialog);
    const mapContainer = preview.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible({ timeout: 15_000 });

    // Zoom in and out via Leaflet controls — should not crash
    const zoomIn = preview.locator(".leaflet-control-zoom-in");
    await expect(zoomIn).toBeVisible({ timeout: 5_000 });
    await zoomIn.click();
    await expect(mapContainer).toBeVisible();

    const zoomOut = preview.locator(".leaflet-control-zoom-out");
    await zoomOut.click();
    await expect(mapContainer).toBeVisible();

    // Tile pane should still contain loaded tiles
    await expect(preview.locator(".leaflet-tile-pane img").first()).toBeVisible(
      { timeout: 10_000 },
    );

    // No errors should have appeared
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();
    await expect(
      dialog.getByText("Incompatible data format"),
    ).not.toBeVisible();
  });

  test("map chart — scalar query shows incompatible data format", async ({
    page,
  }) => {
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

    await typeInEditor(dialog, page, "RETURN 42 AS scalar");
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    await expect(dialog.getByText("Incompatible data format")).toBeVisible({
      timeout: 10_000,
    });
  });

  // ── Graph ───────────────────────────────────────────────────────────

  test("graph chart — renders nodes and Fit graph interaction works", async ({
    page,
  }) => {
    test.setTimeout(60_000);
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

    // Graph toolbar proves NVL rendered successfully
    const fitBtn = dialog.getByRole("button", { name: "Fit graph" });
    await expect(fitBtn).toBeVisible({ timeout: 10_000 });

    // Click Fit graph — should not crash
    await fitBtn.click();
    await expect(dialog.getByText("Query Failed")).not.toBeVisible();

    // Add to dashboard
    await dialog.getByRole("button", { name: "Add Widget" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "Fit graph" })).toBeVisible({
      timeout: 15_000,
    });
  });

  test("graph chart — scalar query shows incompatible data format", async ({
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

    await typeInEditor(dialog, page, "RETURN 42 AS scalar");
    await expect(
      dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)"),
    ).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTitle("Run query (Ctrl+Enter / ⌘+Enter)").click();

    await expect(dialog.getByText("Incompatible data format")).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      dialog.getByRole("button", { name: "Fit graph" }),
    ).not.toBeVisible();
  });
});

test.describe("Graph-dense dashboard — WebGL context management (#1052)", () => {
  let cleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await cleanup?.();
  });

  test("off-screen graphs lazy-mount and no WebGL context-loss errors fire", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(120_000);
    await authPage.login(ALICE.email, ALICE.password);

    const webglErrors: string[] = [];
    page.on("console", (msg) => {
      const t = msg.text();
      if (/context lost|too many active webgl/i.test(t)) webglErrors.push(t);
    });

    const { id, cleanup: c } = await createTestDashboard(
      page.request,
      `Graph Dense ${uid()}`,
    );
    cleanup = c;

    // Several tall graph widgets stacked vertically — most start below the fold.
    const N = 4;
    const query =
      "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m LIMIT 10";
    const widgets = Array.from({ length: N }, (_, i) => ({
      id: `g${i}`,
      chartType: "graph",
      connectionId: "conn-neo4j-001",
      query,
      settings: { title: `Graph ${i}` },
    }));
    const gridLayout = Array.from({ length: N }, (_, i) => ({
      i: `g${i}`,
      x: 0,
      y: i * 12,
      w: 12,
      h: 12,
    }));
    await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [{ id: "p1", title: "Main", widgets, gridLayout }],
        },
      },
    });

    await page.goto(`/${id}`);

    const fitButtons = page.getByRole("button", { name: "Fit graph" });
    // The first graph (in view) mounts and NVL renders its toolbar.
    await expect(fitButtons.first()).toBeVisible({ timeout: 45_000 });

    // Off-screen graphs are gated — not all N are mounted at once. This bounds
    // how many WebGL contexts are live regardless of how many graph widgets the
    // dashboard has.
    expect(await fitButtons.count()).toBeLessThan(N);

    // The bottom graph isn't mounted yet (it's below the fold).
    const lastCard = page.locator("[data-testid='widget-card']").last();
    await expect(
      lastCard.getByRole("button", { name: "Fit graph" }),
    ).toHaveCount(0);

    // Scrolling it into view mounts it. With N under the live-context budget
    // nothing is evicted to make room; over the budget the oldest off-screen
    // graphs would give theirs up, so the live count stays bounded either way.
    await lastCard.scrollIntoViewIfNeeded();
    await expect(
      lastCard.getByRole("button", { name: "Fit graph" }),
    ).toBeVisible({ timeout: 45_000 });

    // Never exhausted the browser's WebGL contexts.
    expect(webglErrors, webglErrors.join("\n")).toHaveLength(0);
  });
});

test.describe("Graph widget survives a scroll round-trip (#1367)", () => {
  let cleanup: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await cleanup?.();
  });

  test("a graph scrolled out of view and back is not remounted", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(120_000);
    await authPage.login(ALICE.email, ALICE.password);

    const webglErrors: string[] = [];
    page.on("console", (msg) => {
      const t = msg.text();
      if (/context lost|too many active webgl/i.test(t)) webglErrors.push(t);
    });

    const { id, cleanup: c } = await createTestDashboard(
      page.request,
      `Graph Scroll ${uid()}`,
    );
    cleanup = c;

    // Four graph widgets — under the live-context budget of 8 by construction,
    // so no eviction is ever warranted. 12 rows × 80px per tile puts the first
    // one far above the viewport once the last is scrolled into view.
    const N = 4;
    const query =
      "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m LIMIT 10";
    const widgets = Array.from({ length: N }, (_, i) => ({
      id: `g${i}`,
      chartType: "graph",
      connectionId: "conn-neo4j-001",
      query,
      settings: { title: `Graph ${i}` },
    }));
    const gridLayout = Array.from({ length: N }, (_, i) => ({
      i: `g${i}`,
      x: 0,
      y: i * 12,
      w: 12,
      h: 12,
    }));
    await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [{ id: "p1", title: "Main", widgets, gridLayout }],
        },
      },
    });

    await page.goto(`/${id}`);

    const firstCard = page.locator("[data-testid='widget-card']").first();
    const fitButton = firstCard.getByRole("button", { name: "Fit graph" });
    await expect(fitButton).toBeVisible({ timeout: 45_000 });

    // Pin the live DOM node. A remount necessarily builds a new node, so a
    // stale handle reports isConnected === false permanently — a state check
    // with no polling window to miss, unlike watching for a skeleton flash.
    const pinned = await fitButton.elementHandle();
    expect(pinned).not.toBeNull();

    const lastCard = page.locator("[data-testid='widget-card']").last();
    await lastCard.scrollIntoViewIfNeeded();

    // Guard against a vacuous pass: the tile has to actually leave the
    // observer's range (viewport + 300px rootMargin) for the round-trip to mean
    // anything.
    expect(
      await firstCard.evaluate((el) => el.getBoundingClientRect().bottom),
    ).toBeLessThan(-300);
    // Let the IntersectionObserver callback fire — this is where the pre-#1367
    // behaviour tore the graph down.
    await page.waitForTimeout(1_000);

    await firstCard.scrollIntoViewIfNeeded();
    await expect(fitButton).toBeVisible({ timeout: 45_000 });

    // Same node as before the scroll: never unmounted, so NVL's force layout
    // never restarted and the nodes did not reshuffle.
    expect(await pinned!.evaluate((el) => el.isConnected)).toBe(true);
    await expect(
      firstCard.locator("[data-testid='graph-skeleton']"),
    ).toHaveCount(0);

    expect(webglErrors, webglErrors.join("\n")).toHaveLength(0);
  });
});

test.describe("Map across a page round trip", () => {
  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  test("is fitted to the card at its full width, and a clicked marker gets no focus box (#2782)", async ({
    page,
  }) => {
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Map round trip ${uid()}`,
    );
    try {
      const res = await page.request.put(`/api/dashboards/${id}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: [
              {
                id: "p1",
                title: "Cities",
                widgets: [
                  {
                    id: "w1",
                    chartType: "map",
                    connectionId: "conn-neo4j-001",
                    query:
                      "UNWIND [['New York', 40.7, -74.0], ['London', 51.5, -0.1]] AS c RETURN c[0] AS name, c[1] AS lat, c[2] AS lng",
                    settings: {
                      title: "Cities",
                      chartOptions: { tileLayer: "none" },
                    },
                  },
                ],
                gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 6 }],
              },
              { id: "p2", title: "Other", widgets: [], gridLayout: [] },
            ],
          },
        },
      });
      expect(res.ok(), await res.text()).toBe(true);
      // The suite runs with reduced motion; the bug needs the grid's 200ms growth.
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goto(`/${id}`);

      const map = page.locator(
        "[data-testid='widget-card'] .leaflet-container",
      );
      const markers = map.locator(".leaflet-overlay-pane path");
      await expect(markers).toHaveCount(2, { timeout: 15_000 });
      // How far apart the two markers are drawn: it halves per zoom level.
      // Read once it has stopped changing: no fit is still in progress.
      const spread = async () => {
        const a = await markers.first().boundingBox();
        const b = await markers.last().boundingBox();
        return Math.round(Math.abs((a?.x ?? 0) - (b?.x ?? 0)));
      };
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

      // Again, but the rows arrive while the other page is on screen: the fit
      // then waits for the card, which the grid grows from 0 on the way back.
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/api/query", async (route) => {
        await held;
        await route.continue();
      });
      await page.reload();
      const tab = (name: string) =>
        page.getByTestId("page-tab").filter({ hasText: name });
      await tab("Other").click();
      release();
      await expect(markers).toHaveCount(2, { timeout: 15_000 });
      await expect(map).toBeHidden();
      await tab("Cities").click();
      await expect(map).toBeVisible();
      // Zoomed out to the world the two cities are a few pixels apart.
      await expect.poll(settled).toBeGreaterThan(fitted * 0.9);
      expect(await settled()).toBeLessThan(fitted * 1.1);

      const marker = markers.first();
      await marker.click();
      await expect(marker).toBeFocused();
      await expect(marker).toHaveCSS("outline-style", "none");
    } finally {
      await cleanup();
    }
  });
});
