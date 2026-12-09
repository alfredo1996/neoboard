import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

// A chip opens its selector in place (#2626): on page B, the chip of a filter
// whose selector sits on page A lists its values, and picking one changes B
// without leaving B or moving its scroll.

const ACTORS =
  "MATCH (p:Person)-[:ACTED_IN]->(:Movie {title: 'The Matrix'}) RETURN p.name AS value, p.name AS label ORDER BY label";

async function seed(request: import("@playwright/test").APIRequestContext) {
  const { id, cleanup } = await createTestDashboard(
    request,
    `Chip popover ${uid()}`,
  );
  const res = await request.put(`/api/dashboards/${id}`, {
    data: {
      layoutJson: {
        version: 2,
        pages: [
          {
            id: "pa",
            title: "Pick",
            widgets: [
              {
                id: "f-actor",
                chartType: "parameter-select",
                connectionId: "conn-neo4j-001",
                query: "",
                settings: {
                  title: "Actor",
                  chartOptions: {
                    parameterType: "select",
                    parameterName: "actor",
                    seedQuery: ACTORS,
                  },
                },
              },
            ],
            gridLayout: [{ i: "f-actor", x: 0, y: 0, w: 4, h: 3 }],
          },
          {
            id: "pb",
            title: "Results",
            widgets: [
              {
                id: "spacer",
                chartType: "markdown",
                connectionId: "",
                query: "",
                settings: { title: "Spacer", chartOptions: { content: "x" } },
              },
              {
                id: "t-actor",
                chartType: "table",
                connectionId: "conn-neo4j-001",
                query:
                  "MATCH (p:Person {name: $param_actor}) RETURN p.name AS person",
                settings: { title: "Who" },
              },
            ],
            gridLayout: [
              { i: "spacer", x: 0, y: 0, w: 12, h: 20 },
              { i: "t-actor", x: 0, y: 20, w: 12, h: 6 },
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

test("a chip lists its selector's values on another page, and picking one changes that page in place", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await seed(page.request);
  try {
    await page.goto(`/${id}?param_actor=Hugo%20Weaving`);
    await page.getByRole("tab", { name: "Results", exact: true }).click();
    const table = page.locator('[data-widget-id="t-actor"]');
    await expect(table).toContainText("Hugo Weaving", { timeout: 15_000 });

    const main = page.locator("main");
    await main.evaluate((m) => {
      m.scrollTop = 300;
    });
    const before = await main.evaluate((m) => m.scrollTop);
    expect(before).toBeGreaterThan(0);

    // A DOM click: Playwright's own click would scroll the chip into view.
    await page
      .getByRole("region", { name: "Active filters", exact: true })
      .getByRole("button", { name: "Actor: Hugo Weaving", exact: true })
      .evaluate((el) => (el as HTMLElement).click());
    const popover = page.getByRole("dialog", { name: "Actor", exact: true });
    await expect(popover).toBeVisible();
    // The chip click alone lists the values, inside the popover, no combobox.
    const options = popover.getByRole("option");
    await expect(options.nth(1)).toBeVisible();
    // The only combobox left is the search box itself, not a trigger.
    await expect(popover.getByRole("combobox")).toHaveCount(1);
    await expect(popover.getByRole("button", { name: /clear/i })).toHaveCount(
      0,
    );
    // Focus is in the search box on open: the keyboard alone narrows the list.
    await expect(popover.getByPlaceholder("Search…")).toBeFocused();
    await page.keyboard.type("keanu");
    await expect(options).toHaveCount(1);
    await options.first().click();

    await expect(table).toContainText("Keanu Reeves", { timeout: 15_000 });
    await expect(
      page.getByRole("tab", { name: "Results", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(popover).toBeHidden();
    expect(await main.evaluate((m) => m.scrollTop)).toBe(before);
  } finally {
    await cleanup();
  }
});
