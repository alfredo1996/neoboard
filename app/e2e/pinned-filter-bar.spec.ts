import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

// The page tabs and the filter bar stay pinned while the page scrolls, and the
// bar shows a chip for every selector (#2625). jsdom cannot see `sticky`, so
// this is where it is proved.

const OPTIONS = (names: string[]) =>
  names.map((n) => `RETURN '${n}' AS value, '${n}' AS label`).join(" UNION ");

const md = (id: string, title: string) => ({
  id,
  chartType: "markdown",
  connectionId: "",
  query: "",
  settings: { title, chartOptions: { content: `## ${title}` } },
});
const select = (id: string, title: string, name: string, extra = {}) => ({
  id,
  chartType: "parameter-select",
  connectionId: "conn-neo4j-001",
  query: "",
  settings: {
    title,
    chartOptions: {
      parameterType: "select",
      parameterName: name,
      seedQuery: OPTIONS(["Alpha", "Beta", "Gamma"]),
      ...extra,
    },
  },
});

async function seed(request: import("@playwright/test").APIRequestContext) {
  const { id, cleanup } = await createTestDashboard(
    request,
    `Pinned bar ${uid()}`,
  );
  // Page one: a long page whose only selector sits far down. Page two: two
  // selectors, one with a default, and a table that reads the first.
  const spacers = Array.from({ length: 8 }, (_, i) =>
    md(`s${i}`, `Spacer ${i}`),
  );
  // The Actor card is tall on purpose: taller than the room under the pinned
  // block, so a jump to it cannot centre it (#2625).
  const grid = (ws: { id: string }[]) =>
    ws.map((w, i) => ({
      i: w.id,
      x: 0,
      y: i * 5,
      w: 12,
      h: w.id === "f-actor" ? 30 : 5,
    }));
  const pa = [...spacers, select("f-actor", "Actor", "actor")];
  const pb = [
    select("f-tier", "Tier", "tier"),
    select("f-mode", "Mode", "mode", { defaultValue: "Alpha" }),
    {
      id: "t-tier",
      chartType: "table",
      connectionId: "conn-neo4j-001",
      query: "RETURN $param_tier AS picked",
      settings: { title: "Picked" },
    },
  ];
  const res = await request.put(`/api/dashboards/${id}`, {
    data: {
      layoutJson: {
        version: 2,
        pages: [
          { id: "pa", title: "Long", widgets: pa, gridLayout: grid(pa) },
          {
            id: "pb",
            title: "Second",
            widgets: pb,
            gridLayout: [
              { i: "f-tier", x: 0, y: 0, w: 4, h: 3 },
              { i: "f-mode", x: 4, y: 0, w: 4, h: 3 },
              { i: "t-tier", x: 0, y: 3, w: 12, h: 5 },
            ],
          },
        ],
      },
    },
  });
  if (!res.ok()) {
    await cleanup();
    throw new Error(`PUT dashboard failed: ${res.status()}`);
  }
  return { id, cleanup };
}

const bar = (page: import("@playwright/test").Page) =>
  page.getByRole("region", { name: "Active filters", exact: true });

test.describe("Pinned filter bar (#2625)", () => {
  test.beforeEach(async ({ authPage, page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await authPage.login(ALICE.email, ALICE.password);
  });

  test("the tabs and the bar stay in view with the scroller at the bottom, the title does not", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { id, cleanup } = await seed(page.request);
    try {
      await page.goto(`/${id}`);
      await expect(bar(page)).toBeVisible({ timeout: 15_000 });
      await page.locator("main").evaluate((m) => {
        m.scrollTop = m.scrollHeight;
      });
      await expect(
        page.getByRole("heading", { level: 1 }).first(),
      ).not.toBeInViewport();
      await expect(
        page.getByRole("tablist", { name: "Pages", exact: true }),
      ).toBeInViewport({
        ratio: 1,
      });
      await expect(bar(page)).toBeInViewport({ ratio: 1 });
      // Stuck: the block now has a shadow, and not before.
      await expect(page.getByTestId("pinned-block")).toHaveAttribute(
        "data-stuck",
        "true",
      );
    } finally {
      await cleanup();
    }
  });

  test("every selector has a chip in page order; setting one from page two changes that page and moves nothing", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { id, cleanup } = await seed(page.request);
    try {
      await page.goto(`/${id}`);
      const chips = bar(page).getByRole("listitem");
      await expect(chips).toHaveText(
        ["Actor: not set", "Tier: not set", "Mode: Alpha"],
        { timeout: 15_000 },
      );
      // The default has no ×, the unset ones none either.
      await expect(
        bar(page).getByRole("button", { name: /^Remove / }),
      ).toHaveCount(0);

      await page.getByRole("tab", { name: "Second", exact: true }).click();
      await bar(page)
        .getByRole("button", { name: "Tier: not set", exact: true })
        .click();
      const popover = page.getByRole("dialog", { name: "Tier", exact: true });
      await popover.getByRole("option", { name: "Beta", exact: true }).click();

      await expect(page.locator('[data-widget-id="t-tier"]')).toContainText(
        "Beta",
        { timeout: 15_000 },
      );
      await expect(chips).toHaveText([
        "Actor: not set",
        "Tier: Beta",
        "Mode: Alpha",
      ]);
      await expect(
        bar(page).getByRole("button", {
          name: "Remove Tier filter",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("tab", { name: "Second", exact: true }),
      ).toHaveAttribute("aria-selected", "true");

      // The × puts it back where it was, not set.
      await bar(page)
        .getByRole("button", { name: "Remove Tier filter", exact: true })
        .click();
      await expect(chips).toHaveText([
        "Actor: not set",
        "Tier: not set",
        "Mode: Alpha",
      ]);
    } finally {
      await cleanup();
    }
  });

  test("the chevron folds the bar to a thin line, and a reload keeps it folded", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { id, cleanup } = await seed(page.request);
    try {
      await page.goto(`/${id}?param_actor=Alpha`);
      await expect(bar(page).getByRole("listitem")).toHaveCount(3, {
        timeout: 15_000,
      });
      await bar(page)
        .getByRole("button", { name: "Hide the filter bar", exact: true })
        .click();
      const thin = bar(page).getByRole("button", {
        name: "Filters · 1 set · Actor: Alpha",
        exact: true,
      });
      await expect(thin).toBeVisible();
      await expect(bar(page).getByRole("list")).toHaveCount(0);

      await page.reload();
      await expect(
        bar(page).getByRole("button", { name: /^Filters · / }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(bar(page).getByRole("list")).toHaveCount(0);

      await bar(page)
        .getByRole("button", { name: /^Filters · / })
        .click();
      await expect(bar(page).getByRole("listitem")).toHaveCount(3);
    } finally {
      await cleanup();
    }
  });

  test("Go to selector starts a card taller than the page right below the pinned block", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { id, cleanup } = await seed(page.request);
    try {
      await page.goto(`/${id}`);
      await page.getByRole("tab", { name: "Second", exact: true }).click();
      await bar(page)
        .getByRole("button", { name: "Actor: not set", exact: true })
        .click();
      await page
        .getByRole("dialog", { name: "Actor", exact: true })
        .getByRole("button", { name: "Go to selector", exact: true })
        .click();

      const card = page.locator('[data-widget-id="f-actor"]');
      const block = page.getByTestId("pinned-block");
      // The scroll is smooth: wait for it to settle. The card is taller than
      // the room under the block, so its top sits exactly on the block's
      // bottom edge, and the block is still pinned in view: with `sticky`
      // swapped for `relative` the block scrolls away and this fails.
      await expect
        .poll(
          async () => {
            const bb = await block.boundingBox();
            const c = await card.boundingBox();
            return Math.abs(c!.y - (bb!.y + bb!.height)) <= 1;
          },
          { timeout: 10_000 },
        )
        .toBe(true);
      await expect(block).toBeInViewport({ ratio: 1 });
    } finally {
      await cleanup();
    }
  });

  test("edit mode keeps the tabs and the bar in view with the scroller at the bottom", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { id, cleanup } = await seed(page.request);
    try {
      await page.goto(`/${id}/edit`);
      await expect(bar(page)).toBeVisible({ timeout: 15_000 });
      await page.locator("main").evaluate((m) => {
        m.scrollTop = m.scrollHeight;
      });
      await expect(
        page.getByRole("tablist", { name: "Pages", exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await expect(bar(page)).toBeInViewport({ ratio: 1 });
    } finally {
      await cleanup();
    }
  });

  test("at 768 px wide twelve chips stay on one 44px line and scroll sideways", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 768, height: 800 });
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Pinned many ${uid()}`,
    );
    try {
      const ws = Array.from({ length: 12 }, (_, i) =>
        select(`m${i}`, `Filter number ${i}`, `m${i}`),
      );
      const res = await page.request.put(`/api/dashboards/${id}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: [
              {
                id: "p",
                title: "Many",
                widgets: ws,
                gridLayout: ws.map((w, i) => ({
                  i: w.id,
                  x: 0,
                  y: i * 3,
                  w: 12,
                  h: 3,
                })),
              },
            ],
          },
        },
      });
      expect(res.ok()).toBe(true);
      await page.goto(`/${id}`);
      await expect(bar(page).getByRole("listitem")).toHaveCount(12, {
        timeout: 15_000,
      });
      expect((await bar(page).boundingBox())!.height).toBe(44);
      const list = bar(page).getByRole("list");
      const fits = await list.evaluate((l) => l.scrollWidth <= l.clientWidth);
      expect(fits).toBe(false);
      await bar(page).getByLabel("More filters").click();
      await expect
        .poll(() => list.evaluate((l) => l.scrollLeft))
        .toBeGreaterThan(0);
      expect((await bar(page).boundingBox())!.height).toBe(44);
    } finally {
      await cleanup();
    }
  });

  test("a chip shows the option label of a selector on an unopened page, and a table click by id shows the clicked name (#2655)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Chip labels ${uid()}`,
    );
    try {
      const selectors = [
        select("g-group", "Group", "group", {
          seedQuery:
            "UNWIND [['A','Group A'],['B','Group B']] AS r RETURN r[0] AS value, r[1] AS label",
          defaultValue: "A",
        }),
        select("g-person", "Person", "person", {
          seedQuery:
            "UNWIND range(1,3) AS i RETURN 'id' + i AS value, 'Label ' + i AS label",
        }),
      ];
      const table = {
        id: "g-table",
        chartType: "table",
        connectionId: "conn-neo4j-001",
        query:
          "UNWIND range(1,5) AS i RETURN 'id' + i AS id, 'Name ' + i AS Name",
        settings: {
          title: "People",
          chartOptions: { hiddenColumns: ["id"], enablePagination: false },
          clickAction: {
            type: "set-parameter",
            rules: [
              {
                id: "r1",
                triggerColumn: "Name",
                valueColumn: "id",
                type: "set-parameter",
                parameterMapping: {
                  parameterName: "person",
                  sourceField: "id",
                },
              },
            ],
          },
        },
      };
      const res = await page.request.put(`/api/dashboards/${id}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: [
              {
                id: "p1",
                title: "One",
                widgets: [table],
                gridLayout: [{ i: "g-table", x: 0, y: 0, w: 12, h: 8 }],
              },
              {
                id: "p2",
                title: "Two",
                widgets: selectors,
                gridLayout: [
                  { i: "g-group", x: 0, y: 0, w: 4, h: 3 },
                  { i: "g-person", x: 4, y: 0, w: 4, h: 3 },
                ],
              },
            ],
          },
        },
      });
      expect(res.ok()).toBe(true);
      await page.goto(`/${id}`);
      await expect(bar(page).getByRole("listitem").first()).toHaveText(
        "Group: Group A",
        { timeout: 15_000 },
      );
      // The id is among the selector's options, so its label wins over the clicked text (#2730).
      await page.getByRole("button", { name: "Name 2", exact: true }).click();
      await expect(bar(page).getByRole("listitem").nth(1)).toHaveText(
        "Person: Label 2",
      );
      // Name 5 is past the selector's seed (three options), so only the click can label it.
      await page.getByRole("button", { name: "Name 5", exact: true }).click();
      await expect(bar(page).getByRole("listitem").nth(1)).toHaveText(
        "Person: Name 5",
      );
      // Back to a value the options name: its label wins again (#2730).
      await page.getByRole("button", { name: "Name 2", exact: true }).click();
      await expect(bar(page).getByRole("listitem").nth(1)).toHaveText(
        "Person: Label 2",
      );
    } finally {
      await cleanup();
    }
  });
});
