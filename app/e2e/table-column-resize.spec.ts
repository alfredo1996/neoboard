import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  putPage,
  uid,
} from "./fixtures";
import type { Locator, Page } from "@playwright/test";

/**
 * Column resizing moves the drawn column (#2789), and a table nobody resized
 * still fills its card with columns fitted to their content.
 */

const QUERY =
  "SELECT g AS id, 'Customer ' || g AS name, " +
  "repeat('a long note ', 2) AS notes, g % 2 = 0 AS flag " +
  "FROM generate_series(1, 3) g ORDER BY g";

/** The drawn width of each header cell, left to right. */
const widths = (table: Locator) =>
  table
    .locator("thead th")
    .evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width));

/** How far the table is from filling its own scroll box, in px. */
const slack = (table: Locator) =>
  table.evaluate((el) =>
    Math.abs(el.parentElement!.clientWidth - el.getBoundingClientRect().width),
  );

async function dragEdge(
  page: Page,
  table: Locator,
  column: string,
  dx: number,
) {
  const handle = table.getByRole("button", {
    name: `Resize ${column}`,
    exact: true,
  });
  await handle.hover();
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
}

test.describe("Table widget: column resizing (#2789)", () => {
  test.describe.configure({ timeout: 60_000 });

  test.beforeEach(async ({ authPage }) => {
    await authPage.login(ALICE.email, ALICE.password);
  });

  for (const { card, w, enableSelection } of [
    { card: "a wide card with the tick column", w: 12, enableSelection: true },
    { card: "a narrow card without it", w: 5, enableSelection: false },
  ]) {
    test(`a dragged edge moves the drawn column in ${card}`, async ({
      page,
    }) => {
      const name = `resize-${uid()}`;
      const { id, cleanup } = await createTestDashboard(page.request, name);
      try {
        await putPage(
          page.request,
          id,
          [
            {
              id: "w1",
              chartType: "table",
              connectionId: "conn-pg-001",
              query: QUERY,
              settings: {
                title: name,
                chartOptions: { enableColumnResizing: true, enableSelection },
              },
            },
          ],
          [{ i: "w1", x: 0, y: 0, w, h: 6 }],
        );
        await page.goto(`/${id}`);
        const table = page.getByTestId("widget-card").getByRole("table");
        await expect(
          table.getByText("Customer 3", { exact: true }),
        ).toBeVisible({
          timeout: 15_000,
        });

        // Untouched: the table fills the card, and the tick column is narrow.
        await expect.poll(() => slack(table)).toBeLessThan(2);
        const before = await widths(table);
        const tick = enableSelection ? 1 : 0;
        if (enableSelection) expect(before[0]).toBeLessThan(45);
        // Fitted to content, not shared out equally: the note beats the id.
        expect(before[tick + 2]).toBeGreaterThan(before[tick] * 2);

        await dragEdge(page, table, "name", 100);
        const after = await widths(table);
        expect(after[tick + 1] - before[tick + 1]).toBeGreaterThan(98);
        expect(after[tick + 1] - before[tick + 1]).toBeLessThan(102);
        // The other columns hold still.
        for (const i of after.keys()) {
          if (i !== tick + 1)
            expect(Math.abs(after[i] - before[i])).toBeLessThan(2);
        }

        await dragEdge(page, table, "name", -60);
        const narrowed = await widths(table);
        expect(after[tick + 1] - narrowed[tick + 1]).toBeGreaterThan(58);
        expect(after[tick + 1] - narrowed[tick + 1]).toBeLessThan(62);
      } finally {
        await cleanup();
      }
    });
  }
});
