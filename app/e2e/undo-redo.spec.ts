import type { Page } from "@playwright/test";
import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  putPage,
  saveDashboard,
  uid,
} from "./fixtures";

/** #2353 — undo and redo for every layout change in edit mode. */

const item = (page: Page, id: string) =>
  page.locator(`[data-widget-id="${id}"]`);
const tabs = (page: Page) => page.getByTestId("page-tab");
const undoBtn = (page: Page) =>
  page.getByRole("button", { name: "Undo", exact: true });
const redoBtn = (page: Page) =>
  page.getByRole("button", { name: "Redo", exact: true });

const markdown = (id: string) => ({
  id,
  chartType: "markdown",
  connectionId: "",
  query: "",
  settings: { title: id, chartOptions: { content: `## ${id}` } },
});

const seedStackedPair = (page: Page, id: string) =>
  putPage(
    page.request,
    id,
    [markdown("left"), markdown("right")],
    [
      { i: "left", x: 0, y: 0, w: 6, h: 4 },
      { i: "right", x: 0, y: 4, w: 6, h: 4 },
    ],
  );

async function openEditor(page: Page, id: string) {
  await page.goto(`/${id}/edit`);
  await expect(item(page, "left")).toBeVisible({ timeout: 15_000 });
  await expect(item(page, "right")).toBeVisible();
}

const sideBySide = async (page: Page) => {
  const left = await item(page, "left").boundingBox();
  const right = await item(page, "right").boundingBox();
  return !!left && !!right && Math.abs(left.y - right.y) < 8;
};

async function dragRightBesideLeft(page: Page) {
  // Settled and stacked before the drag: a hidden-then-shown page regains its
  // width a frame late and react-grid-layout animates (#2353).
  await expect(async () => {
    const l = (await item(page, "left").boundingBox())!;
    const r = (await item(page, "right").boundingBox())!;
    expect(r.y).toBeGreaterThan(l.y + l.height / 2);
    expect(l.width).toBeGreaterThan(400);
  }).toPass();
  const leftY = (await item(page, "left").boundingBox())!.y;
  const grip = (await item(page, "right")
    .locator(".drag-handle")
    .boundingBox())!;
  const gridW = await item(page, "left").evaluate(
    (el) => el.parentElement?.clientWidth ?? 0,
  );
  const [cx, cy] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
  const dy = leftY - (await item(page, "right").boundingBox())!.y;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + gridW * 0.55, cy + dy, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => sideBySide(page)).toBe(true);
}

test.describe("Undo and redo in edit mode (#2353)", () => {
  test.beforeEach(async ({ authPage, page }) => {
    await authPage.login(ALICE.email, ALICE.password);
    await page.setViewportSize({ width: 1600, height: 1000 });
  });

  test("undo and redo walk back through a page and a move, and a save keeps what is shown", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Undo ${uid()}`,
    );
    try {
      await seedStackedPair(page, id);
      await openEditor(page, id);
      await expect(undoBtn(page)).toBeDisabled();

      await page.getByRole("button", { name: "Add page", exact: true }).click();
      await expect(tabs(page)).toHaveCount(2);
      await tabs(page).first().click();
      await dragRightBesideLeft(page);

      // Undo the move from the keyboard: the widget is back under the other,
      // the page stays.
      await page.keyboard.press("ControlOrMeta+Z");
      await expect.poll(() => sideBySide(page)).toBe(false);
      await expect(tabs(page)).toHaveCount(2);

      // Undo again: the added page is gone.
      await undoBtn(page).click();
      await expect(tabs(page)).toHaveCount(0);
      await expect(undoBtn(page)).toBeDisabled();

      // Redo twice: the page with the keyboard, then the move.
      await page.keyboard.press("ControlOrMeta+Shift+Z");
      await expect(tabs(page)).toHaveCount(2);
      await redoBtn(page).click();
      await expect.poll(() => sideBySide(page)).toBe(true);
      await expect(redoBtn(page)).toBeDisabled();

      await saveDashboard(page);
      await openEditor(page, id);
      await expect(tabs(page)).toHaveCount(2);
      await expect.poll(() => sideBySide(page)).toBe(true);
      // A fresh load starts with no history.
      await expect(undoBtn(page)).toBeDisabled();
    } finally {
      await cleanup();
    }
  });

  test("Cmd+Z with focus in a text field leaves the dashboard alone", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Undo guard ${uid()}`,
    );
    try {
      await seedStackedPair(page, id);
      await openEditor(page, id);
      await page.getByRole("button", { name: "Add page", exact: true }).click();
      await expect(tabs(page)).toHaveCount(2);

      await page.getByRole("button", { name: /Page options for/ }).click();
      await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
      const field = page.getByRole("textbox", { name: /Rename page/ });
      await expect(field).toBeFocused();

      await page.keyboard.press("ControlOrMeta+Z");
      await expect(field).toBeVisible();
      await expect(tabs(page)).toHaveCount(2);
      await expect(undoBtn(page)).toBeEnabled();
    } finally {
      await cleanup();
    }
  });
});
