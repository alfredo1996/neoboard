import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

// The dashboard header's Filters button, its capped list, and the one-line
// strip of active filters (#2297).

const SET = 11;

async function seed(
  request: import("@playwright/test").APIRequestContext,
  filters: number,
  set: number,
) {
  const { id, cleanup } = await createTestDashboard(
    request,
    `Header filters ${uid()}`,
  );
  const widgets = Array.from({ length: filters }, (_, i) => ({
    id: `w${i}`,
    chartType: "parameter-select",
    connectionId: "",
    query: "",
    settings: {
      title: `Filter ${i + 1}`,
      chartOptions: {
        parameterName: `f${i + 1}`,
        parameterType: "text",
        ...(i < set ? { defaultValue: `value ${i + 1}` } : {}),
      },
    },
  }));
  const res = await request.put(`/api/dashboards/${id}`, {
    data: {
      layoutJson: {
        version: 2,
        pages: [
          {
            id: "p0",
            title: "Page 1",
            widgets,
            gridLayout: widgets.map((w, i) => ({
              i: w.id,
              x: (i % 4) * 3,
              y: Math.floor(i / 4) * 2,
              w: 3,
              h: 2,
            })),
          },
        ],
      },
    },
  });
  expect(res.ok()).toBe(true);
  return { id, cleanup };
}

// A default is not a filter someone set (#1851): the tests that need chips
// set them from the link, which beats the default.
const linked = (n: number) =>
  "?" +
  Array.from({ length: n }, (_, i) => `param_f${i + 1}=link${i + 1}`).join("&");

const strip = (page: import("@playwright/test").Page) =>
  page.getByRole("region", { name: "Active filters" });

test("the header lists every filter, clears one and jumps to a selector", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 1024 });
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await seed(page.request, SET + 1, SET);
  try {
    await page.goto(`/${id}${linked(SET)}`);
    const button = page.getByRole("button", { name: /^Filters/ });
    await expect(button).toBeVisible({ timeout: 15_000 });
    await expect(button.getByLabel(`${SET} set`)).toBeVisible();

    await button.click();
    const list = page.getByRole("dialog", { name: "Filters" });
    // 12 filters is over the search threshold, and the unset one reads Not set.
    await expect(
      list.getByRole("searchbox", { name: "Find a filter" }),
    ).toBeVisible();
    const rows = list.getByRole("listitem");
    await expect(rows).toHaveCount(SET + 1);
    await expect(rows.last()).toContainText("Filter 12");
    await expect(rows.last()).toContainText("Not set");

    // Clear one: the count drops and that row is back on its default.
    await list
      .getByRole("button", { name: "Clear Filter 1", exact: true })
      .click();
    await expect(button.getByLabel(`${SET - 1} set`)).toBeVisible();
    await expect(
      rows.filter({
        has: page.getByRole("button", {
          name: "Change Filter 1",
          exact: true,
        }),
      }),
    ).toContainText("value 1");

    // A row opens its selector beside it, the list staying open (#2626);
    // "Go to selector" jumps: the list closes and the card is highlighted.
    await list
      .getByRole("button", { name: "Change Filter 5", exact: true })
      .click();
    const editor = page.getByRole("dialog", { name: "Filter 5", exact: true });
    await expect(editor.getByRole("textbox")).toBeVisible();
    await expect(list).toBeVisible();
    await editor
      .getByRole("button", { name: "Go to selector", exact: true })
      .click();
    await expect(list).toBeHidden();
    await expect(page.locator('[data-widget-id="w4"]')).toHaveClass(
      /widget-highlight/,
    );
  } finally {
    await cleanup();
  }
});

test("the strip stays one 44px line with 11 filters set, and scrolls", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 1024 });
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await seed(page.request, SET, SET);
  try {
    await page.goto(`/${id}${linked(SET)}`);
    await expect(strip(page)).toBeVisible({ timeout: 15_000 });
    const box = await strip(page).boundingBox();
    expect(box!.height).toBe(44);
    await expect(strip(page).getByLabel("More filters")).toBeVisible();
    await expect(strip(page).getByLabel("Earlier filters")).toHaveCount(0);

    await strip(page).getByLabel("More filters").click();
    await expect(strip(page).getByLabel("Earlier filters")).toBeVisible();

    await strip(page)
      .getByRole("button", { name: "Clear all", exact: true })
      .click();
    // Every selector keeps its chip, back on its default, with nothing to clear.
    await expect(strip(page).getByRole("listitem")).toHaveCount(SET);
    await expect(
      strip(page).getByRole("button", { name: "Clear all", exact: true }),
    ).toHaveCount(0);
    // The button stays: every filter is still listed.
    await expect(page.getByRole("button", { name: /^Filters/ })).toBeVisible();
  } finally {
    await cleanup();
  }
});

test("a dashboard with no filters has no Filters button", async ({
  authPage,
  page,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await seed(page.request, 0, 0);
  try {
    await page.goto(`/${id}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("button", { name: /^Filters/ })).toHaveCount(0);
  } finally {
    await cleanup();
  }
});

test("the filter bar folds to a thin line from the Filters menu, and stays folded (#2625)", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 1024 });
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await seed(page.request, 3, 3);
  try {
    await page.goto(`/${id}${linked(3)}`);
    const button = page.getByRole("button", { name: /^Filters(?! ·)/ });
    await expect(strip(page)).toBeVisible({ timeout: 15_000 });

    await button.click();
    const sw = page
      .getByRole("dialog", { name: "Filters", exact: true })
      .getByRole("switch", { name: "Show filter bar", exact: true });
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(strip(page).getByRole("list")).toHaveCount(0);
    await expect(
      strip(page).getByRole("button", { name: /^Filters · 3 set/ }),
    ).toBeVisible();
    await expect(button.getByLabel("3 set")).toBeVisible();

    // The link is stripped of what it brought: arrive by it again.
    await page.goto(`/${id}${linked(3)}`);
    await expect(button.getByLabel("3 set")).toBeVisible({ timeout: 15_000 });
    await expect(
      strip(page).getByRole("button", { name: /^Filters · 3 set/ }),
    ).toBeVisible();
    await expect(strip(page).getByRole("list")).toHaveCount(0);

    await button.click();
    await page
      .getByRole("dialog", { name: "Filters", exact: true })
      .getByRole("switch", { name: "Show filter bar", exact: true })
      .click();
    await expect(strip(page).getByRole("list")).toBeVisible();
  } finally {
    await cleanup();
  }
});

test("defaults are chips with no ×, until a filter is changed (#1851, #2625)", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 1024 });
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await seed(page.request, 5, 5);
  try {
    await page.goto(`/${id}`);
    const button = page.getByRole("button", { name: /^Filters/ });
    await expect(page.locator("#param-text-f1")).toHaveValue("value 1", {
      timeout: 15_000,
    });
    // Five defaults are in force: five chips, none with a ×, no count.
    await expect(strip(page).getByRole("listitem")).toHaveCount(5);
    await expect(
      strip(page).getByRole("button", { name: /^Remove / }),
    ).toHaveCount(0);
    await expect(button.getByLabel(/ set$/)).toHaveCount(0);
    await button.click();
    const list = page.getByRole("dialog", { name: "Filters", exact: true });
    await expect(list.getByRole("listitem")).toHaveCount(5);
    await expect(list.getByText("default", { exact: true })).toHaveCount(5);
    await page.keyboard.press("Escape");

    await page.locator("#param-text-f2").fill("changed");
    await expect(strip(page)).toBeVisible();
    await expect(strip(page)).toContainText("changed");
    await expect(strip(page)).toContainText("Filter 1: value 1");
    await expect(strip(page)).not.toContainText("Filter 2: value 2");
    await expect(button.getByLabel("1 set")).toBeVisible();
  } finally {
    await cleanup();
  }
});

test("Clear all resets to the defaults: bar empty, a changed default back (#1851)", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 1024 });
  await authPage.login(ALICE.email, ALICE.password);
  // f1 and f2 have defaults; f3 has none.
  const { id, cleanup } = await seed(page.request, 3, 2);
  try {
    await page.goto(`/${id}`);
    await expect(page.locator("#param-text-f2")).toHaveValue("value 2", {
      timeout: 15_000,
    });
    await page.locator("#param-text-f2").fill("changed");
    await page.locator("#param-text-f3").fill("hand set");
    await expect(strip(page)).toContainText("changed");
    await expect(strip(page)).toContainText("hand set");

    await strip(page)
      .getByRole("button", { name: "Clear all", exact: true })
      .click();

    // Nothing differs from the defaults now, so no chip has a ×, the changed
    // default is back, the hand-set one is gone, and the untouched default
    // stays applied.
    await expect(
      strip(page).getByRole("button", { name: /^Remove / }),
    ).toHaveCount(0);
    await expect(page.locator("#param-text-f2")).toHaveValue("value 2");
    await expect(page.locator("#param-text-f1")).toHaveValue("value 1");
    await expect(page.locator("#param-text-f3")).toHaveValue("");
  } finally {
    await cleanup();
  }
});

test("removing a changed filter's chip puts its default back, others stay (#1851)", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 1024 });
  await authPage.login(ALICE.email, ALICE.password);
  // f1 and f2 have defaults; f3 has none.
  const { id, cleanup } = await seed(page.request, 3, 2);
  try {
    await page.goto(`/${id}`);
    await expect(page.locator("#param-text-f2")).toHaveValue("value 2", {
      timeout: 15_000,
    });
    await page.locator("#param-text-f2").fill("changed");
    await page.locator("#param-text-f3").fill("hand set");
    await expect(strip(page)).toContainText("changed");
    await expect(strip(page)).toContainText("hand set");

    await strip(page)
      .getByRole("button", { name: "Remove Filter 2 filter", exact: true })
      .click();

    // f2 is back on its default, f3 is untouched and still a chip.
    await expect(page.locator("#param-text-f2")).toHaveValue("value 2");
    await expect(page.locator("#param-text-f3")).toHaveValue("hand set");
    await expect(strip(page)).toContainText("hand set");
    await expect(strip(page)).not.toContainText("changed");
  } finally {
    await cleanup();
  }
});
