import {
  test,
  expect,
  ALICE,
  BOB,
  CAROL,
  DAVE,
  createTestDashboard,
  uid,
} from "./fixtures";
import { AuthPage } from "./pages/auth";
import type { Browser, Page } from "@playwright/test";

/**
 * Covers issue #477 — dashboard sharing CRUD + full permission matrix.
 *
 * Note: the "Sharing" button in the edit toolbar is currently gated on
 * `isAdmin` (app/src/app/(dashboard)/[id]/edit/page.tsx), so UI-driven share
 * tests use Alice (admin) as the sharer. The API layer (requireShareAccess)
 * also allows the owner, but since the UI doesn't expose that path we only
 * exercise the admin flow here.
 *
 * Login robustness: AuthPage.login handles the pre-hydration submit race
 * upstream (see app/e2e/pages/auth.ts). For tests that create a fresh
 * browser context, we instantiate a new AuthPage(page) rather than
 * duplicating the retry loop locally.
 */

async function loginAs(
  browser: Browser,
  email: string,
  password: string,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await new AuthPage(page).login(email, password);
  return { page, close: () => context.close() };
}

async function setupAliceDashboard(page: Page, name: string) {
  await new AuthPage(page).login(ALICE.email, ALICE.password);
  return createTestDashboard(page.request, name);
}

async function openSharingPanel(page: Page, dashboardId: string) {
  await page.goto(`/${dashboardId}/edit`);
  await page.waitForURL(/\/edit/, { timeout: 15_000 });
  await page.getByRole("button", { name: "Sharing" }).click();
  await expect(page.getByText("People")).toBeVisible({ timeout: 10_000 });
}

test.describe("Dashboard sharing — CRUD + permission matrix", () => {
  // AuthPage.login may retry up to 3 times on the pre-hydration submit race,
  // so an unlucky run can spend 10–20s on login alone. Combined with
  // multi-context tests and per-test cleanup, the default 30s is too tight.
  // 60s gives enough headroom without masking real regressions.
  test.describe.configure({ timeout: 60_000 });

  test("1. share dashboard with user as viewer (happy path)", async ({
    page,
  }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share Test 1 ${uid()}`,
    );
    try {
      await openSharingPanel(page, id);
      await page.locator("#assign-email").fill(DAVE.email);
      // Default role is "viewer", no need to change it
      await page.getByRole("button", { name: "Assign" }).click();

      await expect(page.getByText("Dave Demo")).toBeVisible({ timeout: 5_000 });
      await expect(
        page.locator(`[aria-label="Remove ${DAVE.email}"]`),
      ).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  test("1b. the Share button in the view header opens the same sheet, without entering edit mode", async ({
    page,
  }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share From View ${uid()}`,
    );
    try {
      await page.goto(`/${id}`);
      await page.getByRole("button", { name: "Share", exact: true }).click();
      await expect(page.locator("#assign-email")).toBeVisible({
        timeout: 10_000,
      });
      expect(new URL(page.url()).pathname).toBe(`/${id}`);
    } finally {
      await cleanup();
    }
  });

  test("2. share dashboard with user as editor", async ({ page }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share Test 2 ${uid()}`,
    );
    try {
      await openSharingPanel(page, id);
      await page.locator("#assign-email").fill(DAVE.email);
      await page.locator("#assign-role").click();
      await page.getByRole("option", { name: "Editor" }).click();
      await page.getByRole("button", { name: "Assign" }).click();

      await expect(page.getByText("Dave Demo")).toBeVisible({ timeout: 5_000 });
      // The assigned row exposes an inline role Select (#1056); its value is the
      // assigned role.
      await expect(
        page.getByRole("combobox", { name: `Role for ${DAVE.email}` }),
      ).toHaveText("Editor", { timeout: 5_000 });
    } finally {
      await cleanup();
    }
  });

  test("3. update existing share role without duplicating the row", async ({
    page,
  }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share Test 3 ${uid()}`,
    );
    try {
      // Seed viewer share via API
      const seedRes = await page.request.post(`/api/dashboards/${id}/share`, {
        data: { email: DAVE.email, role: "viewer" },
      });
      expect(seedRes.status()).toBe(201);

      await openSharingPanel(page, id);
      const roleSelect = page.getByRole("combobox", {
        name: `Role for ${DAVE.email}`,
      });
      await expect(roleSelect).toHaveText("Viewer", { timeout: 5_000 });

      // Upsert to editor via the add form (POST upserts the role).
      await page.locator("#assign-email").fill(DAVE.email);
      await page.locator("#assign-role").click();
      await page.getByRole("option", { name: "Editor" }).click();
      await page.getByRole("button", { name: "Assign" }).click();

      // The single Dave row's role flips to Editor (no duplicate row).
      await expect(roleSelect).toHaveText("Editor", { timeout: 5_000 });
      await expect(page.getByText("Dave Demo")).toHaveCount(1);
    } finally {
      await cleanup();
    }
  });

  test("3b. a long email is clipped before the role select, and stays readable in a tooltip (#1776)", async ({
    page,
  }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share Test 3b ${uid()}`,
    );
    const email = `alexandra.montgomery-fitzgerald-${uid()}@neoboard.local`;
    const created = await page.request.post("/api/users", {
      data: {
        name: "Alexandra Montgomery-Fitzgerald",
        email,
        password: "password123",
      },
    });
    expect(created.status()).toBe(201);
    const userId: string = (await created.json()).data.id;
    try {
      await page.request.post(`/api/dashboards/${id}/share`, {
        data: { email, role: "viewer" },
      });
      await openSharingPanel(page, id);
      const trigger = page.locator(`[aria-label="Role for ${email}"]`);
      await expect(trigger).toBeVisible({ timeout: 10_000 });

      const label = page.locator(`[title*="${email}"]`);
      await expect(label).toBeVisible();
      const [labelBox, triggerBox] = await Promise.all([
        label.boundingBox(),
        trigger.boundingBox(),
      ]);
      // 8px = the row's gap-2: without it the label's box ends flush at the trigger.
      expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(
        triggerBox!.x - 8,
      );
      const clipped = await label.evaluate((el) => ({
        overflows: el.scrollWidth > el.clientWidth,
        ellipsis: getComputedStyle(el).textOverflow,
      }));
      expect(clipped).toEqual({ overflows: true, ellipsis: "ellipsis" });
    } finally {
      await page.request.delete(`/api/users/${userId}`);
      await cleanup();
    }
  });

  test("4. revoke share removes user from the list", async ({ page }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share Test 4 ${uid()}`,
    );
    try {
      await page.request.post(`/api/dashboards/${id}/share`, {
        data: { email: DAVE.email, role: "viewer" },
      });

      await openSharingPanel(page, id);
      await expect(page.getByText("Dave Demo")).toBeVisible();

      await page.locator(`[aria-label="Remove ${DAVE.email}"]`).click();
      await expect(page.getByText("Dave Demo")).not.toBeVisible({
        timeout: 5_000,
      });
      await expect(page.getByText("No users assigned yet.")).toBeVisible();
    } finally {
      await cleanup();
    }
  });

  test("5. share with non-existent email shows error", async ({ page }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share Test 5 ${uid()}`,
    );
    try {
      await openSharingPanel(page, id);
      await page.locator("#assign-email").fill("ghost@example.com");
      await page.getByRole("button", { name: "Assign" }).click();

      await expect(
        page.getByText("User not found", { exact: true }),
      ).toBeVisible({
        timeout: 5_000,
      });
    } finally {
      await cleanup();
    }
  });

  test("6. share with self shows error", async ({ page }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share Test 6 ${uid()}`,
    );
    try {
      await openSharingPanel(page, id);
      await page.locator("#assign-email").fill(ALICE.email);
      await page.getByRole("button", { name: "Assign" }).click();

      await expect(
        page.getByText("Cannot share with yourself", { exact: true }),
      ).toBeVisible({
        timeout: 5_000,
      });
    } finally {
      await cleanup();
    }
  });

  test("7. recipient sees shared dashboard in their list", async ({
    page,
    browser,
  }) => {
    const name = `Share Test 7 ${uid()}`;
    const { id, cleanup } = await setupAliceDashboard(page, name);
    try {
      await page.request.post(`/api/dashboards/${id}/share`, {
        data: { email: DAVE.email, role: "viewer" },
      });

      const dave = await loginAs(browser, DAVE.email, DAVE.password);
      try {
        await expect(dave.page.getByText(name)).toBeVisible({
          timeout: 10_000,
        });
      } finally {
        await dave.close();
      }
    } finally {
      await cleanup();
    }
  });

  test("8. viewer cannot edit: Edit button hidden and direct PUT returns 403", async ({
    page,
    browser,
  }) => {
    const { id, cleanup } = await setupAliceDashboard(
      page,
      `Share Test 8 ${uid()}`,
    );
    try {
      await page.request.post(`/api/dashboards/${id}/share`, {
        data: { email: DAVE.email, role: "viewer" },
      });

      const dave = await loginAs(browser, DAVE.email, DAVE.password);
      try {
        await dave.page.goto(`/${id}`);
        await expect(
          dave.page.getByRole("button", { name: "Edit", exact: true }),
        ).not.toBeVisible();

        // Direct API: an explicit viewer-share write returns 403 — "may view,
        // not write" — aligned with the global-reader 403 (#1056). (Non-sharees
        // still get 404 to avoid leaking existence.)
        const putRes = await dave.page.request.put(`/api/dashboards/${id}`, {
          data: { name: "Hijacked" },
        });
        expect(putRes.status()).toBe(403);
      } finally {
        await dave.close();
      }
    } finally {
      await cleanup();
    }
  });

  test("9. editor can edit widgets but cannot delete the dashboard", async ({
    page,
    browser,
  }) => {
    const name = `Share Test 9 ${uid()}`;
    const { id, cleanup } = await setupAliceDashboard(page, name);
    try {
      await page.request.post(`/api/dashboards/${id}/share`, {
        data: { email: DAVE.email, role: "editor" },
      });

      const dave = await loginAs(browser, DAVE.email, DAVE.password);
      try {
        // Editor PUT (rename) succeeds.
        const putRes = await dave.page.request.put(`/api/dashboards/${id}`, {
          data: { name: `${name} — edited` },
        });
        expect(putRes.status()).toBe(200);

        // Editor DELETE fails — only the owner (or admin) can delete.
        // The route returns 404 rather than 403 to avoid leaking existence.
        const delRes = await dave.page.request.delete(`/api/dashboards/${id}`);
        expect(delRes.status()).toBe(404);
      } finally {
        await dave.close();
      }
    } finally {
      await cleanup();
    }
  });

  test("10. admin bypasses per-dashboard ACL on dashboards owned by others", async ({
    page,
    browser,
  }) => {
    // Bob owns the dashboard — Alice (admin) should still be able to read
    // and modify it without any explicit share.
    await new AuthPage(page).login(BOB.email, BOB.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Share Test 10 ${uid()}`,
    );
    try {
      const alice = await loginAs(browser, ALICE.email, ALICE.password);
      try {
        const getRes = await alice.page.request.get(`/api/dashboards/${id}`);
        expect(getRes.status()).toBe(200);
        const body = await getRes.json();
        expect(body.data.role).toBe("admin");

        const putRes = await alice.page.request.put(`/api/dashboards/${id}`, {
          data: { name: "Admin Bypass Rename" },
        });
        expect(putRes.status()).toBe(200);
      } finally {
        await alice.close();
      }
    } finally {
      await cleanup();
    }
  });

  test("10b. admin cannot share a dashboard with its own owner (#2002)", async ({
    page,
    browser,
  }) => {
    await new AuthPage(page).login(BOB.email, BOB.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Share Test 10b ${uid()}`,
    );
    try {
      const alice = await loginAs(browser, ALICE.email, ALICE.password);
      try {
        await openSharingPanel(alice.page, id);
        await alice.page.locator("#assign-email").fill(BOB.email);
        await alice.page.getByRole("button", { name: "Assign" }).click();

        await expect(
          alice.page.getByText("User already owns this dashboard", {
            exact: true,
          }),
        ).toBeVisible({ timeout: 5_000 });

        // Positive end state: no share row was written for the owner.
        const listRes = await alice.page.request.get(
          `/api/dashboards/${id}/share`,
        );
        expect(listRes.status()).toBe(200);
        const shares: { userEmail: string }[] = (await listRes.json()).data;
        expect(shares.map((s) => s.userEmail)).not.toContain(BOB.email);
      } finally {
        await alice.close();
      }
    } finally {
      await cleanup();
    }
  });

  test("11. reader cannot create dashboards (UI hidden + API returns 403)", async ({
    page,
  }) => {
    await new AuthPage(page).login(CAROL.email, CAROL.password);

    // UI: "New dashboard" CTA is gated on canCreate (admin|creator),
    // so readers do not see it at all.
    await expect(
      page.getByRole("button", { name: "New dashboard", exact: true }),
    ).not.toBeVisible();

    // API: direct POST is blocked by the canWrite check.
    const res = await page.request.post("/api/dashboards", {
      data: { name: "Reader Attempt" },
    });
    expect(res.status()).toBe(403);
  });
});
