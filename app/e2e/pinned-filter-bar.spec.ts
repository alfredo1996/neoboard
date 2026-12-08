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
  const grid = (ws: { id: string }[]) =>
    ws.map((w, i) => ({ i: w.id, x: 0, y: i * 5, w: 12, h: 5 }));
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

  test("Go to selector leaves the card fully in view, below the pinned block", async ({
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
      await expect(card).toBeInViewport({ ratio: 1, timeout: 10_000 });
      // The scroll is smooth: wait for it to settle, then compare edges.
      await expect
        .poll(
          async () => {
            const block = await page.getByTestId("pinned-block").boundingBox();
            const c = await card.boundingBox();
            return c!.y >= block!.y + block!.height;
          },
          { timeout: 10_000 },
        )
        .toBe(true);
    } finally {
      await cleanup();
    }
  });
});
