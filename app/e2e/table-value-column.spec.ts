import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

/**
 * #2624: a table click action takes its value from another column of the
 * clicked row, and a table can hide a saved column. The key column is
 * computed in the query and hidden; clicking the name sets the parameter to
 * the key, which a second widget echoes.
 */
test.describe("Table click action Value from (#2624)", () => {
  test.describe.configure({ timeout: 90_000 });

  test("a click on a name sets the parameter to the hidden key column of its row", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id } = await createTestDashboard(
      page.request,
      `table-value-${uid()}`,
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
                    id: "w-movies",
                    chartType: "table",
                    connectionId: "conn-neo4j-001",
                    query:
                      "MATCH (m:Movie {title: 'Apollo 13'}) RETURN m.title AS title, 'key-' + m.title AS movie_key",
                    settings: {
                      title: "Movies",
                      chartOptions: {
                        hiddenColumns: ["movie_key"],
                        enablePagination: false,
                      },
                      clickAction: {
                        type: "set-parameter",
                        rules: [
                          {
                            id: "r1",
                            triggerColumn: "title",
                            valueColumn: "movie_key",
                            type: "set-parameter",
                            parameterMapping: {
                              parameterName: "picked",
                              sourceField: "title",
                            },
                          },
                        ],
                      },
                    },
                  },
                  {
                    id: "w-echo",
                    chartType: "table",
                    connectionId: "conn-neo4j-001",
                    query: "RETURN $param_picked AS echoed",
                    settings: { title: "Echo" },
                  },
                ],
                gridLayout: [
                  { i: "w-movies", x: 0, y: 0, w: 6, h: 6 },
                  { i: "w-echo", x: 6, y: 0, w: 6, h: 6 },
                ],
              },
            ],
          },
        },
      });
      expect(put.ok()).toBeTruthy();

      await page.goto(`/${id}`);
      await expect(
        page.getByRole("button", { name: "title", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "movie_key", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("cell", { name: "key-Apollo 13", exact: true }),
      ).toHaveCount(0);

      await page
        .getByRole("button", { name: "Apollo 13", exact: true })
        .click();

      await expect(
        page.getByRole("cell", { name: "key-Apollo 13", exact: true }),
      ).toBeVisible();
    } finally {
      await page.request.delete(`/api/dashboards/${id}`);
    }
  });
});
