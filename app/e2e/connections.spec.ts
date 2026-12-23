import {
  test,
  expect,
  ALICE,
  CAROL,
  TEST_NEO4J_BOLT_URL,
  TEST_PG_PORT,
  uid,
} from "./fixtures";
import type { Locator, Page } from "@playwright/test";

/** The two connections the seed gives Alice; global-setup points them at the test databases. */
const SEEDED = ["Movies Graph (Neo4j)", "Movies DB (PostgreSQL)"];

/** A row's "⋯" button: named for its connection, matched whole. */
const actions = (name: string) => ({
  name: `Connection actions for ${name}`,
  exact: true,
});

/** The one card element for a connection (bare div filters match every ancestor). */
function cardFor(page: Page, name: string): Locator {
  return page
    .getByRole("row")
    .filter({ hasText: name })
    .filter({ has: page.getByRole("button", actions(name)) });
}

/**
 * Record the id of every connection the page creates (#2363). The ids are
 * deleted in afterEach, which runs on a test timeout too, unlike a `finally`
 * (the test's own 30s budget covers a long status wait).
 */
function trackCreated(page: Page, ids: Promise<string | null>[]) {
  page.on("response", (res) => {
    if (res.request().method() !== "POST" || !res.ok()) return;
    if (new URL(res.url()).pathname !== "/api/connections") return;
    ids.push(
      res
        .json()
        .then((body: { data?: { id?: string } }) => body.data?.id ?? null)
        .catch(() => null),
    );
  });
}

/** Delete the tracked connections by id; one already gone (404) is fine. */
async function removeTracked(page: Page, ids: Promise<string | null>[]) {
  for (const id of await Promise.all(ids)) {
    if (!id) continue;
    const del = await page.request.delete(`/api/connections/${id}?force=true`);
    expect(
      del.ok() || del.status() === 404,
      `cleanup of connection ${id} failed: ${del.status()}`,
    ).toBe(true);
  }
}

/** A card's status badge — not the toast region, which is also role=status. */
function badgeOf(card: Locator): Locator {
  return card.locator('output[aria-label^="Connection status"]');
}

/** Every POST to a connection's test route from here on. */
function recordProbes(page: Page): string[] {
  const probes: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/connections\/[^/]+\/test$/.test(req.url())) {
      probes.push(req.url());
    }
  });
  return probes;
}

async function testFromMenu(page: Page, card: Locator, name: string) {
  await card.getByRole("button", actions(name)).click();
  await page.getByRole("menuitem", { name: /Test Connection/ }).click();
}

/** #2168: the run the page starts on arrival has tested the seeded rows and ended. */
async function arrivalRunOver(page: Page) {
  for (const name of SEEDED) {
    await expect(badgeOf(cardFor(page, name))).toHaveText("Connected", {
      timeout: 60_000,
    });
  }
  await expect(page.getByRole("button", { name: "Test all" })).toBeEnabled({
    timeout: 60_000,
  });
}

test.describe("Connections", () => {
  let created: Promise<string | null>[] = [];
  test.beforeEach(async ({ page, authPage, sidebarPage }) => {
    created = [];
    trackCreated(page, created);
    await authPage.login(ALICE.email, ALICE.password);
    await sidebarPage.navigateTo("Connections");
  });

  test.afterEach(async ({ page }) => {
    await removeTracked(page, created);
  });

  /**
   * #2168 (owner, 2026-10-02): the page tests its connections on arrival, the
   * way "Test all" does. #1426 had left every row "Not checked" until a click.
   */
  test("tests the seeded connections on arrival, without a click", async ({
    page,
  }) => {
    await arrivalRunOver(page);
  });

  test("Test all re-tests every seeded connection, however fresh its result", async ({
    page,
  }) => {
    await arrivalRunOver(page);
    const probes = recordProbes(page);
    await page.getByRole("button", { name: "Test all" }).click();

    // The run is over: the progress label is gone and the button is back.
    await expect(page.getByRole("button", { name: "Test all" })).toBeEnabled({
      timeout: 60_000,
    });
    for (const name of SEEDED) {
      await expect(badgeOf(cardFor(page, name))).toHaveText("Connected");
    }
    expect(probes.length).toBeGreaterThanOrEqual(SEEDED.length);
  });

  /**
   * #1544 — status lives in a store that outlives the mount, so a result the
   * user asked for is still there when they come back. Since #2168 a revisit
   * within 5 minutes re-tests nothing either. A re-test would be silent (a
   * known badge keeps its verdict while one runs), so the probes are counted.
   *
   * Asserting the badge's final text after navigating back would not catch a
   * regression: Playwright auto-waits, so it would happily observe the settled
   * state and miss a flicker entirely. This records every change with a
   * MutationObserver installed BEFORE the navigation, then asserts on the
   * whole sequence.
   */
  test("keeps a tested connection's status when returning to the page, without re-probing", async ({
    page,
    sidebarPage,
  }) => {
    const name = SEEDED[0];
    const badge = badgeOf(cardFor(page, name));
    await arrivalRunOver(page);

    await page.evaluate((cardName) => {
      const w = window as unknown as { __statusLog: string[] };
      w.__statusLog = [];
      const snap = () => {
        const mine = [
          ...document.querySelectorAll(
            'output[aria-label^="Connection status"]',
          ),
        ].find((e) =>
          // From the parent: the badge is itself a bordered div.
          e.parentElement
            ?.closest("div[class*='border']")
            ?.textContent?.includes(cardName),
        );
        const now = (mine?.textContent ?? "").trim();
        if (now && w.__statusLog[w.__statusLog.length - 1] !== now) {
          w.__statusLog.push(now);
        }
      };
      new MutationObserver(snap).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      snap();
    }, name);

    // The seeded rows only: other workers create connections for this user,
    // and a remount may rightly test those.
    const listed = await page.request.get("/api/connections");
    const seededIds = (
      (await listed.json()).data as { id: string; name: string }[]
    )
      .filter((c) => SEEDED.includes(c.name))
      .map((c) => c.id);
    expect(seededIds).toHaveLength(SEEDED.length);
    const probes = recordProbes(page);

    // Client-side navigation, which is what remounts the segment.
    await sidebarPage.navigateTo("Dashboards");
    await sidebarPage.navigateTo("Connections");
    await expect(badge).toHaveText("Connected", { timeout: 15_000 });

    const log = await page.evaluate(
      () => (window as unknown as { __statusLog: string[] }).__statusLog,
    );
    // Non-vacuous: the observer saw the badge, and saw only the verdict.
    expect(log, `status sequence: ${JSON.stringify(log)}`).toEqual([
      "Connected",
    ]);
    expect(
      probes.filter((url) => seededIds.some((id) => url.includes(`/${id}/`))),
    ).toEqual([]);
  });

  // #2265: the row carries a secret-free address stored beside the config.
  test("shows each seeded connection's address, as global-setup stored it, under its name", async ({
    page,
  }) => {
    // Scoped to the seeded row: another worker's fixture can share the URI.
    await expect(
      page
        .getByRole("row", { name: SEEDED[0] })
        .getByText(TEST_NEO4J_BOLT_URL, { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("row", { name: SEEDED[1] })
        .getByText(`postgresql://localhost:${TEST_PG_PORT} / movies`, {
          exact: true,
        }),
    ).toBeVisible();
  });

  test("a new connection's row shows its address without the user or query (#2265)", async ({
    page,
  }) => {
    const name = `Addr Neo4j ${uid()}`;
    await page
      .getByRole("button", { name: "New connection", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("pick-neo4j").click();
    await dialog.locator("#conn-name").fill(name);
    await dialog
      .locator("#conn-uri")
      .fill("bolt://reader@address-e2e.invalid:7687?policy=zzz");
    await dialog.locator("#conn-username").fill("neo4j");
    await dialog.locator("#conn-password").fill("neoboard123");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();

    await expect(
      page.getByText("bolt://address-e2e.invalid:7687", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("zzz", { exact: true })).toHaveCount(0);
  });

  test("should create a new Neo4j connection", async ({ page }) => {
    const name = `Test Neo4j ${uid()}`;
    await page.getByRole("button", { name: "New connection" }).click();
    const dialog = page.getByRole("dialog");
    // Step 1: type picker — choose Neo4j
    await dialog.getByTestId("pick-neo4j").click();
    // Step 2: fill the form
    await dialog.locator("#conn-name").fill(name);
    await dialog.locator("#conn-uri").fill(TEST_NEO4J_BOLT_URL);
    await dialog.locator("#conn-username").fill("neo4j");
    await dialog.locator("#conn-password").fill("neoboard123");
    await dialog.getByRole("button", { name: "Create" }).click();

    await expect(page.getByText(name)).toBeVisible();
    await expect(
      page.getByText("Connection created", { exact: true }),
    ).toBeVisible();
  });

  test("twin names stay apart at 1024 px: the row wraps instead of cutting the end (#2337)", async ({
    page,
  }) => {
    const base = `Ecommerce ${uid().slice(-6)}`;
    const ids: string[] = [];
    try {
      for (const side of ["read", "write"]) {
        const res = await page.request.post("/api/connections", {
          data: {
            name: `${base} (demo, ${side})`,
            type: "postgresql",
            config: {
              uri: `postgresql://localhost:${TEST_PG_PORT}`,
              username: "neoboard",
              password: "neoboard",
              database: "movies",
            },
          },
        });
        expect(res.ok()).toBe(true);
        ids.push((await res.json()).data.id as string);
      }
      await page.setViewportSize({ width: 1024, height: 800 });
      await page.reload();
      for (const side of ["read", "write"]) {
        const name = `${base} (demo, ${side})`;
        const title = page.getByText(name, { exact: true });
        await expect(title).toBeVisible();
        // Two lines tall, not cut to one: the box is taller than a line.
        const box = await title.boundingBox();
        const lineHeight = await title.evaluate((el) =>
          Number.parseFloat(getComputedStyle(el).lineHeight),
        );
        expect(box!.height).toBeGreaterThan(lineHeight);
        // And what is visible ends in the side that tells the twins apart.
        const clipped = await title.evaluate(
          (el) => el.scrollHeight > el.clientHeight + 1,
        );
        expect(clipped).toBe(false);
      }
    } finally {
      for (const id of ids) {
        await page.request.delete(`/api/connections/${id}?force=true`);
      }
    }
  });

  test("long unbroken names wrap inside the delete confirmation (#2795)", async ({
    page,
  }) => {
    const name = `${"n".repeat(80)}${uid().slice(-8)}`;
    const res = await page.request.post("/api/connections", {
      data: {
        name,
        type: "postgresql",
        config: {
          uri: `postgresql://localhost:${TEST_PG_PORT}`,
          username: "neoboard",
          password: "neoboard",
          database: "movies",
        },
      },
    });
    expect(res.ok()).toBe(true);
    const { id } = (await res.json()).data;
    // The body lists the dashboards that use the connection, by name.
    const dashName = `${"d".repeat(80)}${uid().slice(-8)}`;
    const dash = await page.request.post("/api/dashboards", {
      data: { name: dashName },
    });
    expect(dash.ok()).toBe(true);
    const dashId = (await dash.json()).data.id;
    try {
      const layout = await page.request.put(`/api/dashboards/${dashId}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: [
              {
                id: "page-1",
                title: "Main",
                widgets: [
                  {
                    id: "w1",
                    chartType: "table",
                    connectionId: id,
                    query: "SELECT 1 AS n",
                  },
                ],
                gridLayout: [{ i: "w1", x: 0, y: 0, w: 6, h: 4 }],
              },
            ],
          },
        },
      });
      expect(layout.ok()).toBe(true);
      await page.reload();
      await page
        .getByRole("button", {
          name: `Connection actions for ${name}`,
          exact: true,
        })
        .click();
      await page
        .getByRole("menuitem", { name: "Delete…", exact: true })
        .click();
      const dialog = page.getByRole("alertdialog");
      const confirm = dialog.getByRole("button", {
        name: "Delete connection",
        exact: true,
      });
      await expect(confirm).toBeEnabled();
      await expect(dialog.getByText(dashName, { exact: true })).toBeVisible();

      // Layout sizes, not boxes on screen: the dialog is still scaling in.
      const overflow = await dialog.evaluate(
        (el) => el.scrollWidth - el.clientWidth,
      );
      expect(overflow).toBe(0);
    } finally {
      await page.request.delete(`/api/dashboards/${dashId}`);
      await page.request.delete(`/api/connections/${id}?force=true`);
    }
  });

  test("should create a PostgreSQL connection", async ({ page }) => {
    const name = `Test PG ${uid()}`;
    await page.getByRole("button", { name: "New connection" }).click();
    const dialog = page.getByRole("dialog");
    // Step 1: type picker — choose PostgreSQL
    await dialog.getByTestId("pick-postgresql").click();
    // Step 2: fill the form
    await dialog.locator("#conn-name").fill(name);
    await dialog
      .locator("#conn-uri")
      .fill(`postgresql://localhost:${TEST_PG_PORT}`);
    await dialog.locator("#conn-username").fill("neoboard");
    await dialog.locator("#conn-password").fill("neoboard");
    await dialog.locator("#conn-database").fill("movies");
    await dialog.getByRole("button", { name: "Create" }).click();

    await expect(page.getByText(name)).toBeVisible();
  });

  test("should manually test a connection", async ({ page }) => {
    await arrivalRunOver(page);
    const probes = recordProbes(page);
    const card = cardFor(page, SEEDED[1]);

    await testFromMenu(page, card, SEEDED[1]);
    // That one connection, and nothing else (#1426).
    await expect.poll(() => probes).toHaveLength(1);
    await expect(badgeOf(card)).toHaveText("Connected", { timeout: 30_000 });
  });

  test("should test inline connection before creating — success", async ({
    page,
  }) => {
    const name = `Inline OK ${uid()}`;
    await page.getByRole("button", { name: "New connection" }).click();
    const dialog = page.getByRole("dialog");
    // Step 1: type picker
    await dialog.getByTestId("pick-neo4j").click();
    // Step 2: fill form
    await dialog.locator("#conn-name").fill(name);
    await dialog.locator("#conn-uri").fill(TEST_NEO4J_BOLT_URL);
    await dialog.locator("#conn-username").fill("neo4j");
    await dialog.locator("#conn-password").fill("neoboard123");

    await dialog.getByRole("button", { name: "Test Connection" }).click();
    await expect(dialog.getByText("Connection successful!")).toBeVisible({
      timeout: 30_000,
    });

    // #2791: the verdict belongs to the values it was reached with.
    await dialog.locator("#conn-password").fill("changed");
    await expect(
      dialog.getByText("Connection successful!", { exact: true }),
    ).toBeHidden();
  });

  test("should test inline connection before creating — failure shows error", async ({
    page,
  }) => {
    const name = `Inline Fail ${uid()}`;
    await page.getByRole("button", { name: "New connection" }).click();
    const dialog = page.getByRole("dialog");
    // Step 1: type picker
    await dialog.getByTestId("pick-neo4j").click();
    // Step 2: fill form with bad credentials
    await dialog.locator("#conn-name").fill(name);
    await dialog.locator("#conn-uri").fill("bolt://localhost:1");
    await dialog.locator("#conn-username").fill("wrong");
    await dialog.locator("#conn-password").fill("wrong");

    await dialog.getByRole("button", { name: "Test Connection" }).click();
    // Should show a destructive alert — scope to the AlertDescription to avoid multiple matches
    await expect(
      dialog
        .locator('[role="alert"]')
        .getByText(/failed|error|refused|ECONNREFUSED/i)
        .first(),
    ).toBeVisible({
      timeout: 30_000,
    });
  });

  test("should show error status text on failed connection test", async ({
    page,
  }) => {
    const name = `Bad Creds ${uid()}`;
    // Create a connection with bad credentials
    await page.getByRole("button", { name: "New connection" }).click();
    const dialog = page.getByRole("dialog");
    // Step 1: type picker
    await dialog.getByTestId("pick-neo4j").click();
    // Step 2: fill form
    await dialog.locator("#conn-name").fill(name);
    await dialog.locator("#conn-uri").fill("bolt://localhost:1");
    await dialog.locator("#conn-username").fill("wrong");
    await dialog.locator("#conn-password").fill("wrong");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).not.toBeVisible();

    // Wait for auto-test to complete: the row reads "Can't connect"
    await expect(page.getByText(name).first()).toBeVisible();
    const card = cardFor(page, name);
    await expect(card.getByText("Can't connect", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    // The failed status is a button and reads as one: its word is underlined
    // (a button's own decoration stops at the inline-flex Status, #2220).
    const word = card
      .getByRole("button", { name: "Can't connect", exact: true })
      .locator("> span");
    await expect(word).toHaveCSS("text-decoration-line", "underline");
  });

  test("should duplicate a connection via card dropdown", async ({ page }) => {
    // Open the first connection card's dropdown menu
    const firstActions = page.getByRole("button", actions(SEEDED[0]));
    await expect(firstActions).toBeVisible({ timeout: 10_000 });
    await firstActions.click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();

    // The create dialog should open with the name pre-filled with "(copy)"
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 5_000 });
    const nameInput = dialog.locator("#conn-name");
    await expect(nameInput).toBeVisible();
    const nameValue = await nameInput.inputValue();
    expect(nameValue).toContain("(copy)");

    // Duplicate prefills the source's non-secret config (#1042): URI and
    // username arrive async from GET /api/connections/{id}.
    await expect(dialog.locator("#conn-uri")).not.toHaveValue("", {
      timeout: 5_000,
    });
    await expect(dialog.locator("#conn-username")).not.toHaveValue("");
    // The password is NEVER carried over — secrets don't round-trip.
    await expect(dialog.locator("#conn-password")).toHaveValue("");
  });

  test("clicking an error card shows error details inline", async ({
    page,
  }) => {
    // Its own connection, pointing at a port nothing listens on.
    const name = `Error Card ${uid()}`;
    const created = await page.request.post("/api/connections", {
      data: {
        name,
        type: "neo4j",
        config: { uri: "bolt://localhost:1", username: "u", password: "p" },
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const id = (await created.json()).data.id as string;

    try {
      await page.reload();
      const card = cardFor(page, name);
      await testFromMenu(page, card, name);
      await expect(badgeOf(card)).toContainText("Can't connect", {
        timeout: 30_000,
      });

      // Click the status — it expands an alert with the error message under
      // the list. A failed row's status is a button (#1283).
      const toggle = card.getByRole("button", {
        name: "Can't connect",
        exact: true,
      });
      await toggle.click();
      const wrapper = page;
      await expect(
        wrapper.getByRole("alert").filter({ hasText: name }),
      ).toBeVisible({
        timeout: 5_000,
      });

      // Click again to collapse
      await toggle.click();
      await expect(
        wrapper.getByRole("alert").filter({ hasText: name }),
      ).toBeHidden();
    } finally {
      await page.request.delete(`/api/connections/${id}?force=true`);
    }
  });

  test("should pre-fill edit dialog with existing connection values", async ({
    page,
  }) => {
    // Wait for seeded connections to load
    const firstActions = page.getByRole("button", actions(SEEDED[0]));
    await expect(firstActions).toBeVisible({ timeout: 10000 });

    // Open the kebab menu on the first connection and click Edit
    await firstActions.click();
    await page.getByRole("menuitem", { name: /Edit/ }).click();

    // Assert the edit dialog opens
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Assert URI and username fields are pre-filled (not empty)
    const uriInput = dialog.locator("#edit-uri");
    const usernameInput = dialog.locator("#edit-username");
    await expect(uriInput).not.toHaveValue("", { timeout: 5000 });
    await expect(usernameInput).not.toHaveValue("");

    // Close dialog
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).not.toBeVisible();
  });

  test("should rename a connection from the edit dialog (#1043)", async ({
    page,
  }) => {
    const name = `Rename Me ${uid()}`;
    const renamed = `Renamed ${uid()}`;
    // Create a connection to rename.
    await page.getByRole("button", { name: "New connection" }).click();
    let dialog = page.getByRole("dialog");
    await dialog.getByTestId("pick-neo4j").click();
    await dialog.locator("#conn-name").fill(name);
    await dialog.locator("#conn-uri").fill(TEST_NEO4J_BOLT_URL);
    await dialog.locator("#conn-username").fill("neo4j");
    await dialog.locator("#conn-password").fill("neoboard123");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(page.getByText(name)).toBeVisible();

    // Open its edit dialog and change the Name field. Scope to the smallest
    // card div that holds both this connection's name and its actions button.
    const card = page
      .getByRole("row")
      .filter({ has: page.getByText(name, { exact: true }) })
      .filter({
        has: page.getByRole("button", actions(name)),
      });
    await card.getByRole("button", actions(name)).click();
    await page.getByRole("menuitem", { name: /Edit/ }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.locator("#edit-name")).toHaveValue(name, {
      timeout: 5000,
    });
    await dialog.locator("#edit-name").fill(renamed);
    await dialog.getByRole("button", { name: "Save" }).click();

    // The new name appears and a confirmation toast fires (#1043). Use exact
    // match to avoid the aria-live "Notification …" status span.
    await expect(
      page.getByText("Connection updated", { exact: true }),
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(renamed)).toBeVisible();
  });

  test("blocks save of a malformed URI with an inline error (#1043)", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "New connection" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("pick-neo4j").click();
    await dialog.locator("#conn-name").fill("Bad URI");
    await dialog.locator("#conn-uri").fill("not-a-uri");
    await dialog.locator("#conn-username").fill("neo4j");
    await dialog.locator("#conn-password").fill("pw");
    await dialog.getByRole("button", { name: "Create" }).click();

    // Inline error shown; dialog stays open (no Error-badge connection saved).
    await expect(dialog.getByText(/Enter a URI like/)).toBeVisible({
      timeout: 5000,
    });
    await expect(dialog).toBeVisible();

    // #2791: the error goes with the value it was about.
    await dialog.locator("#conn-uri").fill(TEST_NEO4J_BOLT_URL);
    await expect(dialog.locator("#conn-uri-error")).toHaveCount(0);
  });

  test("should delete a connection with confirmation", async ({ page }) => {
    const name = `To Delete ${uid()}`;
    // Create one first
    await page.getByRole("button", { name: "New connection" }).click();
    const dialog = page.getByRole("dialog");
    // Step 1: type picker
    await dialog.getByTestId("pick-neo4j").click();
    // Step 2: fill form
    await dialog.locator("#conn-name").fill(name);
    await dialog.locator("#conn-uri").fill(TEST_NEO4J_BOLT_URL);
    await dialog.locator("#conn-username").fill("neo4j");
    await dialog.locator("#conn-password").fill("neoboard123");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(page.getByText(name)).toBeVisible();

    // Open the card's dropdown and click Delete
    const card = page
      .getByRole("row")
      .filter({ hasText: name })
      .filter({
        has: page.getByRole("button", actions(name)),
      });
    await card.getByRole("button", actions(name)).click();
    await page.getByRole("menuitem", { name: /Delete/ }).click();
    // Confirm deletion
    await page.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText(name)).not.toBeVisible();
    await expect(
      page.getByText("Connection deleted", { exact: true }),
    ).toBeVisible();
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Delete connection in use — issues #481 / #508 / #509
  // ─────────────────────────────────────────────────────────────────────────
  //
  // After #509 lands, the delete flow has a real server-side guard:
  //
  //   1. The confirm dialog pre-fetches GET /api/connections/{id}/usage and
  //      renders a breakdown of N widgets on M dashboards. Button label
  //      switches to "Delete connection" when the connection is in use.
  //   2. DELETE /api/connections/{id} returns 409 Conflict when the
  //      connection has referencing widgets and `?force=true` is not set,
  //      with the usage breakdown in error.details.usage.
  //   3. DELETE /api/connections/{id}?force=true bypasses the guard so the
  //      "Delete connection" button (and CLI/automation) can still proceed.
  //
  // The tests below cover the API and UI sides of all three.

  test("delete confirm dialog renders usage breakdown and proceeds on 'Delete connection'", async ({
    page,
  }) => {
    // 1. Create a fresh PG connection via API so we don't step on the seeded
    //    conn-pg-001 (other tests depend on it).
    const connName = `inuse-ui-${uid()}`;
    const createRes = await page.request.post("/api/connections", {
      data: {
        name: connName,
        type: "postgresql",
        config: {
          uri: `postgresql://localhost:${TEST_PG_PORT}`,
          username: "neoboard",
          password: "neoboard",
          database: "movies",
        },
      },
    });
    expect(createRes.status()).toBe(201);
    const connId = (await createRes.json()).data.id as string;

    // 2. Create a dashboard that uses this connection via 2 widgets so we
    //    can assert the usage count isn't 1.
    const dashName = `inuse-dash ${uid()}`;
    const dashRes = await page.request.post("/api/dashboards", {
      data: { name: dashName },
    });
    const dashId = (await dashRes.json()).data.id as string;
    const putRes = await page.request.put(`/api/dashboards/${dashId}`, {
      data: {
        layoutJson: {
          version: 2 as const,
          pages: [
            {
              id: "page-1",
              title: "Main",
              widgets: [
                {
                  id: "w1",
                  chartType: "table",
                  connectionId: connId,
                  query: "SELECT 1 AS n",
                  settings: { title: "Widget 1" },
                },
                {
                  id: "w2",
                  chartType: "single-value",
                  connectionId: connId,
                  query: "SELECT 42 AS answer",
                  settings: { title: "Widget 2" },
                },
              ],
              gridLayout: [
                { i: "w1", x: 0, y: 0, w: 6, h: 4 },
                { i: "w2", x: 6, y: 0, w: 6, h: 4 },
              ],
            },
          ],
        },
      },
    });
    expect(putRes.ok()).toBeTruthy();

    try {
      // 3. GET /api/connections/{id}/usage — returns the breakdown before
      //    the user ever opens the dialog.
      const usageRes = await page.request.get(
        `/api/connections/${connId}/usage`,
      );
      expect(usageRes.status()).toBe(200);
      const usageBody = await usageRes.json();
      expect(usageBody.data.widgetCount).toBe(2);
      expect(usageBody.data.dashboards).toHaveLength(1);
      expect(usageBody.data.dashboards[0].name).toBe(dashName);
      expect(usageBody.data.dashboards[0].widgetCount).toBe(2);

      // 4. Navigate to the connections page and locate the card.
      await page.reload();
      const card = page
        .getByRole("row")
        .filter({ hasText: connName })
        .filter({
          has: page.getByRole("button", actions(connName)),
        });
      await expect(card).toBeVisible({ timeout: 10_000 });
      // The Widgets column counts the same two widgets: the list's own SQL.
      await expect(card.getByRole("cell").nth(3)).toHaveText("2");

      // 5. Open the dropdown and click Delete.
      await card.getByRole("button", actions(connName)).click();
      await page.getByRole("menuitem", { name: /Delete/ }).click();

      // 6. Assert the confirm dialog shows the usage breakdown: widget
      //    count, dashboard count, and the dashboard name in the bulleted
      //    list.
      await expect(
        page.getByText(
          "2 widgets on 1 dashboard use it and will stop loading:",
          { exact: true },
        ),
      ).toBeVisible({
        timeout: 10_000,
      });
      await expect(page.getByText(dashName)).toBeVisible();

      // 7. The confirm button repeats the verb and the object.
      await expect(
        page.getByRole("button", { name: "Delete connection" }),
      ).toBeVisible();

      // 8. Confirm delete — UI passes ?force=true under the hood.
      await page.getByRole("button", { name: "Delete connection" }).click();
      await expect(page.getByText(connName)).not.toBeVisible({
        timeout: 10_000,
      });

      // 9. Navigate to the dashboard and verify the widget still renders
      //    some graceful state — same assertion as before #509 since the
      //    orphaned-widget behavior hasn't changed.
      await page.goto(`/${dashId}`);
      await expect(
        page.getByRole("heading", { name: "Widget 1", exact: true }),
      ).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        page.getByText(/something went wrong|uncaught|error boundary/i),
      ).toHaveCount(0);
    } finally {
      await page.request
        .delete(`/api/dashboards/${dashId}`)
        .catch(() => undefined);
    }
  });

  test("DELETE /api/connections/{id} returns 409 CONFLICT when in use; ?force=true bypasses the guard", async ({
    page,
  }) => {
    const connName = `inuse-api-${uid()}`;
    const createRes = await page.request.post("/api/connections", {
      data: {
        name: connName,
        type: "postgresql",
        config: {
          uri: `postgresql://localhost:${TEST_PG_PORT}`,
          username: "neoboard",
          password: "neoboard",
          database: "movies",
        },
      },
    });
    expect(createRes.status()).toBe(201);
    const connId = (await createRes.json()).data.id as string;

    const dashRes = await page.request.post("/api/dashboards", {
      data: { name: `inuse-api-dash ${uid()}` },
    });
    const dashId = (await dashRes.json()).data.id as string;
    await page.request.put(`/api/dashboards/${dashId}`, {
      data: {
        layoutJson: {
          version: 2 as const,
          pages: [
            {
              id: "page-1",
              title: "Main",
              widgets: [
                {
                  id: "w1",
                  chartType: "table",
                  connectionId: connId,
                  query: "SELECT 1",
                  settings: { title: "API orphan candidate" },
                },
              ],
              gridLayout: [{ i: "w1", x: 0, y: 0, w: 12, h: 6 }],
            },
          ],
        },
      },
    });

    try {
      // Direct DELETE WITHOUT force → 409 Conflict with the usage shape.
      const delRes = await page.request.delete(`/api/connections/${connId}`);
      expect(delRes.status()).toBe(409);
      const delBody = await delRes.json();
      expect(delBody.error?.code).toBe("CONFLICT");
      expect(delBody.error?.message).toMatch(/1 widget across 1 dashboard/i);
      expect(delBody.error?.details?.usage?.widgetCount).toBe(1);
      expect(delBody.error?.details?.usage?.dashboards).toHaveLength(1);

      // Connection must still exist after the failed delete.
      const stillThereRes = await page.request.get(
        `/api/connections/${connId}`,
      );
      expect(stillThereRes.status()).toBe(200);

      // Force delete → 200 and the connection is gone.
      const forceRes = await page.request.delete(
        `/api/connections/${connId}?force=true`,
      );
      expect(forceRes.status()).toBe(200);
      const forceBody = await forceRes.json();
      expect(forceBody.data?.deleted).toBe(true);

      // Confirm the connection is really gone from the list.
      const listRes = await page.request.get("/api/connections?limit=100");
      const listBody = await listRes.json();
      const ids = ((listBody.data ?? []) as Array<{ id: string }>).map(
        (c) => c.id,
      );
      expect(ids).not.toContain(connId);

      // The orphaned widget's subsequent /api/query call must return 404
      // "Connection not found" — the downstream degradation path from the
      // original #481 test.
      const queryRes = await page.request.post("/api/query", {
        data: { connectionId: connId, query: "SELECT 1" },
      });
      expect(queryRes.status()).toBe(404);
      expect((await queryRes.json()).error?.message).toMatch(
        /connection not found/i,
      );
    } finally {
      await page.request
        .delete(`/api/dashboards/${dashId}`)
        .catch(() => undefined);
    }
  });
});

// #2328: the server refuses a reader every connection-management call, so the
// page offers none. Carol is the seeded reader; nothing here mutates her.
test("a reader is offered no New connection", async ({ page, authPage }) => {
  const forbidden: string[] = [];
  page.on("response", (r) => {
    if (r.status() === 403) forbidden.push(r.url());
  });
  await authPage.login(CAROL.email, CAROL.password);
  // Both reads the page makes must have answered before 403s are counted.
  const listed = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/connections",
  );
  const connectors = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/connectors",
  );
  await page.goto("/connections");
  await Promise.all([listed, connectors]);
  await expect(
    page.getByRole("heading", { name: "Connections", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New connection", exact: true }),
  ).toHaveCount(0);
  expect(forbidden).toEqual([]);
});
