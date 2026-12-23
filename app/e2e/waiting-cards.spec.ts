import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  putPage,
  uid,
} from "./fixtures";

// #2799: a card that is not showing data says why in the page's own words.

const card = (
  id: string,
  chartType: string,
  settings: Record<string, unknown>,
  query = "",
) => ({
  id,
  chartType,
  connectionId: "conn-neo4j-001",
  query,
  settings,
});

const selector = (
  id: string,
  title: string,
  parameterType: string,
  parameterName: string,
) =>
  card(id, "parameter-select", {
    title,
    chartOptions: { parameterType, parameterName },
  });

const stack = (widgets: { id: string }[]) =>
  widgets.map((w, i) => ({ i: w.id, x: 0, y: i * 4, w: 6, h: 4 }));

test.beforeEach(async ({ authPage }) => {
  await authPage.login(ALICE.email, ALICE.password);
});

test("a card waiting on a range names its filter once, and Refresh starts a paused card", async ({
  page,
}) => {
  const { id, cleanup } = await createTestDashboard(
    page.request,
    `Waiting cards ${uid()}`,
  );
  try {
    const widgets = [
      selector("f-range", "Range", "date-range", "grange"),
      selector("f-price", "Price", "number-range", "price"),
      card(
        "t-dates",
        "table",
        { title: "By date" },
        "RETURN $param_grange_from AS a, $param_grange_to AS b",
      ),
      card(
        "t-price",
        "table",
        { title: "By price" },
        "RETURN $param_price_min AS a, $param_price_max AS b",
      ),
      card(
        "t-manual",
        "table",
        { title: "Manual", chartOptions: { manualRun: true } },
        "RETURN 'ran by refresh' AS outcome",
      ),
    ];
    await putPage(page.request, id, widgets, stack(widgets));
    await page.goto(`/${id}`);

    for (const [widget, filter] of [
      ["t-dates", "Range"],
      ["t-price", "Price"],
    ]) {
      const waiting = page.locator(`[data-widget-id="${widget}"]`);
      await expect(waiting).toContainText(
        `Pick a ${filter.toLowerCase()} above to see this.`,
        { timeout: 15_000 },
      );
      await expect(
        waiting.getByRole("button", { name: filter, exact: true }),
      ).toHaveCount(1);
    }

    const manual = page.locator('[data-widget-id="t-manual"]');
    await expect(manual).toContainText("Query execution is paused.");
    await manual.hover();
    // One Refresh click, one query.
    let sent = 0;
    page.on("request", (r) => {
      if (r.postData()?.includes("t-manual")) sent += 1;
    });
    await manual.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(manual).toContainText("ran by refresh", { timeout: 15_000 });
    await expect(manual.getByTestId("manual-run-overlay")).toHaveCount(0);
    expect(sent).toBe(1);
  } finally {
    await cleanup();
  }
});

test("a date set by a table click reads on its chip as the field writes it", async ({
  page,
}) => {
  const { id, cleanup } = await createTestDashboard(
    page.request,
    `Clicked date ${uid()}`,
  );
  try {
    const widgets = [
      selector("f-day", "Day", "date", "day"),
      card(
        "t-days",
        "table",
        {
          title: "Days",
          clickAction: {
            type: "set-parameter",
            parameterMapping: { parameterName: "day", sourceField: "day" },
          },
        },
        "RETURN '2026-02-03' AS day",
      ),
    ];
    await putPage(page.request, id, widgets, stack(widgets));
    await page.goto(`/${id}`);

    await page
      .locator('[data-widget-id="t-days"]')
      .getByRole("button", { name: "2026-02-03", exact: true })
      .click();

    await expect(
      page.getByRole("region", { name: "Active filters", exact: true }),
    ).toContainText("Day: Feb 3, 2026");
  } finally {
    await cleanup();
  }
});

test("Test query on a template that needs a filter names it and sends nothing", async ({
  page,
}) => {
  const name = `Needs filter ${uid()}`;
  const created = await page.request.post("/api/widget-templates", {
    data: {
      name,
      chartType: "table",
      connectorType: "neo4j",
      connectionId: "conn-neo4j-001",
      query:
        "MATCH (m:Movie) WHERE m.title STARTS WITH $param_gletter RETURN m.title",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = (await created.json()).data;
  let sent = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/query") sent += 1;
  });
  try {
    await page.goto("/widget-library");
    await page.getByPlaceholder("Search templates...").fill(name);
    await page
      .getByRole("button", {
        name: `Template actions for ${name}`,
        exact: true,
      })
      .click();
    await page
      .getByRole("menuitem", { name: "Test query", exact: true })
      .click();

    await expect(
      page.getByText("Needs a filter value", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(
        `Template "${name}" uses $param_gletter, which has no value here. The query was not run.`,
        { exact: true },
      ),
    ).toBeVisible();
    expect(sent).toBe(0);
  } finally {
    await page.request.delete(`/api/widget-templates/${id}`);
  }
});
