import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

// While a selector's options query runs, its list says so (#2675). The search
// request is held by the test, so "Loading…" is asserted while it is in flight
// and "No options found." can only appear after it is released.

const SEED =
  "UNWIND ['Carrie-Anne Moss', 'Hugo Weaving', 'Keanu Reeves'] AS value WITH value WHERE value CONTAINS $param_search RETURN value";

async function seed(request: import("@playwright/test").APIRequestContext) {
  const { id, cleanup } = await createTestDashboard(
    request,
    `Selector loading ${uid()}`,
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
                id: "f-star",
                chartType: "parameter-select",
                connectionId: "conn-neo4j-001",
                query: "",
                settings: {
                  title: "Star",
                  chartOptions: {
                    parameterType: "select",
                    parameterName: "star",
                    seedQuery: SEED,
                    searchable: true,
                  },
                },
              },
            ],
            gridLayout: [{ i: "f-star", x: 0, y: 0, w: 4, h: 3 }],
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

/** Hold every seed request that carries a search term until `release()`. */
async function holdSearches(page: import("@playwright/test").Page) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/query", async (route) => {
    if (route.request().postDataJSON()?.params?.param_search) await gate;
    await route.continue();
  });
  return release;
}

test("the dropdown shows Loading… while a search runs and keeps the typed term", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await seed(page.request);
  try {
    const release = await holdSearches(page);
    await page.goto(`/${id}`);
    await page.getByRole("combobox", { name: "Star", exact: true }).click();
    await expect(page.getByRole("option")).toHaveCount(3, { timeout: 15_000 });

    const search = page.getByPlaceholder("Search…");
    await search.fill("Keanu");
    await expect(
      page.getByRole("status").filter({ hasText: "Loading…" }),
    ).toBeVisible();
    await expect(search).toHaveValue("Keanu");
    await expect(
      page.getByText("No options found.", { exact: true }),
    ).toHaveCount(0);

    release();
    await expect(page.getByRole("option")).toHaveText(["Keanu Reeves"]);
    await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0);
    await expect(search).toHaveValue("Keanu");
  } finally {
    await cleanup();
  }
});

test("a filter chip's popover shows Loading… while a search runs", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await seed(page.request);
  try {
    const release = await holdSearches(page);
    await page.goto(`/${id}?param_star=Hugo%20Weaving`);
    await page
      .getByRole("region", { name: "Active filters", exact: true })
      .getByRole("button", { name: "Star: Hugo Weaving", exact: true })
      .click();
    const popover = page.getByRole("dialog", { name: "Star", exact: true });
    await expect(popover.getByRole("option")).toHaveCount(3, {
      timeout: 15_000,
    });

    const search = popover.getByPlaceholder("Search…");
    await search.fill("Keanu");
    await expect(popover.getByRole("status")).toHaveText("Loading…");
    await expect(search).toHaveValue("Keanu");
    await expect(
      popover.getByText("No options found.", { exact: true }),
    ).toHaveCount(0);

    release();
    await expect(popover.getByRole("option")).toHaveText(["Keanu Reeves"]);
    await expect(popover.getByText("Loading…", { exact: true })).toHaveCount(0);
  } finally {
    await cleanup();
  }
});
