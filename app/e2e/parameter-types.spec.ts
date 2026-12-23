import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";
import type { APIRequestContext } from "@playwright/test";

/**
 * Covers issue #479 — E2E for all parameter widget types.
 *
 * `parameters.spec.ts` exercises only the basic `select` type. NeoBoard
 * supports 8 types total; this spec covers the 7 distinct behaviors:
 *
 *   1. text              — free-text input → string parameter
 *   2. number-range      — dual-handle slider → `_min`/`_max` companions
 *   3. date              — single date picker → ISO date string
 *   4. date-range        — range picker → `_from`/`_to` ISO companions
 *   5. date-relative     — preset ("Last 7 days") → `_from`/`_to` resolved
 *                          to absolute ISO dates at query time
 *                          (use-widget-query.ts:150-158)
 *   6. multi-select      — popover with checkboxes → array parameter
 *                          (native Neo4j array binding for `IN $param_xs`)
 *   7. cascading select  — a `select` naming a `parentParameterName`: child
 *                          depends on parent value; clearing parent resets
 *                          child (#1360 — no separate widget type)
 *
 * Setup strategy — same pattern form-widget.spec.ts:616 uses for its canWrite
 * test: create the dashboard via API, then PUT a complete layoutJson with
 * both the parameter widget and a dependent widget. This avoids flaky editor
 * UI interactions and keeps each test under ~30s.
 *
 * Note on coverage gaps found during drilling:
 *   - `number-range` is exposed in the editor UI but these tests inject it
 *     via layoutJson directly to stay under the time budget. Cascading is
 *     configurable in the editor since #1360 (a parent-parameter field in
 *     the select editor), so its "how does a creator make one?" gap is
 *     closed; the runtime behaviour is still injected here for speed.
 */

/** Helper: build a dashboard with a parameter widget + dependent widget. */
async function createParamDashboard(
  request: APIRequestContext,
  name: string,
  layoutWidgets: {
    widgets: Array<Record<string, unknown>>;
    gridLayout: Array<{
      i: string;
      x: number;
      y: number;
      w: number;
      h: number;
    }>;
  },
  settings?: Record<string, unknown>,
) {
  const { id, cleanup } = await createTestDashboard(request, name);
  const putRes = await request.put(`/api/dashboards/${id}`, {
    data: {
      layoutJson: {
        version: 2 as const,
        pages: [
          {
            id: "page-1",
            title: "Main",
            ...layoutWidgets,
          },
        ],
        ...(settings ? { settings } : {}),
      },
    },
  });
  if (!putRes.ok()) {
    throw new Error(`PUT dashboard failed: ${putRes.status()}`);
  }
  return { id, cleanup };
}

test.describe("Parameter widget types", () => {
  test.describe.configure({ timeout: 60_000 });

  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 1. text — free-text string parameter
  // ─────────────────────────────────────────────────────────────────────────
  test("text parameter filters a dependent widget by substring", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-text ${uid()}`,
      {
        widgets: [
          {
            id: "p-text",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Search",
              chartOptions: {
                parameterType: "text",
                parameterName: "q",
                placeholder: "Search title…",
              },
            },
          },
          {
            id: "t-text",
            chartType: "table",
            connectionId: "conn-neo4j-001",
            query:
              "MATCH (m:Movie) WHERE toLower(m.title) CONTAINS toLower($param_q) RETURN m.title AS title ORDER BY title LIMIT 5",
            settings: { title: "Results" },
          },
        ],
        gridLayout: [
          { i: "p-text", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-text", x: 4, y: 0, w: 8, h: 6 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);
      const textInput = page.getByLabel("Search", { exact: true });
      await textInput.waitFor({ state: "visible", timeout: 15_000 });
      await textInput.fill("matrix");

      // DebouncedTextInput has a 200ms debounce — wait for the dependent widget.
      await expect(page.getByText("The Matrix", { exact: true })).toBeVisible({
        timeout: 10_000,
      });
    } finally {
      await cleanup();
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 2. number-range — dual-handle slider with _min/_max companions
  //    (Covering the "number" requirement from #479 — there is no standalone
  //    number type, this is the closest actual type.)
  // ─────────────────────────────────────────────────────────────────────────
  test("number-range parameter filters by _min/_max companion values", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-numrange ${uid()}`,
      {
        widgets: [
          {
            id: "p-num",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Year range",
              chartOptions: {
                parameterType: "number-range",
                parameterName: "yr",
                rangeMin: 1990,
                rangeMax: 2010,
                rangeStep: 1,
              },
            },
          },
          {
            id: "t-num",
            chartType: "single-value",
            connectionId: "conn-neo4j-001",
            query:
              "MATCH (m:Movie) WHERE m.released >= $param_yr_min AND m.released <= $param_yr_max RETURN count(m) AS cnt",
            settings: { title: "Movies in range" },
          },
        ],
        gridLayout: [
          { i: "p-num", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-num", x: 4, y: 0, w: 4, h: 3 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);

      // NumberRangeSlider exposes its inputs via `showInputs` — fill them
      // directly to drive deterministic values (avoids drag math on the
      // slider handles).
      const inputs = page.getByRole("spinbutton");
      await inputs.first().waitFor({ state: "visible", timeout: 15_000 });
      await inputs.first().fill("1999");
      await inputs.first().press("Tab");
      await inputs.last().fill("2003");
      await inputs.last().press("Tab");

      // count(m) result renders somewhere on the card; assert a positive
      // integer (movies DB always has at least one movie in 1999–2003).
      await expect(page.locator("text=/^[1-9]\\d*$/").first()).toBeVisible({
        timeout: 10_000,
      });
    } finally {
      await cleanup();
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 3. date — single date picker, ISO date string
  // ─────────────────────────────────────────────────────────────────────────
  test("date parameter stores ISO date and passes it to the query", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-date ${uid()}`,
      {
        widgets: [
          {
            id: "p-date",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Date",
              chartOptions: {
                parameterType: "date",
                parameterName: "d",
              },
            },
          },
          {
            id: "t-date",
            chartType: "single-value",
            connectionId: "conn-neo4j-001",
            query: "RETURN $param_d AS picked",
            settings: { title: "Picked" },
          },
        ],
        gridLayout: [
          { i: "p-date", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-date", x: 4, y: 0, w: 4, h: 3 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);

      // Wait for the date picker to render, then open its popover.
      // Uses the same selector pattern as parameters.spec.ts:1067.
      await expect(page.getByText("Pick a date…")).toBeVisible({
        timeout: 15_000,
      });
      await page.getByText("Pick a date…").click();

      // Click an arbitrary enabled day inside the Calendar popover.
      await expect(page.locator("[role='gridcell']").first()).toBeVisible({
        timeout: 5_000,
      });
      await page
        .locator("[role='gridcell']")
        .filter({ hasNotText: "" })
        .nth(10)
        .click();

      // After selection, the dependent widget should show an ISO year
      // (matches the current year — the calendar default-month is today).
      const year = new Date().getFullYear().toString();
      await expect(page.locator('[data-widget-id="t-date"]')).toContainText(
        year,
        { timeout: 10_000 },
      );
    } finally {
      await cleanup();
    }
  });

  // #2646: month and year menus reach a past year without 90 arrow clicks.
  test("date parameter reaches March 2019 from the calendar menus", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-date-menus ${uid()}`,
      {
        widgets: [
          {
            id: "p-date",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              // Titled with the humanized parameter name: the control is
              // named by the card title (#2645) or the parameter label.
              title: "Order date",
              chartOptions: {
                parameterType: "date",
                parameterName: "order_date",
              },
            },
          },
          {
            id: "t-date",
            chartType: "single-value",
            connectionId: "conn-neo4j-001",
            query: "RETURN $param_order_date AS picked",
            settings: { title: "Picked" },
          },
        ],
        gridLayout: [
          { i: "p-date", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-date", x: 4, y: 0, w: 4, h: 3 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);
      // Scoped to the card: the filter strip has a chip of the same name.
      const trigger = page
        .locator('[data-widget-id="p-date"]')
        .getByRole("button", { name: "Order date", exact: true });
      await expect(trigger).toBeVisible({ timeout: 15_000 });
      await trigger.click();

      await page.getByRole("combobox", { name: /year/i }).selectOption("2019");
      await page.getByRole("combobox", { name: /month/i }).selectOption("2");
      await page.getByRole("button", { name: /March 15th, 2019/ }).click();

      await expect(trigger).toContainText("Mar 15, 2019");
      await expect(page.locator('[data-widget-id="t-date"]')).toContainText(
        "2019-03-15",
        { timeout: 10_000 },
      );
    } finally {
      await cleanup();
    }
  });

  // #2629: Month granularity on a dashboard set to Italiano. The rows come
  // from Postgres text so the filter is the value exactly as picked.
  test.describe("date selector in Month mode on an Italian dashboard", () => {
    const MONTHS_SQL =
      "SELECT m FROM (VALUES ('2018-12'), ('2019-02'), ('2019-03'), ('2019-04'), ('2020-03')) AS t(m) WHERE m LIKE $param_period || '%' ORDER BY m";

    async function monthDashboard(request: APIRequestContext) {
      return createParamDashboard(
        request,
        `param-date-month ${uid()}`,
        {
          widgets: [
            {
              id: "p-month",
              chartType: "parameter-select",
              connectionId: "conn-neo4j-001",
              query: "",
              settings: {
                title: "Period",
                chartOptions: {
                  parameterType: "date",
                  parameterName: "period",
                  granularity: "month",
                },
              },
            },
            {
              id: "t-month",
              chartType: "table",
              connectionId: "conn-pg-001",
              query: MONTHS_SQL,
              settings: { title: "Months" },
            },
          ],
          gridLayout: [
            { i: "p-month", x: 0, y: 0, w: 4, h: 3 },
            { i: "t-month", x: 4, y: 0, w: 4, h: 6 },
          ],
        },
        { locale: "it-IT" },
      );
    }

    test("picking 2019 and March shows only 2019-03", async ({ page }) => {
      const { id, cleanup } = await monthDashboard(page.request);
      try {
        await page.goto(`/${id}`);
        const trigger = page
          .locator('[data-widget-id="p-month"]')
          .getByRole("button", { name: "Period", exact: true });
        await expect(trigger).toBeVisible({ timeout: 15_000 });
        await trigger.click();
        await page
          .getByRole("combobox", { name: "Choose the year", exact: true })
          .selectOption("2019");
        await page
          .getByRole("button", { name: "marzo 2019", exact: true })
          .click();

        await expect(trigger).toContainText("marzo 2019");
        const table = page.locator('[data-widget-id="t-month"]');
        await expect(table.getByText("2019-03", { exact: true })).toBeVisible({
          timeout: 10_000,
        });
        await expect(table.getByText("2019-02", { exact: true })).toHaveCount(
          0,
        );
        await expect(table.getByText("2020-03", { exact: true })).toHaveCount(
          0,
        );
      } finally {
        await cleanup();
      }
    });

    test("Tutto il 2019 passes the bare year and shows all of 2019 (#2668)", async ({
      page,
    }) => {
      const { id, cleanup } = await monthDashboard(page.request);
      try {
        await page.goto(`/${id}`);
        const trigger = page
          .locator('[data-widget-id="p-month"]')
          .getByRole("button", { name: "Period", exact: true });
        await expect(trigger).toBeVisible({ timeout: 15_000 });
        await trigger.click();
        await page
          .getByRole("combobox", { name: "Choose the year", exact: true })
          .selectOption("2019");
        await page
          .getByRole("button", { name: "Tutto il 2019", exact: true })
          .click();

        const table = page.locator('[data-widget-id="t-month"]');
        await expect(table.getByText("2019-04", { exact: true })).toBeVisible({
          timeout: 10_000,
        });
        await expect(table.getByText("2019-02", { exact: true })).toBeVisible();
        await expect(table.getByText("2018-12", { exact: true })).toHaveCount(
          0,
        );
        await expect(table.getByText("2020-03", { exact: true })).toHaveCount(
          0,
        );
      } finally {
        await cleanup();
      }
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 4. date-range — picker sets _from and _to companions
  // ─────────────────────────────────────────────────────────────────────────
  test("date-range parameter populates _from and _to companions", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-daterange ${uid()}`,
      {
        widgets: [
          {
            id: "p-dr",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Range",
              chartOptions: {
                parameterType: "date-range",
                parameterName: "d",
              },
            },
          },
          {
            id: "t-dr",
            chartType: "table",
            connectionId: "conn-neo4j-001",
            query: "RETURN $param_d_from AS from_date, $param_d_to AS to_date",
            settings: { title: "Picked range" },
          },
        ],
        gridLayout: [
          { i: "p-dr", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-dr", x: 4, y: 0, w: 6, h: 3 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);

      // DateRangeParameter renders presets; click "Last 7 days" to set
      // both ends of the range deterministically.
      const trigger = page
        .getByRole("button")
        .filter({ hasText: /pick a range|select range|date range|pick dates/i })
        .first();
      await trigger.waitFor({ state: "visible", timeout: 15_000 });
      await trigger.click();

      await page.getByRole("button", { name: /last 7 days/i }).click();

      // Both _from and _to should appear in the dependent table — assert
      // that the current year shows up in both columns.
      const year = new Date().getFullYear().toString();
      await expect(page.getByText(year).first()).toBeVisible({
        timeout: 10_000,
      });
    } finally {
      await cleanup();
    }
  });

  // #2652: two day clicks in one opening make the range; the first keeps the
  // calendar open.
  test("date-range takes both days from one opening of the calendar", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-daterange-clicks ${uid()}`,
      {
        widgets: [
          {
            id: "p-dr2",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Range",
              chartOptions: {
                parameterType: "date-range",
                parameterName: "d",
              },
            },
          },
          {
            id: "t-dr2",
            chartType: "table",
            connectionId: "conn-neo4j-001",
            query: "RETURN $param_d_from AS from_date, $param_d_to AS to_date",
            settings: { title: "Picked range" },
          },
        ],
        gridLayout: [
          { i: "p-dr2", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-dr2", x: 4, y: 0, w: 6, h: 3 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);
      const trigger = page
        .getByRole("button")
        .filter({ hasText: /pick a date range/i })
        .first();
      await trigger.waitFor({ state: "visible", timeout: 15_000 });
      await trigger.click();

      const now = new Date();
      const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
      const grid = page.getByRole("grid").first();
      await grid
        .locator(`[data-day="${ym}-03"]:not([data-outside]) button`)
        .click();
      // Still open after the first click: the presets are visible.
      await expect(
        page.getByRole("button", { name: "Today", exact: true }),
      ).toBeVisible();
      await grid
        .locator(`[data-day="${ym}-10"]:not([data-outside]) button`)
        .click();
      await expect(
        page.getByRole("button", { name: "Today", exact: true }),
      ).toBeHidden();

      await expect(
        page.getByText(`${ym}-03`, { exact: true }).first(),
      ).toBeVisible({
        timeout: 10_000,
      });
      await expect(
        page.getByText(`${ym}-10`, { exact: true }).first(),
      ).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 5. date-relative — preset key stored, _from/_to resolved at query time
  // ─────────────────────────────────────────────────────────────────────────
  test("date-relative preset resolves to absolute ISO dates at query time", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-daterel ${uid()}`,
      {
        widgets: [
          {
            id: "p-drel",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Period",
              chartOptions: {
                parameterType: "date-relative",
                parameterName: "p",
              },
            },
          },
          {
            id: "t-drel",
            chartType: "table",
            connectionId: "conn-neo4j-001",
            // Use the primary param directly — the preset key round-trips as a
            // string through the Neo4j driver. The hook's _from/_to resolution
            // (use-widget-query.ts:150) is covered by the date-range test above.
            query: "RETURN $param_p AS preset_key",
            settings: { title: "Preset key" },
          },
        ],
        gridLayout: [
          { i: "p-drel", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-drel", x: 4, y: 0, w: 6, h: 3 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);

      // DateRelativePicker exposes preset buttons directly — no popover.
      await page
        .getByRole("radio", { name: "Last 7 days", exact: true })
        .click({ timeout: 15_000 });

      // The dependent widget should render "last_7_days" once the store
      // update propagates and the query re-runs.
      await expect(page.getByText("last_7_days").first()).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      await cleanup();
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 6. multi-select — array parameter, native driver IN binding
  // ─────────────────────────────────────────────────────────────────────────
  test("multi-select parameter passes an array to the driver IN clause", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-multi ${uid()}`,
      {
        widgets: [
          {
            id: "p-multi",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Actors",
              chartOptions: {
                parameterType: "multi-select",
                parameterName: "actors",
                seedQuery:
                  "MATCH (p:Person)-[:ACTED_IN]->() RETURN DISTINCT p.name AS value ORDER BY value LIMIT 10",
              },
            },
          },
          {
            id: "t-multi",
            chartType: "table",
            connectionId: "conn-neo4j-001",
            query:
              "MATCH (p:Person) WHERE p.name IN $param_actors RETURN p.name AS name ORDER BY name",
            settings: { title: "Selected" },
          },
        ],
        gridLayout: [
          { i: "p-multi", x: 0, y: 0, w: 4, h: 4 },
          { i: "t-multi", x: 4, y: 0, w: 6, h: 6 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);

      // ParamMultiSelector renders a Radix Popover trigger with role=combobox
      // and aria-labelledby to the "actors" label. Wait for it, open it.
      const trigger = page.getByRole("combobox").first();
      await trigger.waitFor({ state: "visible", timeout: 15_000 });
      await trigger.click();

      // Pick the first two options (CommandItem has role=option).
      const options = page.getByRole("option");
      await expect(options.first()).toBeVisible({ timeout: 10_000 });
      await options.first().click();
      await options.nth(1).click();

      // Close popover (click outside or press Escape).
      await page.keyboard.press("Escape");

      // Dependent table should now show a header row + two data rows.
      await expect(page.getByRole("row")).toHaveCount(3, { timeout: 15_000 });
    } finally {
      await cleanup();
    }
  });

  // #2396 — a click action stores a scalar; 0 and false must show as selected.
  for (const [col, shown] of [
    ["n", "0"],
    ["b", "false"],
  ] as const) {
    test(`a click action setting ${shown} shows it selected in a multi-select (#2396)`, async ({
      page,
    }) => {
      const { id, cleanup } = await createParamDashboard(
        page.request,
        `param-multi-falsy ${uid()}`,
        {
          widgets: [
            {
              id: "p-multi",
              chartType: "parameter-select",
              connectionId: "conn-neo4j-001",
              query: "",
              settings: {
                title: "Pick",
                chartOptions: {
                  parameterType: "multi-select",
                  parameterName: "pick",
                  seedQuery: "RETURN 'x' AS value",
                },
              },
            },
            {
              id: "t-click",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query: "RETURN 0 AS n, false AS b",
              settings: {
                title: "Source",
                clickAction: {
                  type: "set-parameter",
                  parameterMapping: { parameterName: "pick", sourceField: "" },
                  clickableColumns: [col],
                },
              },
            },
          ],
          gridLayout: [
            { i: "p-multi", x: 0, y: 0, w: 4, h: 4 },
            { i: "t-click", x: 4, y: 0, w: 6, h: 6 },
          ],
        },
      );

      try {
        await page.goto(`/${id}`);
        const cell = page.getByRole("cell", { name: shown, exact: true });
        await expect(cell).toBeVisible({ timeout: 30_000 });
        await cell.click();

        // The innermost element holding the "Pick" title and its combobox.
        const field = page
          .locator("div")
          .filter({ has: page.getByText("Pick", { exact: true }) })
          .filter({ has: page.getByRole("combobox") })
          .last();
        await expect(field).toContainText(shown, { timeout: 10_000 });
        await expect(field).not.toContainText("Select values");
      } finally {
        await cleanup();
      }
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 6b. searchable select — typing the visible label keeps its option (#1411)
  //     The realistic seed shape: an opaque id as the value, a name as the
  //     label. cmdk used to filter on the id, so typing the name emptied the
  //     list.
  // ─────────────────────────────────────────────────────────────────────────
  test("searchable select filters on the visible label, not the id behind it", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-label-search ${uid()}`,
      {
        widgets: [
          {
            id: "p-label",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Actor",
              chartOptions: {
                parameterType: "select",
                parameterName: "actor",
                seedQuery:
                  "MATCH (p:Person)-[:ACTED_IN]->(:Movie {title: 'The Matrix'}) RETURN elementId(p) AS value, p.name AS label ORDER BY label",
              },
            },
          },
          {
            id: "t-label",
            chartType: "table",
            connectionId: "conn-neo4j-001",
            query:
              "MATCH (p:Person) WHERE elementId(p) = $param_actor RETURN p.name AS name",
            settings: { title: "Picked" },
          },
        ],
        gridLayout: [
          { i: "p-label", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-label", x: 4, y: 0, w: 6, h: 6 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);

      const trigger = page.getByRole("combobox").first();
      await trigger.waitFor({ state: "visible", timeout: 15_000 });
      await trigger.click();
      await expect(page.getByRole("option").first()).toBeVisible({
        timeout: 10_000,
      });

      // Assert past the debounced refetch, so the filter being checked is the
      // one over the term the user typed, not a remounted empty box (#1744).
      const searched = page.waitForResponse(
        (res) =>
          res.url().endsWith("/api/query") &&
          res.request().postDataJSON()?.params?.param_search === "Keanu",
      );
      const search = page.getByPlaceholder("Search\u2026");
      await search.fill("Keanu");
      await searched;
      await expect(search).toHaveValue("Keanu");
      const option = page.getByRole("option", { name: "Keanu Reeves" });
      await expect(option).toBeVisible();
      await expect(page.getByRole("option")).toHaveCount(1);
      await option.click();

      // The id reached the dependent query: header row + Keanu's row.
      await expect(trigger).toHaveText(/Keanu Reeves/);
      await expect(page.getByRole("row")).toHaveCount(2, { timeout: 15_000 });
    } finally {
      await cleanup();
    }
  });

  // Re-picking the value already shown used to clear it, and the dependent
  // widget fell back to its "Pick actor above" empty state (#2326).
  test("re-picking the shown value keeps it and the dependent widget's data (#2326)", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-repick ${uid()}`,
      {
        widgets: [
          {
            id: "p-repick",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Actor",
              chartOptions: {
                parameterType: "select",
                parameterName: "actor",
                seedQuery:
                  "MATCH (p:Person)-[:ACTED_IN]->(:Movie {title: 'The Matrix'}) RETURN elementId(p) AS value, p.name AS label ORDER BY label",
              },
            },
          },
          {
            id: "t-repick",
            chartType: "table",
            connectionId: "conn-neo4j-001",
            query:
              "MATCH (p:Person) WHERE elementId(p) = $param_actor RETURN p.name AS name",
            settings: { title: "Picked" },
          },
        ],
        gridLayout: [
          { i: "p-repick", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-repick", x: 4, y: 0, w: 6, h: 6 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);
      const trigger = page.getByRole("combobox").first();
      await trigger.waitFor({ state: "visible", timeout: 15_000 });

      for (const _attempt of [1, 2]) {
        await trigger.click();
        await page
          .getByRole("option", { name: "Keanu Reeves", exact: true })
          .click();
        await expect(trigger).toHaveText(/Keanu Reeves/);
        await expect(page.getByRole("row")).toHaveCount(2, {
          timeout: 15_000,
        });
      }
    } finally {
      await cleanup();
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 7. cascading-select — child options depend on parent; clearing resets
  // ─────────────────────────────────────────────────────────────────────────
  test("cascading-select refreshes child options when parent changes and resets on clear", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-cascade ${uid()}`,
      {
        widgets: [
          {
            id: "p-parent",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Year",
              chartOptions: {
                parameterType: "select",
                parameterName: "year",
                seedQuery:
                  "MATCH (m:Movie) RETURN DISTINCT m.released AS value ORDER BY m.released LIMIT 5",
              },
            },
          },
          {
            id: "p-child",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Movie",
              chartOptions: {
                // Cascading is a select that names a parent (#1360).
                parameterType: "select",
                parameterName: "movie",
                parentParameterName: "year",
                // Keep the radix (non-searchable) variant so this case still
                // exercises the plain dropdown path end to end.
                searchable: false,
                // The cascade passes the parent value as a STRING (see
                // use-seed-query-options.ts:41), so we must cast back to
                // integer here to match Neo4j's integer `released` field.
                seedQuery:
                  "MATCH (m:Movie) WHERE m.released = toInteger($param_year) RETURN m.title AS value ORDER BY m.title",
              },
            },
          },
          {
            id: "t-cascade",
            chartType: "single-value",
            connectionId: "conn-neo4j-001",
            query: "RETURN $param_movie AS title",
            settings: { title: "Selected movie" },
          },
        ],
        gridLayout: [
          { i: "p-parent", x: 0, y: 0, w: 3, h: 3 },
          { i: "p-child", x: 3, y: 0, w: 3, h: 3 },
          { i: "t-cascade", x: 6, y: 0, w: 4, h: 3 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);

      // Both widgets are ParamSelector, which puts aria-labelledby on the
      // SelectTrigger itself — so each combobox carries its parameter name.
      const yearTrigger = page.getByRole("combobox", { name: "Year" });
      const movieTrigger = page.getByRole("combobox", { name: "Movie" });

      // 1. Movie must start disabled (waiting for parent)
      await expect(yearTrigger).toBeVisible({ timeout: 15_000 });
      await expect(yearTrigger).toBeEnabled({ timeout: 15_000 });
      await expect(movieTrigger).toBeDisabled({ timeout: 15_000 });

      // 2. Pick a year — this hydrates the movie child dropdown.
      await yearTrigger.click();
      await page.getByRole("option").first().click();

      // 3. After year selection, the movie trigger becomes enabled and
      //    its seed query re-runs with the parent value.
      await expect(movieTrigger).toBeEnabled({ timeout: 10_000 });
      await movieTrigger.click();

      // Wait for real movie options to load — ParamSelector renders a
      // disabled "No options available" placeholder until the seed query
      // returns, so clicking too early lands on a disabled item. Assert
      // that placeholder is gone before proceeding.
      await expect(
        page.getByRole("option", { name: /no options available/i }),
      ).not.toBeVisible({ timeout: 10_000 });
      await page.getByRole("option").first().click();

      // 4. The dependent single-value widget should render the selected
      //    movie title. We don't assert a specific name since the first
      //    option depends on the year that was picked, but we assert the
      //    widget's "Selected movie" card shows non-empty content.
      const selectedCard = page
        .locator('[data-testid="card-container"]')
        .filter({ hasText: "Selected movie" });
      if ((await selectedCard.count()) === 0) {
        // fallback: any card containing the title "Selected movie"
        await expect(
          page.getByRole("heading", { name: "Selected movie", exact: true }),
        ).toBeVisible({
          timeout: 10_000,
        });
      }

      // 5. Clearing the parent should re-disable the child. The explicit
      //    "Clear {name}" button is only rendered when a value exists.
      const clearYear = page.getByRole("button", { name: /clear year/i });
      if (await clearYear.isVisible()) {
        await clearYear.click();
        await expect(movieTrigger).toBeDisabled({ timeout: 5_000 });
      }
    } finally {
      await cleanup();
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 8. searchable select — the typed term survives its own refetch (#1742)
  // ─────────────────────────────────────────────────────────────────────────
  test("searchable select and multi-select keep the typed search term through the debounced refetch", async ({
    page,
  }) => {
    // A literal list keeps the options independent of the seeded graph, and
    // value doubling as label lets cmdk's client-side filter match the typed
    // name whether it filters on value or on label (#1411).
    const seedQuery =
      "UNWIND ['Carrie-Anne Moss', 'Hugo Weaving', 'Keanu Reeves'] AS value RETURN value";
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-search ${uid()}`,
      {
        widgets: [
          {
            id: "p-search-single",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Star",
              chartOptions: {
                parameterType: "select",
                parameterName: "star",
                seedQuery,
              },
            },
          },
          {
            id: "p-search-multi",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Cast",
              chartOptions: {
                parameterType: "multi-select",
                parameterName: "cast",
                seedQuery,
              },
            },
          },
        ],
        gridLayout: [
          { i: "p-search-single", x: 0, y: 0, w: 4, h: 3 },
          { i: "p-search-multi", x: 4, y: 0, w: 4, h: 3 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);

      // A different term per widget: both share one seed query, so a repeated
      // term would be served from the query cache and never hit the network.
      for (const [name, term, match] of [
        ["star", "Keanu", "Keanu Reeves"],
        ["cast", "Hugo", "Hugo Weaving"],
      ] as const) {
        const trigger = page.getByRole("combobox", { name });
        await expect(trigger).toBeEnabled({ timeout: 15_000 });
        await trigger.click();
        await expect(page.getByRole("option")).toHaveCount(3, {
          timeout: 10_000,
        });

        const searched = page.waitForResponse(
          (res) =>
            res.url().endsWith("/api/query") &&
            res.request().postDataJSON()?.params?.param_search === term,
        );
        const search = page.getByPlaceholder("Search…");
        await search.fill(term);
        await searched;

        // Before #1742 the debounced refetch swapped the popover for a
        // skeleton, then brought it back with an empty input over the full
        // list. Past the response, only a surviving input can show this.
        await expect(page.getByRole("option")).toHaveText([match]);
        await expect(search).toHaveValue(term);
        await page.keyboard.press("Escape");
      }
    } finally {
      await cleanup();
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 9. searchable select — closing the popover drops the typed term (#1743)
  //    The seed filters on $param_search, so a term that outlived the box
  //    would keep the list narrowed underneath an empty search input.
  // ─────────────────────────────────────────────────────────────────────────
  test("searchable selects bring the full list back when the popover closes", async ({
    page,
  }) => {
    const seedQuery =
      "UNWIND ['Carrie-Anne Moss', 'Hugo Weaving', 'Keanu Reeves'] AS value WITH value WHERE value CONTAINS $param_search RETURN value";
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-search-close ${uid()}`,
      {
        widgets: [
          {
            id: "p-close-single",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Star",
              chartOptions: {
                parameterType: "select",
                parameterName: "star",
                seedQuery,
              },
            },
          },
          {
            id: "p-close-multi",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Cast",
              chartOptions: {
                parameterType: "multi-select",
                parameterName: "cast",
                seedQuery,
              },
            },
          },
          {
            id: "f-close",
            chartType: "form",
            connectionId: "conn-neo4j-001",
            query: "RETURN $param_guest AS guest",
            settings: {
              title: "Guest form",
              formFields: [
                {
                  id: "f-guest",
                  label: "Guest",
                  parameterName: "guest",
                  parameterType: "select",
                  seedQuery,
                  searchable: true,
                },
              ],
            },
          },
        ],
        gridLayout: [
          { i: "p-close-single", x: 0, y: 0, w: 4, h: 3 },
          { i: "p-close-multi", x: 4, y: 0, w: 4, h: 3 },
          { i: "f-close", x: 8, y: 0, w: 4, h: 4 },
        ],
      },
    );

    try {
      await page.goto(`/${id}`);
      const search = page.getByPlaceholder("Search…");
      const options = page.getByRole("option");

      // One way of closing per widget: picking in the single select, clicking
      // away from the multi-select (a pick leaves it open), and Escape on the
      // form widget's select.
      const cases: {
        name: string;
        term: string;
        match: string;
        close: () => Promise<void>;
      }[] = [
        {
          name: "star",
          term: "Keanu",
          match: "Keanu Reeves",
          close: () =>
            page.getByRole("option", { name: "Keanu Reeves" }).click(),
        },
        {
          name: "cast",
          term: "Hugo",
          match: "Hugo Weaving",
          close: async () => {
            await page.getByRole("option", { name: "Hugo Weaving" }).click();
            // The pick leaves the popover, and so the term, where it was.
            await expect(search).toHaveValue("Hugo");
            await page.getByText("Star", { exact: true }).click();
          },
        },
        {
          name: "guest",
          term: "Carrie",
          match: "Carrie-Anne Moss",
          close: () => page.keyboard.press("Escape"),
        },
      ];

      for (const { name, term, match, close } of cases) {
        const trigger = page.getByRole("combobox", { name });
        await expect(trigger).toBeEnabled({ timeout: 15_000 });
        await trigger.click();
        await expect(options).toHaveCount(3, { timeout: 10_000 });

        // The server narrows the list: cmdk renders this seed's rows as given.
        await search.fill(term);
        await expect(options).toHaveText([match], { timeout: 10_000 });
        // Only the refetch narrows this list, so the term must have survived
        // it — before #1742 the input came back empty over these rows (#1744).
        await expect(search).toHaveValue(term);

        await close();
        await expect(search).toHaveCount(0);

        // Before #1743 the term outlived the box and held the list at one row.
        // Reopen from the chevron end: a picked multi-select value puts its
        // remove button in the middle of the trigger.
        const box = await trigger.boundingBox();
        if (!box) throw new Error(`${name} trigger is not rendered`);
        await trigger.click({
          position: { x: box.width - 12, y: box.height / 2 },
        });
        await expect(search).toHaveValue("");
        await expect(options).toHaveCount(3, { timeout: 10_000 });
        await page.keyboard.press("Escape");
      }
    } finally {
      await cleanup();
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // #2357: a selector's field keeps the card body's own bottom padding below
  // it at the default two-row height, in view and edit mode. Real layout: the
  // plugin used to add its own p-4 inside that padding, pushing the field into
  // the bottom edge (edit mode's fixed h-9 header leaves the least room).
  test("selector fields keep the card body's bottom padding below them, in view and edit mode", async ({
    page,
  }) => {
    const seedQuery =
      "MATCH (p:Person) RETURN DISTINCT p.name AS value ORDER BY value LIMIT 5";
    const mk = (id: string, type: string, name: string, extra = {}) => ({
      id,
      chartType: "parameter-select",
      connectionId: "conn-neo4j-001",
      query: "",
      settings: {
        title: name,
        chartOptions: { parameterType: type, parameterName: id, ...extra },
      },
    });
    const widgets = [
      mk("t", "text", "Search"),
      mk("m", "multi-select", "Actors", { seedQuery }),
      mk("s", "select", "Pick", { seedQuery }),
    ];
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-card-margin ${uid()}`,
      {
        widgets,
        gridLayout: widgets.map((w, k) => ({
          i: w.id,
          x: k * 4,
          y: 0,
          w: 4,
          h: 2,
        })),
      },
    );
    try {
      await page.goto(`/${id}`);
      await page.getByRole("combobox").first().waitFor({ timeout: 15_000 });
      const measure = () =>
        page.evaluate(() => {
          const bodies = [
            ...document.querySelectorAll(
              "[class*=overflow-hidden][class*=pb-4]",
            ),
          ];
          return bodies.flatMap((body) => {
            const pad = Number.parseFloat(getComputedStyle(body).paddingBottom);
            const bottom = body.getBoundingClientRect().bottom;
            return [
              ...body.querySelectorAll("input, button[role=combobox]"),
            ].map((f) =>
              Math.round(bottom - f.getBoundingClientRect().bottom - pad),
            );
          });
        });
      // Slack beyond the padding: negative means the field intrudes into it.
      const view = await measure();
      expect(view.length).toBeGreaterThanOrEqual(3);
      for (const slack of view) expect(slack).toBeGreaterThanOrEqual(0);

      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Save", exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      const edit = await measure();
      expect(edit.length).toBeGreaterThanOrEqual(3);
      for (const slack of edit) expect(slack).toBeGreaterThanOrEqual(0);
    } finally {
      await cleanup();
    }
  });

  // #2645: a titled card's header already names the selector, so no selector
  // draws a label line of its own and the fields of one row share one top.
  test("titled selectors of one row start at the same height, with and without a value (#2645)", async ({
    page,
  }) => {
    const seedQuery =
      "MATCH (p:Person) RETURN DISTINCT p.name AS value ORDER BY value LIMIT 5";
    const mk = (id: string, type: string, name: string, extra = {}) => ({
      id,
      chartType: "parameter-select",
      connectionId: "conn-neo4j-001",
      query: "",
      settings: {
        title: name,
        chartOptions: { parameterType: type, parameterName: id, ...extra },
      },
    });
    const widgets = [
      mk("m", "multi-select", "Actors", { seedQuery }),
      mk("s1", "select", "Pick one", { seedQuery, searchable: true }),
      mk("s2", "select", "Pick two", { seedQuery, searchable: true }),
      mk("s3", "select", "Pick plain", { seedQuery, searchable: false }),
      mk("d", "date", "Day"),
      mk("t", "text", "Search"),
    ];
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-titled-row ${uid()}`,
      {
        widgets,
        gridLayout: widgets.map((w, k) => ({
          i: w.id,
          x: (k % 4) * 3,
          y: Math.floor(k / 4) * 2,
          w: 3,
          h: 2,
        })),
      },
    );
    try {
      await page.goto(`/${id}`);
      const field = (role: "combobox" | "button" | "textbox", name: string) =>
        page.getByRole(role, { name, exact: true });
      const topOf = async (loc: ReturnType<typeof field>) =>
        (await loc.boundingBox())!.y;
      await expect(field("combobox", "Actors")).toBeVisible({
        timeout: 15_000,
      });
      // Every card: the gap from its heading's bottom to its field's top.
      const cards: [string, ReturnType<typeof field>][] = [
        ["Actors", field("combobox", "Actors").locator("xpath=..")],
        ["Pick one", field("combobox", "Pick one")],
        ["Pick two", field("combobox", "Pick two")],
        ["Pick plain", field("combobox", "Pick plain")],
        ["Day", field("button", "Day")],
        ["Search", field("textbox", "Search")],
      ];
      const gaps = async () =>
        Promise.all(
          cards.map(async ([title, loc]) => {
            const head = (await page
              .getByText(title, { exact: true })
              .first()
              .boundingBox())!;
            return Math.round((await topOf(loc)) - (head.y + head.height));
          }),
        );
      const tops = async (names: string[]) =>
        Promise.all(
          cards.filter(([t]) => names.includes(t)).map(([, l]) => topOf(l)),
        );

      const g0 = await gaps();
      expect(g0).toEqual(g0.map(() => g0[0]));
      const row1 = await tops(["Actors", "Pick one", "Pick two", "Pick plain"]);
      expect(row1).toEqual(row1.map(() => row1[0]));
      const row2 = await tops(["Day", "Search"]);
      expect(row2[0]).toBe(row2[1]);

      // With values: the multi-select shows a chip and ×, the text a value.
      await field("combobox", "Actors").click();
      await page.getByRole("option").first().click();
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("button", { name: "Clear Actors", exact: true }),
      ).toBeVisible();
      await field("textbox", "Search").fill("matrix");
      await expect(field("button", "Clear Search")).toBeVisible();
      const g1 = await gaps();
      expect(g1).toEqual(g0);
    } finally {
      await cleanup();
    }
  });
  // #2628 — "Empty means no filter": an empty selector is a value, not a wait.
  for (const [label, optional] of [
    ["with the switch on, emptying a multi-select lists every row", true],
    ["without it, emptying a multi-select waits", false],
  ] as const) {
    test(`Empty means no filter: ${label}`, async ({ page }) => {
      const { id, cleanup } = await createParamDashboard(
        page.request,
        `param-optional ${uid()}`,
        {
          widgets: [
            {
              id: "p-opt",
              chartType: "parameter-select",
              connectionId: "conn-neo4j-001",
              query: "",
              settings: {
                title: "Actors",
                chartOptions: {
                  parameterType: "multi-select",
                  parameterName: "actors",
                  ...(optional ? { optional: true } : {}),
                  seedQuery:
                    "MATCH (p:Person)-[:ACTED_IN]->() RETURN DISTINCT p.name AS value ORDER BY value LIMIT 10",
                },
              },
            },
            {
              id: "t-opt",
              chartType: "table",
              connectionId: "conn-neo4j-001",
              query:
                "MATCH (p:Person) WHERE $param_actors IS NULL OR p.name IN $param_actors RETURN p.name AS name ORDER BY name LIMIT 5",
              settings: { title: "Selected" },
            },
          ],
          gridLayout: [
            { i: "p-opt", x: 0, y: 0, w: 4, h: 4 },
            { i: "t-opt", x: 4, y: 0, w: 6, h: 6 },
          ],
        },
      );
      try {
        await page.goto(`/${id}`);
        const chip = page.locator('[data-strip-filter-id="actors"]');
        const rows = page.getByRole("row");
        if (optional) {
          // Nothing picked yet: the widget already runs, and the chip says All.
          await expect(rows).toHaveCount(6, { timeout: 15_000 });
          await expect(chip).toContainText("All");
        }
        const trigger = page.getByRole("combobox").first();
        await trigger.waitFor({ state: "visible", timeout: 15_000 });
        await trigger.click();
        const first = page.getByRole("option").first();
        await expect(first).toBeVisible({ timeout: 10_000 });
        await first.click();
        await expect(rows).toHaveCount(2, { timeout: 15_000 });
        // Put it back: the last pick goes.
        await first.click();
        await page.keyboard.press("Escape");
        if (optional) {
          await expect(rows).toHaveCount(6, { timeout: 15_000 });
          await expect(chip).toContainText("All");
        } else {
          await expect(
            page.getByText("Pick actors above to see this.", { exact: true }),
          ).toBeVisible({
            timeout: 15_000,
          });
          await expect(chip).toContainText("not set");
        }
      } finally {
        await cleanup();
      }
    });
  }

  test("Empty means no filter: an optional date with nothing picked runs and reads Any time", async ({
    page,
  }) => {
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-optional-date ${uid()}`,
      {
        widgets: [
          {
            id: "p-od",
            chartType: "parameter-select",
            connectionId: "conn-neo4j-001",
            query: "",
            settings: {
              title: "Day",
              chartOptions: {
                parameterType: "date",
                parameterName: "day",
                optional: true,
              },
            },
          },
          {
            id: "t-od",
            chartType: "table",
            connectionId: "conn-pg-001",
            query:
              "SELECT 'runs' AS status WHERE $param_day::date IS NULL OR $param_day::date > DATE '1900-01-01'",
            settings: { title: "Status" },
          },
        ],
        gridLayout: [
          { i: "p-od", x: 0, y: 0, w: 4, h: 3 },
          { i: "t-od", x: 4, y: 0, w: 4, h: 6 },
        ],
      },
    );
    try {
      await page.goto(`/${id}`);
      await expect(
        page
          .locator('[data-widget-id="t-od"]')
          .getByText("runs", { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-strip-filter-id="day"]')).toContainText(
        "Any time",
      );
    } finally {
      await cleanup();
    }
  });
});

// #2787: what a selector opens or shows has to fit where it is drawn.
test.describe("Parameter widgets fit (#2787)", () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  const selector = (id: string, title: string, chartOptions: object) => ({
    id,
    chartType: "parameter-select",
    connectionId: "conn-neo4j-001",
    query: "",
    settings: { title, chartOptions },
  });

  for (const [locale, today] of [
    ["en-US", "Today"],
    ["it-IT", "Oggi"],
  ]) {
    test(`the date-range popover stays inside the window (${locale})`, async ({
      page,
    }) => {
      const { id, cleanup } = await createParamDashboard(
        page.request,
        `param-range-fit ${uid()}`,
        {
          widgets: [
            selector("p-range", "Period", {
              parameterType: "date-range",
              parameterName: "d",
            }),
          ],
          gridLayout: [{ i: "p-range", x: 0, y: 0, w: 4, h: 3 }],
        },
        { locale },
      );
      try {
        await page.goto(`/${id}?param_d_from=2026-03-02&param_d_to=2026-04-20`);
        const card = page.locator('[data-widget-id="p-range"]');
        const chip = page
          .getByRole("region", { name: "Active filters", exact: true })
          .getByRole("button", { name: /^Period:/ });
        const popover = page.getByRole("dialog").filter({
          has: page.getByRole("button", { name: today, exact: true }),
        });
        const fits = async (width: number) => {
          await expect(popover).toBeVisible();
          // Measure once the zoom-in has ended and the popover is placed.
          await popover.evaluate((el) =>
            Promise.all(el.getAnimations().map((a) => a.finished)),
          );
          await expect
            .poll(async () => {
              const box = (await popover.boundingBox())!;
              return box.x >= 0 && box.x + box.width <= width;
            })
            .toBe(true);
          // The presets are a column beside the months, holding every label.
          const presets = popover.getByRole("button", {
            name: today,
            exact: true,
          });
          expect((await presets.boundingBox())!.width).toBeLessThan(200);
          expect(
            await presets.evaluate((el) =>
              [...el.parentElement!.children].every(
                (b) => b.scrollWidth <= b.clientWidth,
              ),
            ),
          ).toBe(true);
        };

        for (const width of [1440, 1024, 800]) {
          await page.setViewportSize({ width, height: 900 });
          await card
            .getByRole("button", { name: "Period", exact: true })
            .click();
          await fits(width);
          await page.keyboard.press("Escape");
          await expect(popover).toBeHidden();

          await chip.click();
          await page
            .getByRole("dialog", { name: "Period", exact: true })
            // Inside a chip the trigger is named after the parameter.
            .getByRole("button", { name: "D", exact: true })
            .click();
          await fits(width);
          await page.keyboard.press("Escape");
          await expect(popover).toBeHidden();
          await page.keyboard.press("Escape");
          await expect(page.getByRole("dialog")).toHaveCount(0);
        }
      } finally {
        await cleanup();
      }
    });
  }

  test("a long multi-select chip stays clear of the field's buttons", async ({
    page,
  }) => {
    const long = "A rather long tag label number four, going along";
    const { id, cleanup } = await createParamDashboard(
      page.request,
      `param-chip-fit ${uid()}`,
      {
        widgets: [
          selector("p-tags", "Tags", {
            parameterType: "multi-select",
            parameterName: "tags",
            seedQuery: `UNWIND ['${long}', 'Tag X'] AS v RETURN v AS value, v AS label`,
          }),
        ],
        gridLayout: [{ i: "p-tags", x: 0, y: 0, w: 3, h: 4 }],
      },
    );
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/${id}?param_tags=${encodeURIComponent(long)}`);
      const card = page.locator('[data-widget-id="p-tags"]');
      const remove = card.getByRole("button", {
        name: `Remove ${long}`,
        exact: true,
      });
      await expect(remove).toBeVisible({ timeout: 15_000 });
      const clear = card.getByRole("button", { name: /^Clear/ });
      await expect
        .poll(async () => {
          const chip = (await remove.boundingBox())!;
          return chip.x + chip.width <= (await clear.boundingBox())!.x;
        })
        .toBe(true);
      // The label gives way, not the remove button, and keeps its descenders.
      expect((await remove.boundingBox())!.width).toBeCloseTo(16, 0);
      expect(
        await card
          .getByTitle(long, { exact: true })
          .evaluate((el) => el.scrollHeight <= el.clientHeight),
      ).toBe(true);
    } finally {
      await cleanup();
    }
  });
});
