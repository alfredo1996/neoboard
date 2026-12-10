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
