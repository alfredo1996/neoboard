import type { Page } from "@playwright/test";
import {
  test,
  expect,
  ALICE,
  createTestDashboard,
  putPage,
  uid,
} from "./fixtures";
import { openAccountMenu } from "./pages/sidebar";

// #2325: every way out of a dirty editor asks first, and Stay keeps the edit.
const leaveDialog = (page: Page) =>
  page.getByRole("alertdialog", { name: "Leave without saving?", exact: true });
const page2Tab = (page: Page) =>
  page.getByRole("tab", { name: "Page 2", exact: true });

async function dirtyEditor(page: Page, id: string) {
  await page.goto(`/${id}/edit`);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await expect(page2Tab(page)).toBeVisible();
}

test.describe("Unsaved-changes guard covers every way out (#2325)", () => {
  const exits: [string, string, (p: Page) => Promise<void>][] = [
    [
      "Connections",
      "/connections",
      (p) =>
        p.getByRole("button", { name: "Connections", exact: true }).click(),
    ],
    [
      "Widget Library",
      "/widget-library",
      (p) =>
        p.getByRole("button", { name: "Widget Library", exact: true }).click(),
    ],
    [
      "Dashboards",
      "/",
      (p) => p.getByRole("button", { name: "Dashboards", exact: true }).click(),
    ],
    [
      "Settings",
      "/settings/profile",
      (p) => p.getByRole("button", { name: "Settings", exact: true }).click(),
    ],
    [
      "Profile",
      "/settings/profile",
      async (p) => {
        await openAccountMenu(p);
        await p.getByRole("menuitem", { name: "Profile", exact: true }).click();
      },
    ],
  ];

  for (const [name, target, exit] of exits) {
    test(`${name}: asks, Stay keeps the edit, Leave arrives`, async ({
      authPage,
      page,
    }) => {
      test.setTimeout(90_000);
      await authPage.login(ALICE.email, ALICE.password);
      const { id, cleanup } = await createTestDashboard(
        page.request,
        `Guard ${uid()}`,
      );
      try {
        await dirtyEditor(page, id);
        await exit(page);
        await expect(leaveDialog(page)).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/${id}/edit$`));

        await page.getByRole("button", { name: "Stay", exact: true }).click();
        await expect(leaveDialog(page)).toHaveCount(0);
        await expect(page2Tab(page)).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/${id}/edit$`));

        await exit(page);
        await page
          .getByRole("button", { name: "Leave without saving", exact: true })
          .click();
        await expect(page).toHaveURL(new RegExp(`${target}$`));
      } finally {
        await cleanup();
      }
    });
  }

  test("a clean editor leaves without asking", async ({ authPage, page }) => {
    test.setTimeout(90_000);
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Guard ${uid()}`,
    );
    try {
      await page.goto(`/${id}/edit`);
      await expect(
        page.getByRole("button", { name: "Add page", exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Connections", exact: true })
        .click();
      await expect(page).toHaveURL(/\/connections$/);
    } finally {
      await cleanup();
    }
  });

  for (const choice of ["Stay", "Leave without saving"]) {
    test(`browser Back from a dirty editor: one dialog, ${choice}`, async ({
      authPage,
      page,
    }) => {
      test.setTimeout(90_000);
      await authPage.login(ALICE.email, ALICE.password);
      const { id, cleanup } = await createTestDashboard(
        page.request,
        `Guard ${uid()}`,
      );
      try {
        await page.goto("/");
        await page.goto(`/${id}`);
        await page.getByRole("button", { name: "Edit", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/${id}/edit`));
        await page
          .getByRole("button", { name: "Add page", exact: true })
          .click();
        await expect(page2Tab(page)).toBeVisible();

        await page.goBack();
        await expect(leaveDialog(page)).toHaveCount(1);
        await expect(page).toHaveURL(new RegExp(`/${id}/edit`));
        // The tabs sit behind the modal (aria-hidden): checked after Stay.

        await page.getByRole("button", { name: choice, exact: true }).click();
        await expect(leaveDialog(page)).toHaveCount(0);
        if (choice === "Stay") {
          await expect(page).toHaveURL(new RegExp(`/${id}/edit`));
          await expect(page2Tab(page)).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Add page", exact: true }),
          ).toBeVisible();
          // The held entry was pushed back: a second Back asks again.
          await page.goBack();
          await expect(leaveDialog(page)).toHaveCount(1);
        } else {
          await expect(page).toHaveURL(new RegExp(`/${id}$`));
          // View mode shows the server copy: only a fresh Edit proves the
          // working copy was dropped.
          await page.getByRole("button", { name: "Edit", exact: true }).click();
          await expect(page).toHaveURL(new RegExp(`/${id}/edit`));
          await expect(
            page.getByRole("button", { name: "Add page", exact: true }),
          ).toBeVisible();
          await expect(page2Tab(page)).toHaveCount(0);
        }
      } finally {
        await cleanup();
      }
    });
  }
});

// #2352: edit mode has a visible Cancel button; it goes through the same guard.
test.describe("Cancel button in edit mode (#2352)", () => {
  const cancel = (page: Page) =>
    page.getByRole("button", { name: "Cancel", exact: true });

  test("dirty: one dialog, Leave lands on view mode without the edit", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(90_000);
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Cancel ${uid()}`,
    );
    try {
      await dirtyEditor(page, id);
      await cancel(page).click();
      await expect(leaveDialog(page)).toHaveCount(1);
      await page
        .getByRole("button", { name: "Leave without saving", exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(`/${id}$`));
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Add page", exact: true }),
      ).toBeVisible();
      await expect(page2Tab(page)).toHaveCount(0);
    } finally {
      await cleanup();
    }
  });

  test("clean: leaves at once", async ({ authPage, page }) => {
    test.setTimeout(90_000);
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Cancel ${uid()}`,
    );
    try {
      await page.goto(`/${id}/edit`);
      await cancel(page).click();
      await expect(page).toHaveURL(new RegExp(`/${id}$`));
      await expect(
        page.getByRole("button", { name: "Edit", exact: true }),
      ).toBeVisible();
    } finally {
      await cleanup();
    }
  });
});

// #2790: what is typed in the widget editor is unsaved work, though the
// dashboard itself is still clean.
test("widget editor edits: Cmd+S, reload and Back lose nothing unasked", async ({
  authPage,
  page,
}) => {
  test.setTimeout(90_000);
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await createTestDashboard(
    page.request,
    `Guard ${uid()}`,
  );
  try {
    await putPage(
      page.request,
      id,
      [
        {
          id: "w-md",
          chartType: "markdown",
          connectionId: "",
          query: "",
          settings: { title: "Notes", chartOptions: { content: "# Hello" } },
        },
      ],
      [{ i: "w-md", x: 0, y: 0, w: 6, h: 4 }],
    );
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PUT") writes.push(r.url());
    });
    const editor = page.getByRole("dialog", {
      name: "Edit Widget",
      exact: true,
    });
    const openEditor = async () => {
      await page
        .getByRole("button", { name: "Widget actions", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Edit Widget", exact: true })
        .click();
      await expect(editor).toBeVisible();
    };
    await page.goto(`/${id}`);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${id}/edit`));
    await openEditor();
    const title = editor.getByLabel("Widget Title");
    await title.fill("Typed");

    await title.press("ControlOrMeta+s");
    await expect(editor).toBeVisible();

    // Reload asks the browser's own question; dismissing it stays.
    const asked = page.waitForEvent("dialog");
    await page.evaluate(() => setTimeout(() => window.location.reload()));
    const prompt = await asked;
    expect(prompt.type()).toBe("beforeunload");
    await prompt.dismiss();
    await expect(title).toHaveValue("Typed");

    await page.goBack();
    await expect(leaveDialog(page)).toHaveCount(1);
    await page.getByRole("button", { name: "Stay", exact: true }).click();
    await expect(leaveDialog(page)).toHaveCount(0);
    await expect(title).toHaveValue("Typed");

    await page.goBack();
    await page
      .getByRole("button", { name: "Leave without saving", exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/${id}$`));
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${id}/edit`));
    await expect(editor).toHaveCount(0);

    // Discarded in the editor itself: one question, and Back is not dead.
    await openEditor();
    await expect(title).toHaveValue("Notes");
    await title.fill("Again");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await page
      .getByRole("button", { name: "Discard changes", exact: true })
      .click();
    await expect(editor).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/${id}$`));
    await expect(leaveDialog(page)).toHaveCount(0);
    expect(writes).toEqual([]);
  } finally {
    await cleanup();
  }
});
