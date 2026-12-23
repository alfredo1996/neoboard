import { test, expect, ALICE, uid } from "./fixtures";
import type { APIRequestContext } from "@playwright/test";

/**
 * URL sync is opt-in per widget. Only a parameter whose widget has "Sync to
 * URL" turned on may reach the address bar — not when the user sets it, and
 * not when someone arrives with it already in the query string.
 */
test.describe("Parameter URL sync opt-in", () => {
  /** One widget per state of the toggle: on, off, never touched. */
  function paramWidget(
    id: string,
    parameterName: string,
    syncToUrl?: boolean,
    options: Record<string, unknown> = {},
  ) {
    return {
      id,
      chartType: "parameter-select",
      connectionId: "conn-neo4j-001",
      query: "",
      settings: {
        title: parameterName,
        chartOptions: {
          parameterType: "text",
          parameterName,
          ...(syncToUrl === undefined ? {} : { syncToUrl }),
          ...options,
        },
      },
    };
  }

  async function createDashboard(
    request: APIRequestContext,
    widgets: Array<{ id: string } & Record<string, unknown>> = [
      paramWidget("w-shared", "shared", true),
      paramWidget("w-secret", "secret", false),
      paramWidget("w-untoggled", "untoggled"),
    ],
  ) {
    const res = await request.post("/api/dashboards", {
      data: { name: `URL sync ${uid()}` },
    });
    if (!res.ok()) throw new Error(`Create dashboard failed: ${res.status()}`);
    const { id } = (await res.json()).data;

    const layout = {
      version: 2 as const,
      pages: [
        {
          id: "page-url-sync",
          title: "Main",
          widgets,
          gridLayout: widgets.map(({ id: i }, n) => ({
            i,
            x: (n % 3) * 4,
            y: 0,
            w: 4,
            h: 4,
          })),
        },
      ],
    };

    const putRes = await request.put(`/api/dashboards/${id}`, {
      data: { layoutJson: layout },
    });
    if (!putRes.ok())
      throw new Error(`Update dashboard failed: ${putRes.status()}`);

    return { id, cleanup: () => request.delete(`/api/dashboards/${id}`) };
  }

  test("only an opted-in parameter reaches the URL", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createDashboard(page.request);

    try {
      await page.goto(`/${id}`);

      const secretInput = page.locator("#param-text-secret");
      await expect(secretInput).toBeVisible({ timeout: 15_000 });
      await secretInput.fill("hunter2");
      // An untouched toggle reads as off in the editor, so it must behave that
      // way here too.
      await page.locator("#param-text-untoggled").fill("also-private");

      // The opted-in param proves the sync effect ran at all.
      await page.locator("#param-text-shared").fill("public-value");
      await expect(page).toHaveURL(/param_shared=public-value/, {
        timeout: 10_000,
      });

      expect(page.url()).not.toContain("param_secret");
      expect(page.url()).not.toContain("hunter2");
      expect(page.url()).not.toContain("param_untoggled");
      expect(page.url()).not.toContain("also-private");
    } finally {
      await cleanup();
    }
  });

  test("a parameter that did not opt in is stripped from an inbound URL", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createDashboard(page.request);

    try {
      await page.goto(
        `/${id}?param_shared=public-value&param_secret=hunter2&param_untoggled=also-private`,
      );

      // The values still apply to the widgets — they just stop being shareable.
      await expect(page.locator("#param-text-secret")).toHaveValue("hunter2", {
        timeout: 15_000,
      });
      await expect(page.locator("#param-text-untoggled")).toHaveValue(
        "also-private",
      );

      await expect(page).toHaveURL(/param_shared=public-value/, {
        timeout: 10_000,
      });
      await expect(page).not.toHaveURL(/param_secret/, { timeout: 10_000 });
      await expect(page).not.toHaveURL(/param_untoggled/);
    } finally {
      await cleanup();
    }
  });

  // #2780: the child's page is never opened, so no selector for it is mounted
  // when the parent changes.
  for (const how of ["a new parent value", "the parent chip's ×"]) {
    test(`${how} clears a child on a page never opened`, async ({
      authPage,
      page,
    }) => {
      const selector = (
        parameterName: string,
        title: string,
        options: Record<string, unknown>,
      ) => ({
        id: `w-${parameterName}`,
        chartType: "parameter-select",
        connectionId: "conn-neo4j-001",
        query: "",
        settings: {
          title,
          chartOptions: {
            parameterType: "select",
            parameterName,
            syncToUrl: true,
            ...options,
          },
        },
      });
      const onePage = (title: string, widget: { id: string }) => ({
        id: title.toLowerCase(),
        title,
        widgets: [widget],
        gridLayout: [{ i: widget.id, x: 0, y: 0, w: 4, h: 3 }],
      });
      await authPage.login(ALICE.email, ALICE.password);
      const { id, cleanup } = await createDashboard(page.request);

      try {
        const res = await page.request.put(`/api/dashboards/${id}`, {
          data: {
            layoutJson: {
              version: 2,
              pages: [
                onePage(
                  "Parent",
                  selector("cont", "Continent", {
                    seedQuery: "UNWIND ['Europe', 'Asia'] AS v RETURN v",
                  }),
                ),
                onePage(
                  "Child",
                  selector("child", "Country", {
                    parentParameterName: "cont",
                    seedQuery: "RETURN $param_cont + ' country' AS v",
                  }),
                ),
              ],
            },
          },
        });
        expect(res.ok()).toBe(true);
        await page.goto(`/${id}?param_cont=Europe&param_child=Central+EU`);

        // The URL load itself clears nothing.
        const bar = page.getByRole("region", {
          name: "Active filters",
          exact: true,
        });
        const chip = (name: string) =>
          bar.getByRole("button", { name, exact: true });
        await expect(chip("Country: Central EU")).toBeVisible({
          timeout: 15_000,
        });
        await expect(chip("Continent: Europe")).toBeVisible();

        if (how === "a new parent value") {
          await chip("Continent: Europe").click();
          await page
            .getByRole("dialog", { name: "Continent", exact: true })
            .getByRole("option", { name: "Asia", exact: true })
            .click();
          await expect(chip("Continent: Asia")).toBeVisible();
        } else {
          await bar
            .getByRole("button", {
              name: "Remove Continent filter",
              exact: true,
            })
            .click();
          await expect(chip("Continent: not set")).toBeVisible();
        }

        await expect(chip("Country: not set")).toBeVisible();
        await expect(page).not.toHaveURL(/param_child/);

        await page.getByRole("tab", { name: "Child", exact: true }).click();
        await expect(
          page.locator('[data-widget-id="w-child"]').getByRole("combobox"),
        ).not.toContainText("Central EU");
        await expect(chip("Country: not set")).toBeVisible();
      } finally {
        await cleanup();
      }
    });
  }

  // #2097: a list and a range come back from the link under their own type.
  test("a multi-select and a date range survive a reload", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createDashboard(page.request, [
      paramWidget("w-actors", "actors", true, {
        parameterType: "multi-select",
        seedQuery: 'UNWIND ["Hugo, Jr.", "Keanu"] AS value RETURN value',
      }),
      paramWidget("w-period", "period", true, { parameterType: "date-range" }),
      {
        id: "w-result",
        chartType: "table",
        connectionId: "conn-neo4j-001",
        query:
          "UNWIND $param_actors AS actor RETURN actor, $param_period_from AS since",
        settings: { title: "Result" },
      },
    ]);

    try {
      await page.goto(`/${id}`);
      const actors = page.getByRole("combobox", { name: "Actors" });
      await actors.click({ timeout: 15_000 });
      await page.getByRole("option", { name: "Hugo, Jr." }).click();
      await page.getByRole("option", { name: "Keanu" }).click();
      await page.keyboard.press("Escape");
      // By its label: the waiting table also has a "period" button.
      const period = page.getByLabel("period", { exact: true });
      await period.click();
      await page.getByRole("button", { name: /last 7 days/i }).click();

      await expect(page).toHaveURL(/param_period_to=/, { timeout: 10_000 });
      // One row per actor: the query got a list, not one "a,b" string.
      await expect(page.getByRole("row")).toHaveCount(3, { timeout: 15_000 });
      const url = new URL(page.url());
      expect(url.search).not.toContain("object");
      expect(url.searchParams.getAll("param_actors").sort()).toEqual([
        "Hugo, Jr.",
        "Keanu",
      ]);
      const since = url.searchParams.get("param_period_from") ?? "";
      const chips = await page.locator('[title*="Set by"]').allTextContents();
      // The actors and the period, one chip each, or the check below is vacuous.
      expect(chips).toHaveLength(2);
      const actorsText = (await actors.textContent()) ?? "";
      const periodText = (await period.textContent()) ?? "";

      await page.reload();

      // "Set by URL": the link restored these, not the saved session.
      await expect(page.locator('[title$="Set by URL"]')).toHaveText(chips, {
        timeout: 15_000,
      });
      await expect(actors).toHaveText(actorsText);
      await expect(period).toHaveText(periodText);
      await expect(page.getByRole("row")).toHaveCount(3, { timeout: 15_000 });
      await expect(
        page.getByRole("cell", { name: since }).first(),
      ).toBeVisible();
      expect(page.url()).not.toContain("object");
    } finally {
      await cleanup();
    }
  });
});
