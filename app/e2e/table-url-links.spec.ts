import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

/**
 * #2630: a table cell whose whole value is a web address is a link that opens
 * in a new tab. The address is built in the query; the host is intercepted so
 * nothing leaves the machine.
 */
test.describe("Table address cells (#2630)", () => {
  test.describe.configure({ timeout: 90_000 });

  test("a URL cell is a link and a click opens a new page there", async ({
    authPage,
    page,
    context,
  }) => {
    const url = `https://links-${uid()}.invalid/a`;
    await context.route("https://links-*.invalid/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "ok" }),
    );
    await authPage.login(ALICE.email, ALICE.password);
    const { id } = await createTestDashboard(
      page.request,
      `table-url-${uid()}`,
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
                    id: "w-links",
                    chartType: "table",
                    connectionId: "conn-neo4j-001",
                    query: `RETURN '${url}' AS link`,
                    settings: { title: "Links" },
                  },
                ],
                gridLayout: [{ i: "w-links", x: 0, y: 0, w: 6, h: 6 }],
              },
            ],
          },
        },
      });
      expect(put.ok()).toBeTruthy();

      await page.goto(`/${id}`);
      const link = page.getByRole("link", { name: url, exact: true });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", url);
      await expect(link).toHaveAttribute("target", "_blank");

      const popup = context.waitForEvent("page");
      await link.click();
      const opened = await popup;
      await opened.waitForURL(url);
      expect(opened.url()).toBe(url);
    } finally {
      await page.request.delete(`/api/dashboards/${id}`);
    }
  });
});
