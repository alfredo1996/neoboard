import fs from "node:fs";
import type { Page } from "@playwright/test";
import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  saveDashboard,
  uid,
} from "./fixtures";

// A dashboard sets its own locale (#2483): the numbers and dates read the same
// for every viewer, whatever language their browser carries.

const PG = "conn-pg-001";

const MONTHS =
  "SELECT '2016-01-01'::date AS day, 10 AS n UNION ALL SELECT '2016-02-01', 20 UNION ALL SELECT '2016-03-01', 15 UNION ALL SELECT '2016-04-01', 30 UNION ALL SELECT '2016-05-01', 25 UNION ALL SELECT '2016-06-01', 40";

const WIDGETS = [
  {
    id: "w-box",
    chartType: "single-value",
    connectionId: PG,
    // float8, so the cell is a number: a numeric column arrives as a string.
    query: "SELECT 12345.6::float8 AS box_office",
    settings: {
      title: "Box office",
      chartOptions: { numberFormat: "comma", decimalPlaces: 1 },
    },
  },
  {
    id: "w-line",
    chartType: "line",
    connectionId: PG,
    query: MONTHS,
    settings: { title: "Tickets by month" },
  },
  {
    id: "w-gantt",
    chartType: "gantt",
    connectionId: PG,
    query:
      "SELECT 'Design' AS task, '2016-01-05'::date AS start, '2016-04-20'::date AS \"end\" UNION ALL SELECT 'Build', '2016-04-01', '2016-08-30'",
    settings: { title: "Roadmap" },
  },
];
const GRID = [
  { i: "w-box", x: 0, y: 0, w: 4, h: 3 },
  { i: "w-line", x: 4, y: 0, w: 8, h: 5 },
  { i: "w-gantt", x: 0, y: 5, w: 12, h: 6 },
];

/** What the browser's own Intl writes for a number, so the page and the test agree on ICU. */
const read = (page: Page, tag: string) =>
  page.evaluate((t) => {
    const month = new Date(2016, 0, 1).toLocaleString(t, { month: "short" });
    return {
      box: new Intl.NumberFormat(t, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(12345.6),
      axis: `${month} 2016`,
    };
  }, tag);

async function seed(
  page: Page,
  settings?: Record<string, unknown>,
  extraWidgets: unknown[] = [],
  extraGrid: unknown[] = [],
) {
  const { id, cleanup } = await createTestDashboard(
    page.request,
    `Locale ${uid()}`,
  );
  const res = await page.request.put(`/api/dashboards/${id}`, {
    data: {
      layoutJson: {
        version: 2,
        pages: [
          {
            id: "p1",
            title: "Main",
            widgets: [...WIDGETS, ...extraWidgets],
            gridLayout: [...GRID, ...extraGrid],
          },
        ],
        ...(settings ? { settings } : {}),
      },
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return { id, cleanup };
}

async function pickLocale(page: Page, label: string) {
  await page
    .getByRole("button", { name: "Dashboard settings", exact: true })
    .click();
  const sheet = page.getByRole("dialog", {
    name: "Dashboard settings",
    exact: true,
  });
  await sheet
    .getByRole("combobox", { name: "Numbers and dates", exact: true })
    .click();
  await page.getByRole("option", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
}

/** A chart's SVG export: its axis text is drawn on a canvas, so the file is the way to read it. */
async function exportSvg(page: Page, title: string): Promise<string> {
  const card = page.getByTestId("widget-card").filter({ hasText: title });
  await expect(card.getByTestId("base-chart")).toBeVisible({ timeout: 15_000 });
  await card.hover();
  await card
    .getByRole("button", { name: "Widget actions", exact: true })
    .click();
  const exportTrigger = page.getByRole("menuitem", {
    name: "Export",
    exact: true,
  });
  await exportTrigger.focus();
  await page.keyboard.press("ArrowRight");
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "SVG", exact: true }).click();
  const file = await (await download).path();
  return fs.readFileSync(file, "utf8");
}

test.describe("Dashboard locale (#2483)", () => {
  test("Italiano set in edit mode reads the same in a German browser", async ({
    authPage,
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await seed(page);
    try {
      const it = await read(page, "it-IT");
      const en = await read(page, "en-US");
      expect(it.box).not.toBe(en.box);

      await page.goto(`/${id}`);
      await expect(page.getByText(en.box, { exact: true })).toBeVisible({
        timeout: 15_000,
      });

      await page.goto(`/${id}/edit`);
      await pickLocale(page, "Italiano");
      // The cards behind the sheet changed as the author picked.
      await expect(page.getByText(it.box, { exact: true })).toBeVisible();
      await saveDashboard(page);

      // A browser set to German, signed in as the same user.
      const context = await browser.newContext({
        locale: "de-DE",
        storageState: await page.context().storageState(),
      });
      const german = await context.newPage();
      try {
        await german.goto(`/${id}`);
        await expect(german.getByText(it.box, { exact: true })).toBeVisible({
          timeout: 15_000,
        });
        expect(await exportSvg(german, "Tickets by month")).toContain(it.axis);
        // The gantt's tick labels are ECharts' own `{MMM} {d}` template, not
        // Intl: they only read Italian if the locale reached the SVG init.
        const gantt = await exportSvg(german, "Roadmap");
        expect(gantt).toMatch(/>Gen \d+</);
        expect(gantt).toMatch(/>Mag \d+</);
        expect(gantt).not.toMatch(/>Jan \d+</);
      } finally {
        await context.close();
      }
    } finally {
      await cleanup();
    }
  });

  test("the date selectors' words follow the locale (#2668)", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await seed(
      page,
      { locale: "it-IT" },
      [
        {
          id: "p-dr",
          chartType: "parameter-select",
          connectionId: PG,
          query: "",
          settings: {
            title: "Period",
            chartOptions: {
              parameterType: "date-range",
              parameterName: "d",
              granularity: "month",
              optional: true,
            },
          },
        },
      ],
      [{ i: "p-dr", x: 0, y: 11, w: 6, h: 2 }],
    );
    try {
      await page.goto(`/${id}`);
      await expect(
        page.getByText("Period: Qualsiasi data", { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await page.getByText("Period: Qualsiasi data", { exact: true }).click();
      await page.getByRole("button", { name: "D", exact: true }).click();
      await expect(
        page.getByRole("button", { name: /^Tutto il \d{4}$/ }),
      ).toBeVisible();
      // The month names stay Italian beside the Italian words.
      await expect(
        page.getByRole("button", { name: /^gennaio \d{4}$/ }),
      ).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  test("Cancel puts the locale back", async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await seed(page);
    try {
      const it = await read(page, "it-IT");
      const en = await read(page, "en-US");
      await page.goto(`/${id}/edit`);
      await pickLocale(page, "Italiano");
      await expect(page.getByText(it.box, { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      // Leaving with unsaved changes asks first.
      await page
        .getByRole("button", { name: "Leave without saving", exact: true })
        .click();
      await expect(page.getByText(en.box, { exact: true })).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      await cleanup();
    }
  });

  test("an export imported as a copy keeps the locale", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await seed(page, { locale: "it-IT" });
    let copyId: string | undefined;
    try {
      const exported = await page.request.get(`/api/dashboards/${id}/export`);
      expect(exported.ok()).toBe(true);
      const payload = await exported.json();
      payload.dashboard.name = `Locale copy ${uid()}`;
      const imported = await page.request.post("/api/dashboards/import", {
        data: {
          payload,
          connectionMapping: Object.fromEntries(
            Object.keys(payload.connections).map((key) => [key, PG]),
          ),
        },
      });
      expect(imported.ok(), await imported.text()).toBe(true);
      copyId = (await imported.json()).data.id;
      const copy = await page.request.get(`/api/dashboards/${copyId}`);
      expect((await copy.json()).data.layoutJson.settings.locale).toBe("it-IT");
    } finally {
      if (copyId) await page.request.delete(`/api/dashboards/${copyId}`);
      await cleanup();
    }
  });
});
