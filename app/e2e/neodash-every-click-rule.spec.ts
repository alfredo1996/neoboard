import { test, expect, ALICE, uid } from "./fixtures";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * #2649: a NeoDash table with two click rules on one column imports as two
 * rules, and one click on a cell of that column sets both parameters.
 * A report that reads both must never run with the new model and the old
 * version (or the reverse).
 */
test.describe("NeoDash table with several click rules (#2649)", () => {
  test.describe.configure({ timeout: 90_000 });

  test("one click sets both parameters and the reader never sees a mixed pair", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);

    const click = (param: string, value: string) => ({
      condition: "Click",
      field: "Select",
      value,
      customization: "set variable",
      customizationValue: param,
    });
    const report = (over: Record<string, unknown>) => ({
      x: 0,
      y: 0,
      width: 6,
      height: 6,
      parameters: {},
      ...over,
    });
    const neodash = {
      title: `Click rules ${uid()}`,
      version: "2.4",
      pages: [
        {
          title: "Page 1",
          reports: [
            report({
              id: "r1",
              title: "Picker",
              type: "table",
              query:
                "UNWIND [['M1', 1], ['M2', 2]] AS r RETURN 'pick' AS Select, r[0] AS model, r[1] AS version",
              settings: {
                actionsRules: [
                  click("model", "model"),
                  click("version", "version"),
                ],
              },
            }),
            report({
              id: "r2",
              title: "Reader",
              type: "table",
              x: 6,
              query:
                "RETURN $neodash_model AS shown_model, $neodash_version AS shown_version",
              settings: {},
            }),
          ],
        },
      ],
    };
    const file = path.join(os.tmpdir(), `neodash-click-rules-${uid()}.json`);
    fs.writeFileSync(file, JSON.stringify(neodash));

    let importedId: string | undefined;
    try {
      await page.getByRole("button", { name: "Import", exact: true }).click();
      const dialog = page.getByRole("dialog", {
        name: "Import Dashboard",
        exact: true,
      });
      await dialog.locator("#import-file").setInputFiles(file);
      // #1676: the mapping dropdown is named by the card's heading.
      await dialog
        .getByRole("combobox", { name: "Neo4j connection", exact: true })
        .click();
      await page
        .getByRole("option", { name: /^Movies Graph \(Neo4j\)/ })
        .click();
      const imported = page.waitForResponse(
        (res) =>
          res.url().includes("/api/dashboards/import") &&
          res.request().method() === "POST",
      );
      await dialog
        .getByRole("button", { name: "Import", exact: true })
        .last()
        .click();
      importedId = (await (await imported).json()).data?.id;
      await page
        .getByRole("button", { name: "View dashboard", exact: true })
        .click({ timeout: 15_000 });
      await page.waitForURL(/\/[\w-]+$/, { timeout: 15_000 });

      // The import opens on a Filters page it adds for the two parameters.
      await page.getByRole("tab", { name: "Page 1", exact: true }).click();
      const picks = page.getByRole("button", { name: "pick", exact: true });
      await picks.nth(0).click();
      // Cells of the Reader report only: the Picker also holds M1 and 1.
      const reader = page
        .getByTestId("widget-card")
        .filter({ hasText: "Reader" });
      await expect(
        reader.getByRole("cell", { name: "M1", exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        reader.getByRole("cell", { name: "1", exact: true }),
      ).toBeVisible();

      // From here on, record the parameters every query request carries.
      const seen: string[] = [];
      page.on("request", (req) => {
        if (!req.url().endsWith("/api/query") || req.method() !== "POST") {
          return;
        }
        const p = (req.postDataJSON()?.params ?? {}) as Record<string, unknown>;
        seen.push(
          `${JSON.stringify(p.param_model)}|${JSON.stringify(p.param_version)}`,
        );
      });
      await picks.nth(1).click();
      await expect(
        reader.getByRole("cell", { name: "M2", exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        reader.getByRole("cell", { name: "2", exact: true }),
      ).toBeVisible();

      expect(seen.filter((s) => s === '"M2"|1' || s === '"M1"|2')).toEqual([]);
    } finally {
      fs.rmSync(file, { force: true });
      if (importedId) {
        await page.request.delete(`/api/dashboards/${importedId}`);
      }
    }
  });
});

/**
 * #2681: an imported NeoDash text report shows its markdown, and its content
 * is in the widget editor; an imported iframe report renders its URL.
 */
test.describe("NeoDash text and iframe reports (#2681)", () => {
  test.describe.configure({ timeout: 90_000 });

  test("the imported text is visible and editable, and the iframe renders", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const base = {
      x: 0,
      y: 0,
      width: 6,
      height: 4,
      parameters: {},
      settings: {},
    };
    const neodash = {
      title: `Text import ${uid()}`,
      version: "2.4",
      pages: [
        {
          title: "Page 1",
          reports: [
            {
              ...base,
              id: "t1",
              title: "Guide",
              type: "text",
              query: "**Hello import**",
            },
            {
              ...base,
              id: "f1",
              title: "Site",
              type: "iframe",
              x: 6,
              query: "https://example.com/?x=1",
            },
          ],
        },
      ],
    };
    const file = path.join(os.tmpdir(), `neodash-text-${uid()}.json`);
    fs.writeFileSync(file, JSON.stringify(neodash));

    let importedId: string | undefined;
    try {
      await page.getByRole("button", { name: "Import", exact: true }).click();
      const dialog = page.getByRole("dialog", {
        name: "Import Dashboard",
        exact: true,
      });
      await dialog.locator("#import-file").setInputFiles(file);
      await dialog.locator("button[role='combobox']").first().click();
      await page
        .getByRole("option", { name: /^Movies Graph \(Neo4j\)/ })
        .click();
      const imported = page.waitForResponse(
        (res) =>
          res.url().includes("/api/dashboards/import") &&
          res.request().method() === "POST",
      );
      await dialog
        .getByRole("button", { name: "Import", exact: true })
        .last()
        .click();
      importedId = (await (await imported).json()).data?.id;
      await page
        .getByRole("button", { name: "View dashboard", exact: true })
        .click({ timeout: 15_000 });
      await page.waitForURL(/\/[\w-]+$/, { timeout: 15_000 });

      await expect(page.getByText("Hello import", { exact: true })).toBeVisible(
        {
          timeout: 15_000,
        },
      );
      await expect(
        page.locator('iframe[src="https://example.com/?x=1"]'),
      ).toHaveCount(1);

      await page.getByRole("button", { name: "Edit", exact: true }).click();
      const card = page.getByTestId("widget-card").filter({ hasText: "Guide" });
      await card.hover();
      await card
        .getByRole("button", { name: "Widget actions", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Edit Widget", exact: true })
        .click();
      const editor = page.getByRole("dialog", {
        name: "Edit Widget",
        exact: true,
      });
      await expect(editor).toBeVisible({ timeout: 10_000 });
      await expect(editor.locator("#content")).toHaveValue("**Hello import**");
    } finally {
      fs.rmSync(file, { force: true });
      if (importedId) {
        await page.request.delete(`/api/dashboards/${importedId}`);
      }
    }
  });
});

/**
 * #2682: an imported NeoDash selector lists its options, sets its parameter,
 * and its query sees every parameter it reads, not only one.
 */
test.describe("NeoDash select reports (#2682)", () => {
  test.describe.configure({ timeout: 120_000 });

  test("a Custom Query selector sets the parameter a table reads, and a selector reading two parameters lists options", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const report = (over: Record<string, unknown>) => ({
      x: 0,
      y: 0,
      width: 6,
      height: 3,
      parameters: {},
      ...over,
    });
    const select = (title: string, name: string, query: string, x: number) =>
      report({
        id: name,
        title,
        type: "select",
        x,
        query,
        settings: { type: "Custom Query", parameterName: `neodash_${name}` },
      });
    const neodash = {
      title: `Selectors ${uid()}`,
      version: "2.4",
      pages: [
        {
          title: "Page 1",
          reports: [
            select(
              "Pick model",
              "model",
              "UNWIND ['alpha', 'beta'] AS x WITH x WHERE toLower(x) CONTAINS toLower($input) RETURN x AS value, x AS display",
              0,
            ),
            select(
              "Pick year",
              "year",
              "UNWIND ['y1', 'y2'] AS x RETURN x AS value, x AS display",
              6,
            ),
            select(
              "Pick combo",
              "combo",
              "UNWIND ['c'] AS x RETURN x + $neodash_model + $neodash_year AS value, x AS display",
              12,
            ),
            report({
              id: "reader",
              title: "Reader",
              type: "table",
              y: 3,
              query: "RETURN $neodash_model AS shown_model",
              settings: {},
            }),
          ],
        },
      ],
    };
    const file = path.join(os.tmpdir(), `neodash-selectors-${uid()}.json`);
    fs.writeFileSync(file, JSON.stringify(neodash));

    let importedId: string | undefined;
    try {
      await page.getByRole("button", { name: "Import", exact: true }).click();
      const dialog = page.getByRole("dialog", {
        name: "Import Dashboard",
        exact: true,
      });
      await dialog.locator("#import-file").setInputFiles(file);
      await dialog.locator("button[role='combobox']").first().click();
      await page
        .getByRole("option", { name: /^Movies Graph \(Neo4j\)/ })
        .click();
      const imported = page.waitForResponse(
        (res) =>
          res.url().includes("/api/dashboards/import") &&
          res.request().method() === "POST",
      );
      await dialog
        .getByRole("button", { name: "Import", exact: true })
        .last()
        .click();
      importedId = (await (await imported).json()).data?.id;
      await page
        .getByRole("button", { name: "View dashboard", exact: true })
        .click({ timeout: 15_000 });
      await page.waitForURL(/\/[\w-]+$/, { timeout: 15_000 });

      const card = (title: string) =>
        page.getByTestId("widget-card").filter({
          // The title's heading: a held-back selector's hint names another card.
          has: page.getByRole("heading", { name: title, exact: true }),
        });
      const pick = async (title: string, option: string) => {
        await card(title).getByRole("combobox").click();
        await page.getByRole("option", { name: option, exact: true }).click();
      };

      // The held-back combo names what it waits for by that selector's title.
      await expect(card("Pick combo").getByRole("combobox")).toHaveText(
        /Select Pick model first/,
      );
      await pick("Pick model", "alpha");
      await expect(
        card("Reader").getByRole("cell", { name: "alpha", exact: true }),
      ).toBeVisible({ timeout: 15_000 });

      // The combo selector reads two other parameters: it waits for both.
      await pick("Pick year", "y1");
      await card("Pick combo").getByRole("combobox").click();
      await expect(
        page.getByRole("option", { name: "c", exact: true }),
      ).toBeVisible({ timeout: 15_000 });
    } finally {
      fs.rmSync(file, { force: true });
      if (importedId) {
        await page.request.delete(`/api/dashboards/${importedId}`);
      }
    }
  });
});
