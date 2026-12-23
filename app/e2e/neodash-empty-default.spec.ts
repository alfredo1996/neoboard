import type { Page } from "@playwright/test";
import { test, expect, ALICE, uid } from "./fixtures";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Import a NeoDash dashboard on the movies connection, open it, run `check`,
 * and delete it.
 */
async function withImported(
  page: Page,
  neodash: object,
  check: () => Promise<void>,
): Promise<void> {
  const file = path.join(os.tmpdir(), `neodash-${uid()}.json`);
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
    await page.getByRole("option", { name: /^Movies Graph \(Neo4j\)/ }).click();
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
    await check();
  } finally {
    fs.rmSync(file, { force: true });
    if (importedId) {
      await page.request.delete(`/api/dashboards/${importedId}`);
    }
  }
}

/**
 * #2683: a NeoDash selector whose default is empty means "all". Imported, it is
 * optional and sends the empty value its queries test for ("" for a select,
 * [] for a multi-select), so both tables show every row on first open and
 * fewer after a pick.
 */
test.describe("NeoDash empty-default selectors (#2683)", () => {
  test.describe.configure({ timeout: 120_000 });

  test("an empty select and multi-select show every row until a pick", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const base = { y: 0, width: 4, height: 6, parameters: {} };
    const select = (
      id: string,
      name: string,
      x: number,
      multi: boolean,
      query = "UNWIND ['a','b','c'] AS value RETURN value",
    ) => ({
      ...base,
      id,
      x,
      title: name,
      type: "select",
      query,
      settings: {
        type: "Custom Query",
        parameterName: `neodash_${name}`,
        ...(multi ? { multiSelector: true } : {}),
      },
    });
    const table = (id: string, title: string, query: string, x: number) => ({
      ...base,
      id,
      title,
      x,
      type: "table",
      query,
      settings: {},
    });
    const neodash = {
      title: `Empty default ${uid()}`,
      version: "2.4",
      pages: [
        {
          title: "Page 1",
          reports: [
            select("s1", "grp", 0, false),
            select("s2", "tags", 4, true),
            // Cascades on grp, which is empty on first open: it lists all.
            select(
              "s3",
              "child",
              8,
              false,
              "UNWIND ['a','b','c'] AS v WITH v WHERE $neodash_grp = '' OR v = $neodash_grp RETURN v AS value",
            ),
            table(
              "t1",
              "Text test",
              "UNWIND ['a','b','c'] AS x WITH x WHERE $neodash_grp = '' OR x = $neodash_grp RETURN x AS item",
              0,
            ),
            table(
              "t2",
              "List test",
              "UNWIND ['a','b','c'] AS x WITH x WHERE size($neodash_tags) = 0 OR x IN $neodash_tags RETURN x AS thing",
              4,
            ),
          ],
        },
      ],
      settings: {
        parameters: { neodash_grp: "", neodash_tags: [], neodash_child: "" },
      },
    };
    await withImported(page, neodash, async () => {
      const rowsOf = (title: string) =>
        page
          .getByTestId("widget-card")
          .filter({ hasText: title })
          .getByRole("row");
      // Nothing picked: every row, so neither widget waits.
      await expect(rowsOf("Text test")).toHaveCount(4, { timeout: 20_000 });
      await expect(rowsOf("List test")).toHaveCount(4, { timeout: 20_000 });

      // The cascaded selector's parent is empty: its options are all three.
      await page.getByRole("combobox").nth(2).click();
      await expect(
        page.getByRole("option", { name: "c", exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press("Escape");

      const pick = async (index: number) => {
        await page.getByRole("combobox").nth(index).click();
        await page.getByRole("option", { name: "a", exact: true }).click();
        await page.keyboard.press("Escape");
      };
      await pick(0);
      await expect(rowsOf("Text test")).toHaveCount(2, { timeout: 15_000 });
      await pick(1);
      await expect(rowsOf("List test")).toHaveCount(2, { timeout: 15_000 });
    });
  });
});

/**
 * #2750: a parameter passed to an APOC sub-query keeps working, map key
 * included. #2751: a value NeoDash saved as `{}` or as a date is no value, or a
 * date.
 */
test.describe("NeoDash APOC maps and object values (#2750, #2751)", () => {
  test.describe.configure({ timeout: 120_000 });

  test("every widget works on first open", async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const int = (low: number) => ({ low, high: 0 });
    const table = (id: string, x: number, query: string) => ({
      id,
      title: id,
      type: "table",
      x,
      y: 0,
      width: 6,
      height: 6,
      parameters: {},
      settings: {},
      query,
    });
    const neodash = {
      title: `Saved values ${uid()}`,
      version: "2.4",
      pages: [
        {
          title: "Reports",
          reports: [
            table(
              "Sub-query",
              0,
              'CALL apoc.cypher.run("RETURN $neodash_name AS name", {neodash_name: $neodash_name}) YIELD value RETURN value.name AS name',
            ),
            table(
              "Empty",
              6,
              "UNWIND ['a','b'] AS x WITH x WHERE $neodash_id IS NULL OR x = $neodash_id RETURN x AS item",
            ),
            table("Date", 12, "RETURN toString(datetime($neodash_from)) AS d"),
          ],
        },
      ],
      settings: {
        parameters: {
          neodash_name: "Ada",
          neodash_id: {},
          neodash_from: {
            year: int(2025),
            month: int(5),
            day: int(30),
            hour: int(10),
            minute: int(57),
            second: int(12),
            nanosecond: int(0),
            timeZoneOffsetSeconds: int(0),
          },
        },
      },
    };

    await withImported(page, neodash, async () => {
      // The import opens on its Filters page; the reports are the next one.
      await page.getByRole("tab", { name: "Reports", exact: true }).click();
      const card = (title: string) =>
        page.getByTestId("widget-card").filter({ hasText: title });
      await expect(
        card("Sub-query").getByRole("cell", { name: "Ada", exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(card("Empty").getByRole("row")).toHaveCount(3, {
        timeout: 20_000,
      });
      await expect(
        card("Date").getByRole("cell", { name: /^2025-05-30T00:00/ }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(page.locator("body")).not.toContainText("[object Object]");
    });
  });
});
