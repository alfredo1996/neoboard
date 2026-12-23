import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  editingCrumb,
  uid,
} from "./fixtures";

/**
 * The Build map's relationship names are click targets (#2788). Person and
 * Movie are joined by several relationships whose names stack between their
 * lines, so each name must follow its own.
 */
let cleanup: (() => Promise<void>) | undefined;
test.afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

test("a click on a relationship's name follows that relationship", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  const made = await createTestDashboard(page.request, `Build names ${uid()}`);
  cleanup = async () => {
    const res = await page.request.delete(`/api/dashboards/${made.id}`);
    expect(res.ok()).toBeTruthy();
  };
  await page.goto(`/${made.id}/edit`);
  await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
  await page
    .getByRole("button", { name: "Add Widget", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Add Widget", exact: true });
  await dialog
    .getByRole("combobox", { name: "Connection", exact: true })
    .click();
  await page.getByRole("option", { name: /Movies Graph/ }).click();
  await dialog.getByRole("button", { name: "Build…", exact: true }).click();
  const win = page.getByRole("dialog", { name: "Build a query", exact: true });

  const startAtPerson = async () => {
    await win
      .getByRole("combobox", { name: "Start entity", exact: true })
      .click();
    await page.getByRole("option", { name: "Person", exact: true }).click();
  };
  const path = win
    .getByRole("list", { name: "Path", exact: true })
    .getByRole("listitem");
  await startAtPerson();

  const names = win.getByTestId("build-map").locator("[data-rel-caption]");
  await expect(names.filter({ hasText: "ACTED_IN" })).toBeVisible({
    timeout: 20_000,
  });
  const stacked = ["ACTED_IN", "DIRECTED", "PRODUCED", "REVIEWED", "WROTE"];
  for (const name of stacked) {
    // NVL centres its caption element on the drawn name; the hit area has to
    // sit in the middle of it, or a click on half of the name misses.
    const offCentre = await names
      .getByText(name, { exact: true })
      .evaluate((el) => {
        const middle = (r: DOMRect) => r.x + r.width / 2;
        const drawn = el.parentElement!.parentElement!.getBoundingClientRect();
        return Math.abs(middle(el.getBoundingClientRect()) - middle(drawn));
      });
    expect(offCentre).toBeLessThan(2);
    // A plain click: Playwright refuses a point another element would take,
    // so this is the name under a real pointer, once the map has stopped.
    // A relationship is followed once the connector's offers have arrived.
    await expect(
      win.getByRole("combobox", { name: "Then follow", exact: true }),
    ).toBeVisible();
    await names.getByText(name, { exact: true }).click();
    await expect(path).toHaveText(["Path", "Person", name, "Movie"]);
    await win.getByRole("button", { name: "Clear", exact: true }).click();
    await startAtPerson();
    await expect(path).toHaveText(["Path", "Person"]);
  }
});
