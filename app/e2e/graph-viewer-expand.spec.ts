import {
  test,
  expect,
  ALICE,
  TEST_NEO4J_BOLT_URL,
  createTestDashboard,
  putPage,
  queryRefResponse,
  uid,
} from "./fixtures";
import { AuthPage } from "./pages/auth";
import type { Page } from "@playwright/test";

/**
 * The neighbour query behind Expand is saved by no dashboard, so the server
 * accepts it only from an editor or a user of the connection (#972). The node
 * menu offers it on the same terms (#1828): the owner always, a viewer once the
 * connection is shared with them.
 */

/** Right-click the one node until its menu offers Properties, return the menu. */
async function openNodeMenu(page: Page) {
  const canvas = page
    .getByTestId("graph-exploration")
    .locator("canvas")
    .first();
  const menu = page.getByTestId("graph-context-menu");
  await expect(async () => {
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await canvas.click({
      button: "right",
      position: { x: box!.width / 2, y: box!.height / 2 },
      force: true,
    });
    await expect(
      menu.getByRole("button", { name: "Properties", exact: true }),
    ).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  return menu;
}

test.describe("Graph node menu by access level (#1828)", () => {
  test.describe.configure({ timeout: 90_000 });

  // A reader sends only a widget's name (#1794): the dashboard fills all the
  // same, and nothing that would send query text is offered, even with an
  // Editor share on a connection the whole tenant may use.
  test("a reader gets a filled dashboard with no Expand and no Test query", async ({
    browser,
    request,
  }) => {
    const suffix = uid();
    const aliceCtx = await browser.newContext();
    const alice = await aliceCtx.newPage();
    let userId: string | undefined;
    let connectionId: string | undefined;
    let dashboardId: string | undefined;
    let templateId: string | undefined;
    try {
      await new AuthPage(alice).login(ALICE.email, ALICE.password);
      const email = `graph-reader-${suffix}@example.com`;
      const password = "password123";
      // A creator first: only someone who can write makes an API key.
      const userRes = await alice.request.post("/api/users", {
        data: {
          name: `Graph reader ${suffix}`,
          email,
          password,
          role: "creator",
        },
      });
      expect(userRes.status()).toBe(201);
      userId = (await userRes.json()).data.id;

      const connRes = await alice.request.post("/api/connections", {
        data: {
          name: `graph-reader-${suffix}`,
          type: "neo4j",
          config: {
            uri: TEST_NEO4J_BOLT_URL,
            username: "neo4j",
            password: "neoboard123",
          },
        },
      });
      expect(connRes.status()).toBe(201);
      connectionId = (await connRes.json()).data.id as string;
      const shared = await alice.request.patch(
        `/api/connections/${connectionId}`,
        { data: { visibility: "shared" } },
      );
      expect(shared.ok()).toBeTruthy();

      const template = await alice.request.post("/api/widget-templates", {
        data: {
          name: `reader-template-${suffix}`,
          chartType: "table",
          connectorType: "neo4j",
          connectionId,
          query: "RETURN 1 AS one",
        },
      });
      expect(template.status()).toBe(201);
      templateId = (await template.json()).data.id as string;

      ({ id: dashboardId } = await createTestDashboard(
        alice.request,
        `graph-reader-${suffix}`,
      ));
      const names = "MATCH (p:Person) RETURN p.name AS value LIMIT 3";
      await putPage(
        alice.request,
        dashboardId,
        [
          {
            id: "w-graph",
            chartType: "graph",
            connectionId,
            query: "MATCH (p:Person) RETURN p LIMIT 1",
            settings: { title: "One person" },
          },
          {
            id: "w-table",
            chartType: "table",
            connectionId,
            query: "RETURN 'filled-cell' AS cell",
            settings: { title: "Rows" },
          },
          {
            id: "w-pick",
            chartType: "parameter-select",
            connectionId,
            query: "",
            settings: {
              title: "Pick",
              chartOptions: {
                parameterType: "select",
                parameterName: "pick",
                seedQuery: names,
              },
            },
          },
          {
            id: "w-form",
            chartType: "form",
            connectionId,
            query: "CREATE (n:NeverSubmitted {name: $param_choice})",
            settings: {
              title: "Form",
              chartOptions: {},
              formFields: [
                {
                  id: "f-choice",
                  label: "Choice",
                  parameterName: "choice",
                  parameterType: "select",
                  // Another text than the selector's: the same one is asked once.
                  seedQuery: `${names} // form`,
                },
              ],
            },
          },
        ],
        [
          { i: "w-graph", x: 0, y: 0, w: 6, h: 8 },
          { i: "w-table", x: 6, y: 0, w: 6, h: 4 },
          { i: "w-pick", x: 6, y: 4, w: 3, h: 4 },
          { i: "w-form", x: 9, y: 4, w: 3, h: 4 },
        ],
      );
      const share = await alice.request.post(
        `/api/dashboards/${dashboardId}/share`,
        { data: { email, role: "editor" } },
      );
      expect(share.ok()).toBeTruthy();

      const readerCtx = await browser.newContext();
      try {
        const reader = await readerCtx.newPage();
        await new AuthPage(reader).login(email, password);
        const minted = await reader.request.post("/api/keys", {
          data: { name: `reader key ${suffix}` },
        });
        expect(minted.status()).toBe(201);
        const { key } = (await minted.json()).data;
        const demoted = await alice.request.patch(`/api/users/${userId}`, {
          data: { role: "reader" },
        });
        expect(demoted.ok()).toBeTruthy();

        // Every query the page sends names a widget, and every one answers.
        const sent: { text: boolean; status: number }[] = [];
        reader.on("response", (r) => {
          if (!r.url().endsWith("/api/query")) return;
          const body = r.request().postDataJSON() ?? {};
          sent.push({ text: body.query !== undefined, status: r.status() });
        });
        const connectors = reader.waitForResponse(
          (r) => r.url().endsWith("/api/connectors") && r.ok(),
        );
        const loads = [
          queryRefResponse(reader, "w-graph"),
          queryRefResponse(reader, "w-table"),
          queryRefResponse(reader, "w-pick", {}),
          queryRefResponse(reader, "w-form", { fieldId: "f-choice" }),
        ];
        await reader.goto(`/${dashboardId}`);
        await Promise.all([connectors, ...loads]);
        await expect(
          reader.getByRole("cell", { name: "filled-cell", exact: true }),
        ).toBeVisible();
        const menu = await openNodeMenu(reader);
        await expect(
          menu.getByRole("button", { name: "Expand", exact: true }),
        ).toHaveCount(0);
        expect(sent.filter((r) => r.text || r.status !== 200)).toEqual([]);
        expect(sent.length).toBeGreaterThanOrEqual(4);

        // The owner changes a widget while the reader is away: coming back,
        // the new query too is asked for by name.
        await reader
          .getByRole("link", { name: "Dashboards", exact: true })
          .first()
          .click();
        await expect(
          reader.getByRole("heading", { name: "Dashboards", exact: true }),
        ).toBeVisible();
        const saved = await alice.request.get(`/api/dashboards/${dashboardId}`);
        const { layoutJson } = (await saved.json()).data;
        layoutJson.pages[0].widgets[1].query = "RETURN 'changed-cell' AS cell";
        const changed = await alice.request.put(
          `/api/dashboards/${dashboardId}`,
          { data: { layoutJson } },
        );
        expect(changed.ok()).toBeTruthy();
        // Past the cache's stale time: the return shows the cached dashboard
        // and refetches it, so the new layout arrives under the open cards.
        await reader.clock.install({ time: Date.now() });
        await reader.clock.fastForward("02:00");
        await reader
          .getByText(`graph-reader-${suffix}`, { exact: true })
          .first()
          .click();
        await expect(
          reader.getByRole("cell", { name: "changed-cell", exact: true }),
        ).toBeVisible();
        expect(sent.filter((r) => r.text || r.status !== 200)).toEqual([]);

        await reader.goto("/widget-library");
        await expect(
          reader.getByText(`reader-template-${suffix}`, { exact: true }),
        ).toBeVisible();
        await expect(
          reader.getByRole("button", {
            name: `Template actions for reader-template-${suffix}`,
            exact: true,
          }),
        ).toHaveCount(0);

        // Text is refused on the shared connection: by session and by key.
        const data = { connectionId, query: "RETURN 1 AS one" };
        const byKey = { Authorization: `Bearer ${key}` };
        for (const res of [
          await reader.request.post("/api/query", { data }),
          await request.post("/api/query", { data, headers: byKey }),
        ]) {
          expect(res.status()).toBe(403);
        }
        const tools = await request.post("/api/mcp", {
          data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
          headers: {
            ...byKey,
            Accept: "application/json, text/event-stream",
          },
        });
        expect(tools.status()).toBe(200);
        const listed = (await tools.json()).result.tools.map(
          (t: { name: string }) => t.name,
        );
        expect(listed).toContain("ping");
        expect(listed).not.toContain("run_query");
      } finally {
        await readerCtx.close();
      }
    } finally {
      if (dashboardId)
        await alice.request.delete(`/api/dashboards/${dashboardId}`);
      if (templateId)
        await alice.request.delete(`/api/widget-templates/${templateId}`);
      if (connectionId)
        await alice.request.delete(
          `/api/connections/${connectionId}?force=true`,
        );
      if (userId) await alice.request.delete(`/api/users/${userId}`);
      await aliceCtx.close();
    }
  });

  test("Expand is offered where the connection is usable, to the owner always", async ({
    browser,
  }) => {
    const suffix = uid();
    const aliceCtx = await browser.newContext();
    const alice = await aliceCtx.newPage();
    let userId: string | undefined;
    let connectionId: string | undefined;
    let dashboardId: string | undefined;
    try {
      await new AuthPage(alice).login(ALICE.email, ALICE.password);
      const email = `graph-viewer-${suffix}@example.com`;
      const password = "password123";
      const userRes = await alice.request.post("/api/users", {
        data: {
          name: `Graph viewer ${suffix}`,
          email,
          password,
          role: "creator",
        },
      });
      expect(userRes.status()).toBe(201);
      userId = (await userRes.json()).data.id;

      const connRes = await alice.request.post("/api/connections", {
        data: {
          name: `graph-viewer-${suffix}`,
          type: "neo4j",
          config: {
            uri: TEST_NEO4J_BOLT_URL,
            username: "neo4j",
            password: "neoboard123",
          },
        },
      });
      expect(connRes.status()).toBe(201);
      connectionId = (await connRes.json()).data.id as string;

      ({ id: dashboardId } = await createTestDashboard(
        alice.request,
        `graph-viewer-${suffix}`,
      ));
      const put = await alice.request.put(`/api/dashboards/${dashboardId}`, {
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
                    query: "MATCH (p:Person) RETURN p LIMIT 1",
                    settings: { title: "One person" },
                  },
                ],
                gridLayout: [{ i: "w-graph", x: 0, y: 0, w: 12, h: 8 }],
              },
            ],
          },
        },
      });
      expect(put.ok()).toBeTruthy();
      const share = await alice.request.post(
        `/api/dashboards/${dashboardId}/share`,
        { data: { email, role: "viewer" } },
      );
      expect(share.ok()).toBeTruthy();

      // The owner's menu offers Expand, and it adds the node's neighbours.
      await alice.goto(`/${dashboardId}`);
      const ownerMenu = await openNodeMenu(alice);
      await ownerMenu
        .getByRole("button", { name: "Expand", exact: true })
        .click();
      await expect(alice.getByTestId("graph-reset-button")).toBeVisible({
        timeout: 15_000,
      });

      const viewerCtx = await browser.newContext();
      try {
        const viewer = await viewerCtx.newPage();
        await new AuthPage(viewer).login(email, password);

        // A private connection the viewer cannot use: the menu has Properties
        // and no Expand. Wait for the connectors, or the absence is just a
        // page that has not loaded them yet (#1748).
        const connectors = viewer.waitForResponse(
          (r) => r.url().endsWith("/api/connectors") && r.ok(),
        );
        await viewer.goto(`/${dashboardId}`);
        await connectors;
        const viewerMenu = await openNodeMenu(viewer);
        await expect(
          viewerMenu.getByRole("button", { name: "Expand", exact: true }),
        ).toHaveCount(0);

        // Once the connection is shared the server accepts the expansion, so
        // the viewer is offered it, and it works.
        const patch = await alice.request.patch(
          `/api/connections/${connectionId}`,
          { data: { visibility: "shared" } },
        );
        expect(patch.ok()).toBeTruthy();
        await viewer.reload();
        const sharedMenu = await openNodeMenu(viewer);
        await sharedMenu
          .getByRole("button", { name: "Expand", exact: true })
          .click();
        await expect(viewer.getByTestId("graph-reset-button")).toBeVisible({
          timeout: 15_000,
        });
      } finally {
        await viewerCtx.close();
      }
    } finally {
      if (dashboardId)
        await alice.request.delete(`/api/dashboards/${dashboardId}`);
      if (connectionId)
        await alice.request.delete(
          `/api/connections/${connectionId}?force=true`,
        );
      if (userId) await alice.request.delete(`/api/users/${userId}`);
      await aliceCtx.close();
    }
  });
});
/** Pixels of the canvas that differ from its top-left pixel: the node area, which grows with the zoom. */
async function nodeArea(page: Page): Promise<number> {
  // The hover tooltip and the hover-revealed toolbar are drawn over the
  // canvas: step off the graph, wait for the tooltip to go, and mask what is
  // left, so only the nodes are measured.
  await page.mouse.move(0, 0);
  await expect(page.getByTestId("graph-hover")).toBeHidden();
  const shot = await page
    .getByTestId("graph-exploration")
    .locator("canvas")
    .first()
    .screenshot({
      mask: [
        page.getByTestId("graph-hover"),
        page.getByTestId("graph-node-count"),
        page.getByTestId("graph-legend"),
        page.getByTestId("graph-zoom-in").locator(".."),
      ],
    });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 4; i < d.length; i += 4) {
      if (
        Math.abs(d[i] - d[0]) +
          Math.abs(d[i + 1] - d[1]) +
          Math.abs(d[i + 2] - d[2]) >
        40
      )
        n++;
    }
    return n;
  }, shot.toString("base64"));
}

test.describe("Graph camera while inspecting (#2517)", () => {
  test.describe.configure({ timeout: 90_000 });

  test("a node drag does not refit the view; the Fit button does", async ({
    page,
  }) => {
    const suffix = uid();
    let connectionId: string | undefined;
    let dashboardId: string | undefined;
    try {
      await new AuthPage(page).login(ALICE.email, ALICE.password);
      const connRes = await page.request.post("/api/connections", {
        data: {
          name: `graph-camera-${suffix}`,
          type: "neo4j",
          config: {
            uri: TEST_NEO4J_BOLT_URL,
            username: "neo4j",
            password: "neoboard123",
          },
        },
      });
      expect(connRes.status()).toBe(201);
      connectionId = (await connRes.json()).data.id as string;
      ({ id: dashboardId } = await createTestDashboard(
        page.request,
        `graph-camera-${suffix}`,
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
                    query: "MATCH (p:Person) RETURN p LIMIT 1",
                    settings: { title: "One person" },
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
      const canvas = page
        .getByTestId("graph-exploration")
        .locator("canvas")
        .first();
      await expect(canvas).toBeVisible({ timeout: 15_000 });
      // Let the first layout and its fit finish, then step out so the Fit
      // button has somewhere to go.
      await expect
        .poll(() => nodeArea(page), { timeout: 15_000 })
        .toBeGreaterThan(50);
      await page.waitForTimeout(1_500);
      const zoomOut = page.getByRole("button", {
        name: "Zoom out",
        exact: true,
      });
      await zoomOut.click();
      await zoomOut.click();
      await page.waitForTimeout(1_000);
      const zoomed = await nodeArea(page);

      // Drag the node and let the layout settle.
      const box = (await canvas.boundingBox())!;
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 25, cy + 15, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(2_500);
      const afterDrag = await nodeArea(page);
      expect(afterDrag / zoomed).toBeGreaterThan(0.9);
      expect(afterDrag / zoomed).toBeLessThan(1.25);

      await page
        .getByRole("button", { name: "Fit graph", exact: true })
        .click();
      await expect
        .poll(async () => (await nodeArea(page)) / afterDrag, {
          timeout: 10_000,
        })
        .toBeGreaterThan(1.3);
    } finally {
      if (dashboardId)
        await page.request.delete(`/api/dashboards/${dashboardId}`);
      if (connectionId)
        await page.request.delete(
          `/api/connections/${connectionId}?force=true`,
        );
    }
  });
});
